import { TIME_EPSILON } from "@animations/keyframe-builder";
import type { Player } from "@canvas/players/player";
import { anyOf, choice, ID, list, NO_GAPS, number, takes } from "@core/action-input";
import type { Edit } from "@core/edit-session";
import { type Seconds, sec } from "@core/timing/types";
import type { Clip, ResolvedClip, Tween } from "@schemas";

import type { ClipActions, Facts, Part } from "./clip-changes";
import { mainTrackOf } from "./main-track";

/** In seconds, as at the timeline's own edges */
const SHORTEST = 0.1;
/** For a speed that follows from a length */
const [SLOWEST, FASTEST] = [0.1, 10];
/** Less than this is no change */
const MILLISECOND = 0.001;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
const near = (a: number, b: number) => Math.abs(a - b) < MILLISECOND;

interface Playing {
	src?: string;
	/** Seconds of the clip: one at double speed skips twice as much of its file */
	trim?: number;
	speed?: number | Tween[];
}
/** @internal */
export const playingOf = ({ asset }: ResolvedClip): Playing => asset as Playing;
/** @internal */
export const playsFile = ({ asset: { type } }: ResolvedClip): boolean => type === "video" || type === "audio";
const fileOf = (clip: ResolvedClip) => (playsFile(clip) ? playingOf(clip).src : undefined);

const trimOf = (clip: ResolvedClip): number => playingOf(clip).trim ?? 0;
/** How long a clip is whose length says "auto": to the end of its file, whatever the speed */
const autoLength = ({ kept, lasts }: Facts, trim: number) => (kept.length === "auto" && lasts !== undefined ? lasts - trim : undefined);
/** Which part of its file a clip plays, in the clip's own seconds */
const partOf = (clip: ResolvedClip, facts: Facts) => ({ trim: trimOf(clip), length: autoLength(facts, trimOf(clip)) ?? (clip.length as number) });

const isAnimated = (clip: ResolvedClip) => Array.isArray(playingOf(clip).speed);
const speedOf = (clip: ResolvedClip): number => Number(playingOf(clip).speed ?? 1);

/** How long the file is at the clip's speed. A paused clip never gets to the end. */
const whole = (clip: ResolvedClip, lasts: number) => (speedOf(clip) === 0 ? Infinity : lasts / speedOf(clip));

/** @internal The longest a clip can be before its file ends, where that is known */
export const roomOf = (clip: ResolvedClip, lasts?: number): number | undefined =>
	lasts === undefined || isAnimated(clip) || speedOf(clip) === 0 ? undefined : Math.max(SHORTEST, whole(clip, lasts) - trimOf(clip));

/** How far a trim or a slip can go: to the end of the file, or of the part in use where that is later or the file hasn't been read */
function endOf(clip: ResolvedClip, facts: Facts): number {
	const { trim, length } = partOf(clip, facts);
	return Math.max(trim + length, whole(clip, facts.lasts ?? 0));
}

/** What is new in the part a clip plays. A length that is a word stays one where it comes to the same. */
function played(clip: ResolvedClip, { trim, length }: { trim: number; length: number }, facts: Facts) {
	const was = partOf(clip, facts);
	return {
		...(!near(length, autoLength(facts, trim) ?? was.length) && { length: round(length) }),
		...(!near(trim, was.trim) && { asset: { trim: round(trim) } })
	};
}

/**
 * @internal What is new in a luma's timing when its clip gets another start and length. A luma over the whole clip takes the clip's,
 * one at an end of it keeps its length and follows that end, and any other stays put.
 */
export function retimeLuma(luma: Player, clip: Player, start: Seconds, length: Seconds, fps: number): { start?: Seconds; length?: Seconds } {
	const frame = 1 / fps - TIME_EPSILON;
	const atStart = Math.abs(luma.getStart() - clip.getStart()) < frame;
	const atEnd = Math.abs(luma.getEnd() - clip.getEnd()) < frame;
	const endShift = start + length - clip.getEnd();

	if (atStart) return { ...(start !== clip.getStart() && { start }), ...(atEnd && { length }) };
	return atEnd && endShift !== 0 ? { start: sec(Math.max(0, Math.round((luma.getStart() + endShift) * 1e6) / 1e6)) } : {};
}

/** @internal */
export const lumasOf = (edit: Edit, clipId: string) => {
	const player = edit.getPlayerByClipId(clipId);
	return player ? edit.getLumasForClip(player).map(luma => ({ luma, player, id: luma.clipId! })) : [];
};

/** @internal What a change makes of the clip's mattes, by their ids */
export function lumaChanges(edit: Edit, clip: ResolvedClip, change: Part<Clip>, facts: Facts): Array<{ id: string; change: Part<Clip> }> {
	const asset = (change.asset ?? {}) as Playing;
	const trim = asset.trim ?? trimOf(clip);
	const length = (change.length as number | undefined) ?? autoLength(facts, trim) ?? clip.length;
	// A speed counts the same trim in other seconds
	const skipped = "speed" in asset ? 0 : trim - trimOf(clip);
	return lumasOf(edit, clip.id).map(({ luma, player, id }) => {
		if (near(length, clip.length)) return { id, change: {} };
		const { start, ...timing } = retimeLuma(luma, player, player.getStart(), sec(length), edit.getOutputFps());
		const cut = skipped !== 0 && timing.length !== undefined && luma.getStartTrim(skipped);
		return {
			id,
			change: { ...timing, ...(start !== undefined && !edit.isStartHeld(id) && { start }), ...(cut && { asset: { trim: round(cut.trim) } }) }
		};
	});
}

