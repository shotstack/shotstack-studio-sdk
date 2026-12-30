import { type Player, PlayerType } from "@canvas/players/player";
import { calculateOverlap } from "@timeline/interaction/interaction-calculations";

import type { Edit } from "./edit-session";
import { type Volume, ends, refaded } from "./editing/fades";
import { closingStarts, isTrimmedAtStart, mainTrackOf, near, secondsFrom0 } from "./editing/main-track";
import { findContentForLuma } from "./luma-pairing";
import type { ResolvedEdit } from "./schemas";
import { sec } from "./timing/types";
import type { ClipUpdate } from "./transactions";

/** How a clip plays, and what goes by that */
export interface Fit {
	start: number;
	length: number;
	onMain: boolean;
	/** Whether its volume's keyframes end with it */
	fades: boolean;
	/** The clip a matte plays under, and how long after its start the matte's is */
	matte?: { of: string; by: number };
}
export type Fits = ReadonlyMap<string, Fit>;

/** After a `change`, `back` at a step of the history, since when no change has put anything elsewhere, or to `read` what is due without closing anything up */
export type When = "change" | "back" | "read";

/** A related clip is a matte's wherever it plays, and any other only while the matte plays with it */
function contentOf(edit: Edit, track: Player[], luma: Player): Player | null {
	const relatedOf = (id: string) => edit.getContentClipIdForLuma(id);
	const clip = findContentForLuma(track, luma, relatedOf);
	const isRelated = clip !== null && relatedOf(luma.clipId!) === clip.clipId;
	return clip && (isRelated || calculateOverlap(luma.getStart(), luma.getEnd(), clip.getStart(), clip.getEnd()) > 0) ? clip : null;
}

export function fitsOf(edit: Edit): Map<string, Fit> {
	const fits = new Map<string, Fit>();
	const main = new Set(mainTrackOf(edit)?.clips.map(({ id }) => id));
	edit.getTracks().forEach(track =>
		track.forEach(player => {
			if (!player.clipId) return;
			const [start, length] = [player.getStart(), player.getLength()];
			const { volume } = (edit.getDocument()?.getClipById(player.clipId)?.clip.asset ?? {}) as { volume?: Volume };
			const clip = player.playerType === PlayerType.Luma ? contentOf(edit, track, player) : null;
			fits.set(player.clipId, {
				...{ start, length, onMain: main.has(player.clipId), fades: Array.isArray(volume) && near(ends(volume), length, 0.01) },
				...(clip?.clipId && { matte: { of: clip.clipId, by: start - clip.getStart() } })
			});
		})
	);
	return fits;
}

/** The volume with its fades at the ends of a clip whose length isn't what it was, or undefined where they are there. `back` as in `When`. */
export function volumeDue(edit: Edit, clipId: string, length: number, was: Fit | undefined, back = false): Volume | undefined {
	if (!was || (!back && was.length === length)) return undefined;
	const { volume } = (edit.getDocument()?.getTemplateClip(clipId)?.asset ?? {}) as { volume?: Volume };
	return Array.isArray(volume) ? refaded(volume, back && was.fades ? ends(volume) : was.length, length) : undefined;
}

const clipsOf = ({ timeline }: ResolvedEdit) => new Map(timeline.tracks.flatMap(({ clips }) => clips.map(clip => [clip.id!, clip])));

/**
 * The starts that have to change for what holds to hold again, and the edit with them: a closed main track is closed up, and a matte is as far from its clip as it `was`.
 * A matte moves once, and what goes by another matte after that one: a clip can start where a matte ends.
 */
export function startsDue(edit: Edit, was: Fits | null, when: When): { starts: ReadonlyMap<string, number>; resolved: ResolvedEdit } {
	let resolved = edit.resolvedWith(new Map());
	if (!was) return { starts: new Map(), resolved };

	const back = when === "back";
	const now = clipsOf(resolved);
	const starts = when === "read" ? new Map<string, number>() : closingStarts(edit, resolved, was, back);
	if (starts.size > 0) resolved = edit.resolvedWith(starts);

	const matteOf = (track: Player[], luma: Player) => {
		const id = luma.clipId!;
		const [matte, old] = [now.get(id), was.get(id)];
		// The change itself put it there
		const isPut = !back && !(old?.matte && matte && near(matte.start, old.start));
		const of = (isPut ? contentOf(edit, track, luma)?.clipId : old?.matte?.of) ?? "";
		const [clip, clipWas] = [now.get(of), was.get(of)];
		if (!matte || !clip || (back && !clipWas) || !track.some(({ clipId }) => clipId === of) || edit.isStartHeld(id)) return [];
		// A trim of the clip's start leaves what plays under the rest of it
		const stays = isPut || !clipWas || (!back && isTrimmedAtStart(edit, clip, clipWas));
		return [{ id, of, by: stays ? matte.start - clip.start : old!.matte!.by }];
	};
	const mattes = edit.getTracks().flatMap(track => track.flatMap(clip => (clip.playerType === PlayerType.Luma ? matteOf(track, clip) : [])));
	const order = [...now.keys()];
	const isFixed = (id: string) => starts.has(id) || typeof edit.getDocument()!.getClipById(id)!.clip.start === "number";
	for (;;) {
		const clips = clipsOf(resolved);
		const due = mattes.flatMap(({ id, of, by }) => {
			// The timeline pairs a matte with its clip by exact timing, so equal starts stay equal
			const start = near(by, 0) ? clips.get(of)!.start : secondsFrom0(clips.get(of)!.start + by);
			return starts.has(id) || near(clips.get(id)!.start, start) ? [] : [{ id, of, start }];
		});
		if (due.length === 0) return { starts, resolved };
		const next = due.filter(({ of }, i) => i === 0 || isFixed(of) || order.indexOf(of) < order.indexOf(due[0].id));
		next.forEach(({ id, start }) => starts.set(id, start));
		resolved = edit.resolvedWith(starts);
	}
}

/** What has to hold after a change and doesn't yet: the starts, and a clip's fades at its ends */
export function updatesDue(edit: Edit, was: Fits, when: When): ClipUpdate[] {
	const { starts, resolved } = startsDue(edit, was, when);
	return [...clipsOf(resolved)].flatMap(([id, { length }]): ClipUpdate[] => {
		const start = starts.get(id);
		const volume = volumeDue(edit, id, length, was.get(id), when === "back");
		if (start === undefined && !volume) return [];
		return [{ id, updates: { ...(start !== undefined && { start: sec(start) }), ...(volume && { asset: { volume } }) } as ClipUpdate["updates"] }];
	});
}
