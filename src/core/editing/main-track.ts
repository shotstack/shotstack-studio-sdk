import { TIME_EPSILON } from "@animations/keyframe-builder";
import type { Edit } from "@core/edit-session";
import type { Fit, Fits } from "@core/fits";
import type { ResolvedClip, ResolvedEdit } from "@core/schemas";
import { PENDING_END_LENGTH, runsToEnd } from "@core/timing/resolver";
import { type Seconds, sec } from "@core/timing/types";

/** The lowest track with pictures, by its place among the tracks from the top, with its clips in the order they play. Mattes aren't among them. */
export interface MainTrack {
	index: number;
	clips: ResolvedClip[];
}

/** Starts in a saved edit can be rounded to the millisecond */
const CLOSED_UP = 0.001;
const PICTURES = new Set(["image", "video", "svg"]);

export const near = (a: number, b: number, within = TIME_EPSILON): boolean => Math.abs(a - b) <= within;
export const secondsFrom0 = (seconds: number): Seconds => sec(Math.max(0, Math.round(seconds * 1e6) / 1e6));

export function mainTrackOf(edit: Edit, { timeline: { tracks } }: ResolvedEdit = edit.getResolvedEdit()): MainTrack | null {
	const ignores = edit.clipRules.items().at(-1)?.ignores;
	const index = tracks.findLastIndex(({ clips }) => clips.some(clip => PICTURES.has(clip.asset.type) && !ignores?.(clip)));
	if (index < 0) return null;
	return { index, clips: tracks[index].clips.filter(({ asset }) => asset.type !== "luma").sort((a, b) => a.start - b.start) };
}

/** @internal The main track, where a rule keeps it closed up */
export const closedTrackOf = (edit: Edit, resolved?: ResolvedEdit): MainTrack | null =>
	edit.clipRules.items().at(-1)?.closed ? mainTrackOf(edit, resolved) : null;

/** @internal Whether only the start of the clip has gone elsewhere, as its end is where it was */
export const isTrimmedAtStart = (edit: Edit, { id, start, length }: ResolvedClip, was: Fit): boolean =>
	near(start + length, was.start + was.length) && edit.getDocument()!.getClipById(id!)!.clip.length !== "end";

/**
 * @internal The starts that close the main track up, and those of what goes along with its clips. None where no rule asks for it.
 * `back` as in `When`: only a track that was closed up closes up again, and no word that says when a clip starts gives way, as no undo would bring it back.
 */
export function closingStarts(edit: Edit, resolved: ResolvedEdit, was: Fits, back: boolean): Map<string, number> {
	const starts = new Map<string, number>();
	const rules = edit.clipRules.items().at(-1);
	const main = closedTrackOf(edit, resolved);
	if (!main) return starts;

	const row: Array<ResolvedClip | { id?: string; start: unknown; asset: { type: string } }> = edit.getDocument()!.getClipsInTrack(main.index);
	const wordOf = (id?: string) => row.find(clip => clip.id === id)!.start;
	const onMain = (id?: string) => (was.get(id!)?.onMain ? was.get(id!) : undefined);
	// The track adds up as a render has it, where an "end" clip that isn't last counts for a second
	const ending = edit.getTracks()[main.index]?.filter(runsToEnd) ?? [];
	const lasts = (id: string, length: number) =>
		ending.some(({ clipId }) => clipId === id) ? PENDING_END_LENGTH : Math.max(0, edit.timingManager.savedLength(id) ?? length);
	// Where a clip is put, or where it was if only others have moved it
	const places = new Map(
		main.clips.map(clip => {
			const old = onMain(clip.id);
			return [clip.id, old && (back || typeof wordOf(clip.id) !== "number" || isTrimmedAtStart(edit, clip, old)) ? old.start : clip.start];
		})
	);
	const isKept = ({ id }: ResolvedClip) => Number(places.get(id) === onMain(id)?.start);
	const order = main.clips.sort((a, b) => places.get(a.id)! - places.get(b.id)! || isKept(a) - isKept(b));

	const moves: { from: number; to: number; by: number }[] = [];
	let at = 0;
	let end = 0;
	let wasClosed = true;
	order.forEach(({ id, start, length }, place) => {
		const old = onMain(id);
		wasClosed &&= !!old && near(old.start, end, CLOSED_UP);
		if (old) {
			const lasted = lasts(id!, old.length);
			end += lasted;
			moves.push({ from: old.start - TIME_EPSILON, to: old.start + Math.max(old.length, lasted) - TIME_EPSILON, by: at - old.start });
		}
		const index = row.findIndex(clip => clip.id === id);
		// A render adds up the lengths of all that is before an "auto" start on its track, mattes too
		const follows = row[index - 1]?.id === order[place - 1]?.id && !row.slice(0, index).some(({ asset }) => asset.type === "luma");
		if (wordOf(id) === "auto" ? !follows : !near(start, at, CLOSED_UP)) starts.set(id!, secondsFrom0(at));
		at += lasts(id!, length);
	});
	if (back && (!wasClosed || [...starts.keys()].some(id => edit.isStartHeld(id)))) return new Map();
	if (!rules?.carries?.()) return starts;

	resolved.timeline.tracks.forEach(({ clips }, track) =>
		clips.forEach(({ id, start, asset }) => {
			const old = was.get(id!);
			if (!old || old.onMain || track === main.index || ["audio", "luma"].includes(asset.type)) return;
			const by = moves.find(({ from, to }) => old.start >= from && old.start < to)?.by ?? 0;
			if ((!back && !near(start, old.start)) || near(start, old.start + by, CLOSED_UP) || edit.isStartHeld(id!)) return;
			starts.set(id!, secondsFrom0(old.start + by));
		})
	);
	return starts;
}
