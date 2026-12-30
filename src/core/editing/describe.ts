import type { Edit } from "@core/edit-session";

import { colorIn } from "./color";
import { type Motion, motionOf, type SlowMotion, type WordMotion } from "./motion";
import { fadesOf, isHeard, isMuted } from "./sound";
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
	/** Null for a clip that makes no sound */
	sound: {
		/** Left out where it moves in another way than a fade */
		volume?: number;
		muted: boolean;
		/** In seconds, 0 for none. Left out where `volume` is. */
		fadeIn?: number;
		fadeOut?: number;
	} | null;
	/** Null for a clip that can't be seen */
	motion: { in?: Motion; out?: Motion; slow?: SlowMotion; words?: WordMotion } | null;
	/** Of words, or of a drawing that has only one. Null for other clips, and for words that don't say. */
	color: string | null;
}

/** @internal */
export function describeClip(edit: Edit, clipId: string): ClipDescription | null {
	const clip = edit.getResolvedClipById(clipId);
	if (!clip) return null;
	const fades = fadesOf(clip);
	const sound = isHeard(clip) ? { muted: isMuted(clip), ...(fades && { volume: fades.level, fadeIn: fades.in, fadeOut: fades.out }) } : null;
	const seen = { motion: motionOf(clip), color: colorIn(clip.asset) ?? null };
	if (!playsFile(clip)) return { file: null, sound, ...seen };
	const { src, trim = 0, speed = 1 } = playingOf(clip);
	const lasts = src === undefined ? undefined : edit.files.knownLength(src);
	const room = roomOf(clip, lasts);
	return {
		file: { trim, ...(typeof speed === "number" && { speed }), ...(lasts !== undefined && { lasts }), ...(room !== undefined && { room }) },
		sound,
		...seen
	};
}
