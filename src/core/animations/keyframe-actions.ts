import { choice, ID, IN_CLIP, number, takes, text } from "@core/action-input";
import { changeAt, lockReason } from "@core/edit-actions";
import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { Listeners } from "@core/listeners";
import { deepMerge, getNestedValue } from "@core/shared/utils";
import { type ResolvedClip, ResolvedClipSchema, type Tween, TweenSchema } from "@schemas";

import { TIME_EPSILON } from "./keyframe-builder";
import {
	type Keyframe,
	decodeKeyframes,
	encodeKeyframes,
	evaluateKeyframes,
	findKeyframe,
	removeKeyframe,
	snapKeyframeTime,
	upsertKeyframe
} from "./keyframes";

/** @internal */
export interface EditKeyframes {
	get(clipId: string, path: string): Keyframe[] | null;
	valueAt(clipId: string, path: string, time: number): number | null;
	on(listener: () => void): () => void;
}

interface KeyframeAt {
	clipId: string;
	path: string;
	time: number;
}

type Setting = Omit<KeyframeAt, "time"> & { value: unknown; time?: number };

// What the template uses when a clip leaves the field out
const DEFAULTS: Record<string, number> = {
	opacity: 1,
	scale: 1,
	"offset.x": 0,
	"offset.y": 0,
	"transform.rotate.angle": 0,
	"transform.skew.x": 0,
	"transform.skew.y": 0,
	"asset.volume": 1,
	"asset.speed": 1
};

const NUMBER = text("A path as in clip.set to a number, such as scale, offset.x or transform.rotate.angle");
const AT = number("When the keyframe is, in seconds from the start of the clip", 0);

