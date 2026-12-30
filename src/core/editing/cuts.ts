import { ID, IN_VIDEO, list, NEW_ID, number, object, orNull, takes } from "@core/action-input";
import type { Action } from "@core/actions";
import { AddClipCommand } from "@core/commands/add-clip-command";
import { AddTrackCommand } from "@core/commands/add-track-command";
import type { Additions, Edit } from "@core/edit-session";
import type { ResolvedClip } from "@core/schemas";
import { autoLength, mediaSrc } from "@core/timing/resolver";
import { sec } from "@core/timing/types";
import { extractClipUrls } from "@core/url-validation";
import { type Asset, type Clip, ClipSchema } from "@schemas";

import { closedTrackOf, mainTrackOf, near, secondsFrom0 } from "./main-track";
import { type Motion, readMotion } from "./motion";
import { isSeen } from "./picture";

/** Where one clip of the main track meets the next */
export interface Cut {
	/** The id of the clip that ends */
	before: string;
	/** The id of the clip that starts */
	after: string;
	/** In seconds */
	at: number;
	/** The way in of the clip that starts, or else the way out of the one that ends */
	motion?: Motion;
}

type CutChange = { cuts?: readonly Pick<Cut, "before" | "after">[]; motion: Motion | null };
type Insertion = { clips: readonly Clip[]; at?: number; clipIds?: readonly string[] };

/** In seconds */
const TOUCHING = 0.01;

const endOf = ({ start, length }: ResolvedClip): number => start + length;

/** @internal */
export function cutsOf(edit: Edit): Cut[] {
	const clips = (mainTrackOf(edit)?.clips ?? []).filter(isSeen);
	return clips.slice(1).flatMap((after, i) => {
		const before = clips[i];
		if (!near(endOf(before), after.start, TOUCHING)) return [];
		const motion = readMotion(after.transition?.in, "in") ?? readMotion(before.transition?.out, "out");
		return [{ before: before.id!, after: after.id!, at: after.start, ...(motion && { motion }) }];
	});
}

/** @internal */
export function cutAction(edit: Edit): Action<CutChange> {
	const steps = ({ cuts = cutsOf(edit), motion }: CutChange) =>
		cuts.flatMap(({ before, after }) => [
			{ action: "clip.motion", payload: { clipId: before, out: motion } },
			{ action: "clip.motion", payload: { clipId: after, in: motion } }
		]);
	return {
		description: "Sets the motion where one clip of the main track meets the next: the way out of the one and the way in of the other.",
		input: takes(
			{
				"cuts?": list(
					object({ before: ID, after: ID }),
					"Each by the ids of the clip that ends there and the clip that starts there; all by default"
				),
				motion: orNull({ type: "object", description: "With the style, way and speed of in of clip.motion, and null takes it off" })
			},
			{ cuts: [{ before: "film", after: "beach" }], motion: { style: "fade" } }
		),
		can: change => {
			const now = cutsOf(edit);
			const { cuts = now } = change;
			const areCuts = cuts.length > 0 && cuts.every(({ before, after }) => now.some(cut => cut.before === before && cut.after === after));
			if (!areCuts) return "These clips don't meet on the main track";
			return steps(change)
				.map(({ action, payload }) => edit.actions.can(action, payload))
				.find(Boolean);
		},
		run: change => edit.runGroup(steps(change))
	};
}

