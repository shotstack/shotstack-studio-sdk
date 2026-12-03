import { type Player, PlayerType } from "@canvas/players/player";
import { calculateOverlap } from "@timeline/interaction/interaction-calculations";

/** The related clip if it's still on the track, else the clip the luma overlaps most. */
export function findContentForLuma(track: Player[], luma: Player, getRelatedContentId: (lumaClipId: string) => string | null): Player | null {
	const contents = track.filter(clip => clip.playerType !== PlayerType.Luma);
	const relatedContentId = luma.clipId ? getRelatedContentId(luma.clipId) : null;
	const related = relatedContentId ? contents.find(clip => clip.clipId === relatedContentId) : undefined;
	if (related) return related;

	// Starting below zero lets the first clip win when nothing overlaps, so a single-clip track keeps its matte whatever the timing.
	let best: Player | null = null;
	let bestOverlap = -1;
	for (const clip of contents) {
		const overlap = calculateOverlap(luma.getStart(), luma.getEnd(), clip.getStart(), clip.getEnd());
		if (overlap > bestOverlap) {
			best = clip;
			bestOverlap = overlap;
		}
	}
	return best;
}

export function findLumaForContent(track: Player[], content: Player, getRelatedContentId: (lumaClipId: string) => string | null): Player | null {
	return track.find(clip => clip.playerType === PlayerType.Luma && findContentForLuma(track, clip, getRelatedContentId) === content) ?? null;
}
