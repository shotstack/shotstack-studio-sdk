import { type Player, PlayerType } from "@canvas/players/player";
import { calculateOverlap } from "@timeline/interaction/interaction-calculations";

/** The related clip while the luma plays under it, else the clip it overlaps most. One that plays under none keeps its related clip. */
export function findContentForLuma(track: Player[], luma: Player, getRelatedContentId: (lumaClipId: string) => string | null): Player | null {
	const contents = track.filter(clip => clip.playerType !== PlayerType.Luma);
	const relatedContentId = luma.clipId ? getRelatedContentId(luma.clipId) : null;
	const related = relatedContentId ? contents.find(clip => clip.clipId === relatedContentId) : undefined;
	const overlapWith = (clip: Player) => calculateOverlap(luma.getStart(), luma.getEnd(), clip.getStart(), clip.getEnd());
	if (related && overlapWith(related) > 0) return related;

	// Starting below zero lets the first clip win when nothing overlaps, so a single-clip track keeps its matte whatever the timing.
	let best: Player | null = null;
	let bestOverlap = -1;
	for (const clip of contents) {
		const overlap = overlapWith(clip);
		if (overlap > bestOverlap) {
			best = clip;
			bestOverlap = overlap;
		}
	}
	return related && bestOverlap <= 0 ? related : best;
}

export function findLumasForContent(track: Player[], content: Player, getRelatedContentId: (lumaClipId: string) => string | null): Player[] {
	return track.filter(clip => clip.playerType === PlayerType.Luma && findContentForLuma(track, clip, getRelatedContentId) === content);
}
