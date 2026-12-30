import type { Edit } from "@core/edit-session";

import { playingOf, playsFile, roomOf } from "./timing";

export interface ClipDescription {
	/** A video's or a sound's. Null for other clips. */
	file: {
		/** Seconds of the clip skipped at the start */
		trim: number;
		/** Left out where it changes along the clip */
		speed?: number;
		/** How long the whole file is, in seconds, once `files.length` or a clip has read it */
		lasts?: number;
		/** The longest the clip can be before its file ends. Left out where that isn't known. */
		room?: number;
	} | null;
}

/** @internal */
export function describeClip(edit: Edit, clipId: string): ClipDescription | null {
	const clip = edit.getResolvedClipById(clipId);
	if (!clip) return null;
	if (!playsFile(clip)) return { file: null };
	const { src, trim = 0, speed = 1 } = playingOf(clip);
	const lasts = src === undefined ? undefined : edit.files.knownLength(src);
	const room = roomOf(clip, lasts);
	return {
		file: { trim, ...(typeof speed === "number" && { speed }), ...(lasts !== undefined && { lasts }), ...(room !== undefined && { room }) }
	};
}