/** @internal When the next clip on the track starts that this one doesn't play over. Its mattes and the clips that follow it with an "auto" start move along, and don't count. */
export function startOfNext(edit: Edit, clip: ResolvedClip, facts: Facts): number {
	const { trackIndex } = edit.getClipPositionById(clip.id)!;
	if (edit.clipRules.items().at(-1)?.closed && mainTrackOf(edit)?.index === trackIndex) return Infinity;
	const kept = edit.getDocument()!.getClipsInTrack(trackIndex);
	const lumas = lumasOf(edit, clip.id).map(({ id }) => id);
	const others = edit
		.getResolvedEdit()
		.timeline.tracks[trackIndex].clips.map(({ id, start }, index) => ({ id, start, follows: kept[index].start === "auto" }))
		.filter(({ id }) => !lumas.includes(id));
	const at = others.findIndex(({ id }) => id === clip.id);
	const following = others.slice(at + 1).findIndex(({ follows }) => !follows);
	others.splice(at, 1 + (following === -1 ? others.length : following));
	const end = clip.start + partOf(clip, facts).length;
	return Math.min(...others.map(({ start }) => start).filter(start => start > end - MILLISECOND));
}

const ANIMATED = "This clip's speed changes as it plays";
const uncut = (clip: ResolvedClip): string | undefined => {
	if (!playsFile(clip)) return "Only a video or a sound can be trimmed";
	return isAnimated(clip) ? ANIMATED : undefined;
};

/** @internal */
export const TIMING: Pick<ClipActions, "clip.timing" | "clip.trim" | "clip.slip" | "clip.speed"> = {
	"clip.timing": {
		description: "Several clips: each lasts this long, or until its file ends.",
		input: takes({ clipIds: list(ID), length: number("Seconds", 0) }, { clipIds: ["photo", "title"], length: 5 }),
		reads: fileOf,
		refuses: (_clip, { length }) => (length === undefined || length >= 0 ? undefined : `length can't be ${length}: give seconds from 0`),
		change(clip, { length: asked }, facts) {
			const { trim, length } = partOf(clip, facts);
			const most = Math.max(length, roomOf(clip, facts.lasts) ?? Infinity);
			return played(clip, { trim, length: asked === undefined ? length : clamp(asked, SHORTEST, most) }, facts);
		}
	},
	"clip.trim": {
		description: "By some seconds, for a video or a sound. Trimmed at its start, it begins when it did, from later in its file.",
		input: takes(
			{
				clipId: ID,
				edge: choice(["start", "end"]),
				by: number("2 at the start and -2 at the end both take 2 seconds off")
			},
			{ clipId: "film", edge: "end", by: -2 }
		),
		reads: fileOf,
		refuses: (clip, payload) => ((payload as { time?: number }).time === undefined ? uncut(clip) : "Trim by some seconds or to a time, not both"),
		change(clip, { edge, by = 0 }, facts) {
			const { trim, length } = partOf(clip, facts);
			const least = Math.min(SHORTEST, length);
			if (edge === "end") return played(clip, { trim, length: clamp(length + by, least, endOf(clip, facts) - trim) }, facts);
			const to = clamp(trim + by, 0, trim + length - least);
			return played(clip, { trim: to, length: length + trim - to }, facts);
		}
	},
	"clip.slip": {
		description: "Plays another part of the file of a video or a sound; the clip keeps its start and length.",
		input: takes(
			{ clipId: ID, by: number("Seconds of the clip to go on, or back below 0: at double speed, 1 goes 2 seconds on in the file") },
			{ clipId: "film", by: 1.5 }
		),
		reads: fileOf,
		refuses: uncut,
		change(clip, { by = 0 }, facts) {
			const { trim, length } = partOf(clip, facts);
			return played(clip, { trim: clamp(trim + by, 0, endOf(clip, facts) - length), length }, facts);
		}
	},
	"clip.speed": {
		description: `Plays the same part of a file faster or slower, which makes the clip shorter or longer, up to the next clip on its track, which moves along only if its start is auto, or ${NO_GAPS}.`,
		input: anyOf([
			takes({ clipId: ID, speed: number("2 is twice as fast, and 0.5 half as fast", 0, 10) }, { clipId: "film", speed: 2 }),
			takes({ clipId: ID, length: number("Seconds for the clip to last, in place of a speed", 0) }, { clipId: "film", length: 3 })
		]),
		reads: fileOf,
		refuses: clip => (isAnimated(clip) ? ANIMATED : undefined),
		change(clip, payload, facts) {
			const { speed, length: asked } = payload as { speed?: number; length?: number };
			const { trim, length } = partOf(clip, facts);
			const most = (facts.nextStart ?? Infinity) - clip.start;
			// A paused clip counts as one at its file's own speed
			const rate = speedOf(clip) || 1;
			const fitting = asked === undefined || near(asked, length) ? rate : clamp((length * rate) / clamp(asked, SHORTEST, most), SLOWEST, FASTEST);
			const to = speed ?? fitting;
			// A clip that is paused stays as long as it is
			const by = to ? rate / to : 1;
			const next = Math.min(Math.max(SHORTEST, length * by), most);
			// An "auto" length doesn't follow the speed, so it can't stay
			const stays = by === 1 || (facts.kept.length === "end" ? asked === undefined : facts.kept.length !== "auto" && near(next, length));
			return {
				...(!stays && { length: next }),
				asset: { speed: to === 1 ? undefined : to, ...(by !== 1 && trim > 0 && { trim: trim * by }) }
			};
		}
	}
};
