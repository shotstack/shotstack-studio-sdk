import type { Edit } from "@core/edit-session";

const ELIGIBLE_TYPES = new Set(["video", "audio", "text-to-speech"]);

/** Where the clip is whose speech a caption with no source follows: the lowest video, audio or voice clip */
export function findCaptionSource(edit: Edit): { trackIndex: number; clipIndex: number } | null {
	const { tracks } = edit.getEdit().timeline;
	for (let trackIndex = tracks.length - 1; trackIndex >= 0; trackIndex -= 1) {
		const clipIndex = tracks[trackIndex].clips.findIndex(({ asset }) => ELIGIBLE_TYPES.has((asset as { type?: string } | undefined)?.type ?? ""));
		if (clipIndex >= 0) return { trackIndex, clipIndex };
	}
	return null;
}

/**
 * Generate a deterministic alias from a clip ID.
 * Uses the last 8 characters of the ID (stable across track reorders).
 */
export function generateAlias(clipId: string): string {
	return `source_${clipId.slice(-8)}`;
}

/**
 * Ensure a target clip has an alias. If it already has one, return it.
 * Otherwise generate one and apply it via edit.updateClip().
 */
export async function ensureClipAlias(edit: Edit, trackIdx: number, clipIdx: number): Promise<string> {
	const clip = edit.getDocumentClip(trackIdx, clipIdx);
	const existing = (clip as { alias?: string } | null)?.alias;
	if (existing) return existing;

	const clipId = edit.getClipId(trackIdx, clipIdx);
	if (!clipId) throw new Error(`No clip ID at track ${trackIdx}, clip ${clipIdx}`);

	const alias = generateAlias(clipId);
	await edit.updateClip(trackIdx, clipIdx, { alias } as Record<string, unknown>);
	return alias;
}