/** @internal */
export function insertAction(edit: Edit): Action<Insertion> {
	const srcOf = ({ asset }: Clip) => edit.resolveMergeFields(mediaSrc(asset) ?? "");
	const lengthOf = (clip: Clip) =>
		clip.length === "auto" ? autoLength({ ...clip.asset, src: srcOf(clip) } as Asset, edit.timingManager.mediaDurations) : Number(clip.length);
	/** The files to read before what follows can make room. A closed track does that whenever a length arrives. */
	const unreadBy = (clips: readonly Clip[]) =>
		edit.clipRules.items().at(-1)?.closed
			? []
			: clips
					.filter(({ length }) => length === "auto")
					.map(srcOf)
					.filter(src => src && edit.files.knownLength(src) === undefined);

	const plan = ({ clips, at = edit.playbackTime, clipIds }: Insertion): Additions | string => {
		if (!clips.length) return "There is no clip to add";
		if (!clips.every(clip => ClipSchema.safeParse(clip).success)) return "Not a clip";
		if (clipIds && (clipIds.length !== clips.length || new Set(clipIds).size < clips.length)) return "Give each clip an id of its own";
		const taken = clipIds?.map(id => edit.getNewIdRefusal(id)).find(Boolean);
		if (taken) return taken;
		const lengths = clips.map(lengthOf);
		if (lengths.some(Number.isNaN)) return 'Give each clip a length in seconds, or "auto"';

		const { tracks } = edit.getResolvedEdit().timeline;
		const main = mainTrackOf(edit);
		const cut = [0, ...(main?.clips ?? []).map(endOf)].reduce((best, each) => (Math.abs(each - at) < Math.abs(best - at) ? each : best));
		const makesRoom = closedTrackOf(edit) !== null;
		// Where the next one goes. A closed track puts clips with the same start one after another.
		let next = cut;
		const added = clips.map((clip, i) => {
			const start = next;
			if (!makesRoom) next += lengths[i];
			return { ...clip, id: clipIds?.[i], start: sec(secondsFrom0(start)) } as Clip;
		});
		const into = (track: number, place: number) => added.map((clip, i) => new AddClipCommand(track, clip as ResolvedClip, place + i));
		if (!main) {
			const under = tracks.findLastIndex(track => track.clips.some(isSeen)) + 1;
			const empty = tracks.findIndex((track, i) => i >= under && !track.clips.length);
			return { updates: [], adds: empty < 0 ? [new AddTrackCommand(under, { clips: added })] : into(empty, 0) };
		}

		const wordOf = (id?: string) => edit.getDocument()!.getClipById(id!)!.clip.start;
		const following = makesRoom ? [] : main.clips.filter(({ id, start }) => start > cut - TOUCHING && wordOf(id) !== "auto");
		if (following.some(({ id }) => edit.isStartHeld(id!))) return "A clip after this cut has its timing linked, so it can't make room";
		// An "auto" start goes by the clip before it in the list
		const place = tracks[main.index].clips.findLastIndex(clip => near(endOf(clip), cut)) + 1;
		return {
			updates: following.map(({ id, start }) => ({ id: id!, updates: { start: sec(secondsFrom0(start + next - cut)) } })),
			adds: into(main.index, place)
		};
	};

	return {
		description: "Puts new clips into the main track, the lowest one with an image, a video or an SVG, and makes the clips after them start later.",
		input: takes(
			{
				clips: list(
					{ type: "object" },
					"In the order to play, each as for clip.add, with a length in seconds or auto; a clip needs its start, but it isn't used"
				),
				"at?": number(`${IN_VIDEO}; they go in at 0 or at the end of a clip there, whichever is nearest; the playhead by default`, 0),
				"clipIds?": list(NEW_ID, "One for each clip, in the same order")
			},
			{
				clips: [{ asset: { type: "image", src: "https://example.com/logo.png" }, start: 0, length: 2 }],
				at: 6,
				clipIds: ["logo"]
			}
		),
		can: insertion => {
			const planned = plan(insertion);
			return typeof planned === "string" ? planned : undefined;
		},
		run: async insertion => {
			const given = { ...insertion, at: insertion.at ?? edit.playbackTime, clips: insertion.clips.map(clip => edit.asNewClip(clip)) };
			const { signal } = edit.life;
			const resume = edit.resuming();
			await Promise.all([edit.preflightAssetUrls(given.clips.flatMap(extractClipUrls)), ...unreadBy(given.clips).map(src => edit.files.length(src))]);
			if (signal.aborted) return "The edit has closed";
			return resume(() =>
				edit.addWith(() => {
					const [lost] = unreadBy(given.clips);
					return lost ? `${lost} can't be read, so its length isn't known. Give its clip a length in seconds` : plan(given);
				})
			);
		}
	};
}
