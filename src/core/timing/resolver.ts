/**
 * Timing resolution utilities for auto/end clip values.
 * @internal
 */

import type { Player } from "@canvas/players/player";
import { MEDIA_LOAD_DEADLINE_MS, toLoadUrl } from "@core/shared/utils";
import type { Asset } from "@schemas";

import { type ResolutionContext, type ResolvedTiming, type Seconds, type TimingIntent, isAliasReference, sec } from "./types";

const DEFAULT_AUTO_LENGTH_FALLBACK = sec(1);

const DEFAULT_AUTO_LENGTH_SEC = sec(3);

/** How long an "end" clip counts for as the next clip on its track is placed. Its own end follows theirs, so it can't place them. */
export const PENDING_END_LENGTH = sec(1);

export function resolveTimingIntent(intent: TimingIntent, context: Readonly<ResolutionContext>): ResolvedTiming {
	// Alias references must be resolved before calling this function
	if (isAliasReference(intent.start)) {
		throw new Error(`Cannot resolve alias reference "${intent.start}" - aliases must be resolved by TimingManager first`);
	}
	if (isAliasReference(intent.length)) {
		throw new Error(`Cannot resolve alias reference "${intent.length}" - aliases must be resolved by TimingManager first`);
	}

	// Resolve start
	const start: Seconds = intent.start === "auto" ? context.previousClipEnd : intent.start;

	// Resolve length
	let length: Seconds;
	if (intent.length === "end") {
		// Extend to timeline end (minimum 0.1s to prevent zero-length clips)
		length = sec(Math.max(context.timelineEnd - start, 0.1));
	} else if (intent.length === "auto") {
		// Use intrinsic duration if available, fallback otherwise
		length = context.intrinsicDuration ?? DEFAULT_AUTO_LENGTH_FALLBACK;
	} else {
		// Fixed value - use as-is
		length = intent.length;
	}

	return { start, length };
}

/** The src whose duration an "auto" length follows, for media assets. */
export function mediaSrc(asset: Asset): string | undefined {
	const { type, src } = asset as { type: string; src?: string };
	return ["video", "audio", "luma"].includes(type) ? src : undefined;
}

/** An "auto" length: the media's probed duration less its trim, or 3 s while no duration is known. */
export function autoLength(asset: Asset, durations?: ReadonlyMap<string, number>): Seconds {
	const src = mediaSrc(asset);
	const duration = src === undefined ? undefined : durations?.get(src);
	return duration === undefined ? DEFAULT_AUTO_LENGTH_SEC : sec(duration - ((asset as { trim?: number }).trim ?? 0));
}

// ─── Legacy Resolution Functions ──────────────────────────────────────────────
// These still access tracks directly. Prefer resolveTimingIntent with explicit context.

/** What `read` finds in a file's media element once its metadata is there. Null for a file that fails to load. */
export function probeMedia<Found>(
	src: string,
	read: (media: HTMLVideoElement) => Found,
	deadlineMs = MEDIA_LOAD_DEADLINE_MS
): Promise<Found | null | "timeout"> {
	return new Promise(resolve => {
		const video = document.createElement("video");
		let deadline: ReturnType<typeof setTimeout>;
		const finish = (found: Found | null | "timeout"): void => {
			clearTimeout(deadline);
			video.onloadedmetadata = null;
			video.onerror = null;
			if (found === "timeout") {
				video.removeAttribute("src");
				video.load();
			}
			resolve(found);
		};
		deadline = setTimeout(() => finish("timeout"), deadlineMs);
		video.preload = "metadata";
		video.crossOrigin = "anonymous";
		video.onloadedmetadata = () => finish(read(video));
		video.onerror = () => finish(null);
		video.src = toLoadUrl(src);
	});
}

export function probeMediaDuration(src: string, deadlineMs?: number): Promise<number | null | "timeout"> {
	return probeMedia(src, ({ duration }) => duration, deadlineMs);
}

/** Whether its length is an "end" one, which where the video ends can't go by */
export const runsToEnd = (clip: Player): boolean => {
	const { length } = clip.getTimingIntent();
	return isAliasReference(length) ? clip.followsEnd() : length === "end";
};

export function resolveAutoStart(trackIndex: number, clipIndex: number, tracks: Player[][]): Seconds {
	if (clipIndex === 0) {
		return sec(0);
	}

	const previousClip = tracks[trackIndex][clipIndex - 1];
	return runsToEnd(previousClip) ? sec(previousClip.getStart() + PENDING_END_LENGTH) : previousClip.getEnd();
}

export function resolveEndLength(clipStart: Seconds, timelineEnd: Seconds): Seconds {
	return sec(Math.max(0.1, timelineEnd - clipStart));
}

export function calculateTimelineEnd(tracks: Player[][]): Seconds {
	let max = sec(0);

	for (const track of tracks) {
		for (const clip of track) {
			// Exclude "end" clips to avoid circular dependency
			if (!runsToEnd(clip)) {
				max = sec(Math.max(max, clip.getEnd()));
			}
		}
	}

	return max;
}
