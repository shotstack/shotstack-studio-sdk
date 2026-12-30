import { TIME_EPSILON } from "@animations/keyframe-builder";
import { type Player, PlayerType } from "@canvas/players/player";
import { calculateOverlap } from "@timeline/interaction/interaction-calculations";

import type { Edit } from "./edit-session";
import { type Volume, ends, refaded } from "./editing/fades";
import { findContentForLuma } from "./luma-pairing";
import { sec } from "./timing/types";
import type { ClipUpdate } from "./transactions";

/** How a clip plays, and what goes by that */
export interface Fit {
	start: number;
	length: number;
	/** Whether its volume's keyframes end with it */
	fades: boolean;
	/** The clip a matte plays under, and how long after its start the matte's is */
	matte?: { of: string; by: number };
}
export type Fits = ReadonlyMap<string, Fit>;

const near = (a: number, b: number, within = TIME_EPSILON) => Math.abs(a - b) <= within;

/** A related clip is a matte's wherever it plays, and any other only while the matte plays with it */
function contentOf(edit: Edit, track: Player[], luma: Player): Player | null {
	const relatedOf = (id: string) => edit.getContentClipIdForLuma(id);
	const clip = findContentForLuma(track, luma, relatedOf);
	const isRelated = clip !== null && relatedOf(luma.clipId!) === clip.clipId;
	return clip && (isRelated || calculateOverlap(luma.getStart(), luma.getEnd(), clip.getStart(), clip.getEnd()) > 0) ? clip : null;
}

export function fitsOf(edit: Edit): Map<string, Fit> {
	const fits = new Map<string, Fit>();
	edit.getTracks().forEach(track =>
		track.forEach(player => {
			if (!player.clipId) return;
			const [start, length] = [player.getStart(), player.getLength()];
			const { volume } = (edit.getDocument()?.getClipById(player.clipId)?.clip.asset ?? {}) as { volume?: Volume };
			const clip = player.playerType === PlayerType.Luma ? contentOf(edit, track, player) : null;
			fits.set(player.clipId, {
				...{ start, length, fades: Array.isArray(volume) && near(ends(volume), length, 0.01) },
				...(clip?.clipId && { matte: { of: clip.clipId, by: start - clip.getStart() } })
			});
		})
	);
	return fits;
}

/** The volume with its fades at the ends of a clip whose length isn't what it was, or undefined where they are there. `back` as in `updatesDue`. */
export function volumeDue(edit: Edit, clipId: string, length: number, was: Fit | undefined, back = false): Volume | undefined {
	if (!was || (!back && was.length === length)) return undefined;
	const { volume } = (edit.getDocument()?.getTemplateClip(clipId)?.asset ?? {}) as { volume?: Volume };
	return Array.isArray(volume) ? refaded(volume, back && was.fades ? ends(volume) : was.length, length) : undefined;
}

/** Where a matte starts to be as far from its clip as it was, or undefined where it is, or where the change itself or the edit's own words put it */
function startDue(edit: Edit, luma: Player, was: Fits, back: boolean): number | undefined {
	const { start: from, matte } = was.get(luma.clipId!) ?? {};
	const clip = matte && edit.getPlayerByClipId(matte.of);
	const old = matte && was.get(matte.of);
	if (from === undefined || !clip || !old || clip.layer !== luma.layer) return undefined;

	// The timeline pairs a matte with its clip by exact timing, so equal starts stay equal
	const start = near(matte.by, 0) ? clip.getStart() : Math.max(0, Math.round((clip.getStart() + matte.by) * 1e6) / 1e6);
	if (near(luma.getStart(), start) || edit.isStartHeld(luma.clipId!)) return undefined;
	// A trim of the clip's start leaves what plays under the rest of it
	const isTrimmed = near(clip.getEnd(), old.start + old.length) && clip.getTimingIntent().length !== "end";
	return !back && (isTrimmed || !near(luma.getStart(), from)) ? undefined : start;
}

/**
 * What has to hold after a change and doesn't yet: a matte is as far from its clip as it `was`, and a clip's fades are at its ends.
 * It leaves out the clips `given` before, and what goes by a matte that has yet to move: a clip can start or end where one ends.
 * `back` at a step of the history, no change has put a volume or a matte anywhere else since.
 */
export function updatesDue(edit: Edit, was: Fits, { back, given }: { back: boolean; given: ReadonlySet<string> }): ClipUpdate[] {
	const players = edit.getTracks().flat();
	const due = players.filter(({ clipId }) => clipId && !given.has(clipId));
	const starts = due.flatMap((player): ClipUpdate[] => {
		const start = startDue(edit, player, was, back);
		return start === undefined ? [] : [{ id: player.clipId!, updates: { start: sec(start) } }];
	});
	if (starts.length > 0) {
		const at = (id?: string) => players.findIndex(({ clipId }) => clipId === id);
		return starts.filter(({ id }, i) => i === 0 || at(was.get(id)?.matte?.of) < at(starts[0].id));
	}
	return due.flatMap((player): ClipUpdate[] => {
		const volume = volumeDue(edit, player.clipId!, player.getLength(), was.get(player.clipId!), back);
		return volume ? [{ id: player.clipId!, updates: { asset: { volume } } as ClipUpdate["updates"] }] : [];
	});
}