/** @internal Every edit's keyframe actions, on any number a clip can animate, and the reads plugins see keyframes through */
export function addKeyframeActions(edit: Edit): EditKeyframes {
	const { actions } = edit;
	// One keyframe is a static value to the template, so its time waits here until a second one joins it
	const firsts = new Map<string, KeyframeAt>();
	const changes = new Listeners();
	const keyOf = (clipId: string, path: string) => JSON.stringify([clipId, path]);
	const fps = () => edit.getOutputFps();
	const saved = (clipId: string, path: string) => getNestedValue(edit.getDocumentClipById(clipId), path);

	edit.getInternalEvents().on(EditEvent.EditChanged, ({ source }) => {
		if (source.startsWith("load")) firsts.clear();
		// A first keyframe goes with its clip, or once its property animates by other means or is locked
		firsts.forEach(({ clipId, path }, key) => {
			if (!edit.getResolvedClipById(clipId) || Array.isArray(saved(clipId, path)) || lockReason(edit.actions, clipId, path)) firsts.delete(key);
		});
		changes.emit();
	});
	// The store copies the selection on every change, the playhead's included
	let selected = edit.editorState.get().selection.join();
	edit.editorState.on(({ selection }) => {
		if (selection.join() === selected) return;
		selected = selection.join();
		if (!firsts.size) return;
		firsts.clear();
		changes.emit();
	});

	const valueAt = (clipId: string, path: string, time: number): number | null => {
		const clip = edit.getResolvedClipById(clipId);
		if (!clip) return null;
		const value = getNestedValue(clip, path) ?? DEFAULTS[path];
		if (Array.isArray(value)) return evaluateKeyframes(value as Tween[], time, clip.length);
		return typeof value === "number" && Number.isFinite(value) ? value : null;
	};

	const get = (clipId: string, path: string): Keyframe[] | null => {
		const clip = edit.getResolvedClipById(clipId);
		if (!clip) return null;
		const held = saved(clipId, path);
		const value = Array.isArray(held) ? held : getNestedValue(clip, path);
		if (Array.isArray(value)) return decodeKeyframes(value as Tween[], clip.length);
		const first = firsts.get(keyOf(clipId, path));
		const current = valueAt(clipId, path, 0);
		return first === undefined || current === null ? [] : [{ time: first.time, value: current }];
	};

	/** Writes what `change` leaves of the keyframes there are when its turn comes, as the changes ahead of it can write some */
	const write = ({ clipId, path }: KeyframeAt, change: (points: Keyframe[]) => Keyframe[]) => {
		const asked = get(clipId, path)!;
		const animated = Array.isArray(saved(clipId, path));
		return edit.updateClipAt(clipId, path, () => {
			const points =
				animated || Array.isArray(saved(clipId, path))
					? get(clipId, path)
					: asked.map(point => ({ ...point, value: valueAt(clipId, path, point.time) ?? point.value }));
			// One that keyframes can't show stays as it is
			if (!points) return saved(clipId, path);
			const left = change(points);
			return encodeKeyframes(left, edit.getResolvedClipById(clipId)!.length) ?? left[0]?.value ?? saved(clipId, path);
		});
	};
	// The check every write faces, so a field the template can't animate is refused before anything changes
	const animatable = (clipId: string, path: string) => {
		const clip = structuredClone(edit.getDocumentClipById(clipId) ?? edit.getResolvedClipById(clipId)) as ResolvedClip;
		const tweens = [{ from: 0, to: 0, start: 0, length: 1, interpolation: "linear" as const }];
		return edit.check(ResolvedClipSchema, deepMerge(clip, changeAt(edit, clipId, path, tweens) as Partial<ResolvedClip>)).success;
	};

	const refusal = ({ clipId, path, time }: KeyframeAt): string | undefined => {
		const clip = edit.getResolvedClipById(clipId);
		if (!clip) return "No clip with that id";
		const locked = lockReason(edit.actions, clipId, path);
		if (locked) return locked;
		if (!get(clipId, path)) return "This animation can be previewed but not edited";
		if (valueAt(clipId, path, 0) === null) return "This property isn't a number on this clip";
		if (!animatable(clipId, path)) return "This property can't be animated";
		if (time < -TIME_EPSILON || time > clip.length + TIME_EPSILON) return "Keyframes sit within the clip";
		return undefined;
	};

	const located = ({ clipId, path, time }: KeyframeAt) => {
		const { length } = edit.getResolvedClipById(clipId)!;
		const points = get(clipId, path)!;
		return { length, points, point: findKeyframe(points, time, fps()) };
	};

	actions.add<KeyframeAt & { value?: number }>("keyframe.add", {
		description:
			"Adds a keyframe to a number of a clip, which changes over time once it has two, added one after the other, and stays at the last one's value after that.",
		input: takes(
			{ clipId: ID, path: NUMBER, time: number(IN_CLIP, 0), "value?": number("In the units of clip.set. By default what shows at that time.") },
			{ clipId: "photo", path: "scale", time: 2, value: 1.5 }
		),
		can: at => refusal(at) ?? (at.value === undefined || Number.isFinite(at.value) ? undefined : "A keyframe's value is a number"),
		run: async at => {
			const { clipId, path } = at;
			const { length, points } = located(at);
			const time = snapKeyframeTime(at.time, length, fps());
			const current = () => valueAt(clipId, path, time)!;
			const add = (to: Keyframe[]) => upsertKeyframe(to, time, at.value ?? current(), length, fps());
			if (add(points).length < 2) {
				firsts.set(keyOf(clipId, path), { clipId, path, time });
				changes.emit();
				if (at.value === undefined || at.value === current()) return;
			}
			await write(at, add);
		}
	});

	/** The action that sets the value and keeps the keyframes there are, one that waits or that Studio can't edit included */
	const setting = ({ time, ...at }: Setting): [name: string, payload: object] => {
		const { clipId, path } = at;
		// A list that isn't of keyframes, such as the clip's filters, is a plain value
		const animated = get(clipId, path)?.length ?? animatable(clipId, path);
		if (!animated) return ["clip.set", at];
		const { start, length } = edit.getResolvedClipById(clipId)!;
		return ["keyframe.add", { ...at, time: time ?? Math.max(0, Math.min(edit.playbackTime - start, length)) }];
	};
	actions.add<Setting>("keyframe.set", {
		description: "Sets a number of a clip: at one time where it has keyframes, and for the whole clip where it has none.",
		input: takes(
			{ clipId: ID, path: NUMBER, value: number("In the units of clip.set"), "time?": number(`${IN_CLIP}; the playhead by default`, 0) },
			{ clipId: "photo", path: "opacity", value: 0.5, time: 2 }
		),
		can: payload => actions.can(...setting(payload)),
		run: payload => actions.run(...setting(payload))
	});

	actions.add<KeyframeAt>("keyframe.remove", {
		description: "Removes a keyframe; when only one is left, its value holds for the whole clip.",
		input: takes({ clipId: ID, path: NUMBER, time: AT }, { clipId: "photo", path: "opacity", time: 1 }),
		can: at => {
			const refused = refusal(at);
			if (refused) return refused;
			const { length, points, point } = located(at);
			if (!point) return "No keyframe at that time";
			const left = removeKeyframe(points, at.time, fps());
			return left.length === 1 && left[0]!.time > length + TIME_EPSILON ? "Extend the clip before removing this keyframe" : undefined;
		},
		run: async at => {
			const { clipId, path } = at;
			const remove = (from: Keyframe[]) => removeKeyframe(from, at.time, fps());
			const left = remove(located(at).points);
			if (left.length < 2) {
				firsts.delete(keyOf(clipId, path));
				changes.emit();
			}
			if (left.length) await write(at, remove);
		}
	});

	actions.add<KeyframeAt & { to: number }>("keyframe.move", {
		description: "Moves a keyframe to another time.",
		input: takes(
			{ clipId: ID, path: NUMBER, time: AT, to: number("Where to, counted in the same way", 0) },
			{ clipId: "photo", path: "opacity", time: 1, to: 2 }
		),
		can: at => {
			const refused = refusal(at) ?? refusal({ ...at, time: at.to });
			if (refused) return refused;
			const { length, points, point } = located(at);
			if (!point) return "No keyframe at that time";
			const there = findKeyframe(points, snapKeyframeTime(at.to, length, fps()), fps());
			return there && there !== point ? "Another keyframe sits there" : undefined;
		},
		run: async at => {
			const { clipId, path } = at;
			const { length, points } = located(at);
			const time = snapKeyframeTime(at.to, length, fps());
			if (points.length === 1) {
				firsts.set(keyOf(clipId, path), { clipId, path, time });
				changes.emit();
				return;
			}
			await write(at, from => {
				const point = findKeyframe(from, at.time, fps());
				const there = findKeyframe(from, time, fps());
				if (there && there !== point) return from;
				return from.map(other => (other === point ? { ...other, time } : other)).sort((a, b) => a.time - b.time);
			});
		}
	});

	actions.add<KeyframeAt & { easing?: Keyframe["easing"] }>("keyframe.ease", {
		description: "Sets how a number gets from a keyframe to the next one.",
		input: takes(
			{ clipId: ID, path: NUMBER, time: AT, "easing?": choice(TweenSchema.shape.easing.unwrap().options, "At an even speed when left out") },
			{ clipId: "photo", path: "opacity", time: 0, easing: "easeOut" }
		),
		can: at => {
			const refused = refusal(at);
			if (refused) return refused;
			const { points, point } = located(at);
			if (!point) return "No keyframe at that time";
			if (point === points[points.length - 1]) return "No keyframe after this one";
			return at.easing === undefined || TweenSchema.shape.easing.safeParse(at.easing).success ? undefined : "Unknown easing";
		},
		run: async ({ easing, ...at }) => {
			await write(at, points => {
				const point = findKeyframe(points, at.time, fps());
				return points.map(other => (other === point ? { time: other.time, value: other.value, ...(easing && { easing }) } : other));
			});
		}
	});

	return {
		get,
		valueAt,
		on: listener => changes.on(listener)
	};
}
