import type { Edit } from "@core/edit-session";
import type { ResolvedClip, Tween } from "@schemas";

import type { ClipActions, Facts } from "./clip-changes";

/** In seconds, as at the timeline's own edges */
const SHORTEST = 0.1;
/** For a speed that follows from a length */
const [SLOWEST, FASTEST] = [0.1, 10];
/** Times are written in whole milliseconds */
const MILLISECOND = 0.001;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
const near = (a: number, b: number) => Math.abs(a - b) < MILLISECOND;

interface Playing {
	src?: string;
	/** Seconds of the clip: one at double speed skips twice as much of its file */
	trim?: number;
	speed?: number | Tween[];
}
/** @internal */
export const playingOf = ({ asset }: ResolvedClip): Playing => asset as Playing;
/** @internal */
export const playsFile = ({ asset: { type } }: ResolvedClip): boolean => type === "video" || type === "audio";
const fileOf = (clip: ResolvedClip) => (playsFile(clip) ? playingOf(clip).src : undefined);

/** Which part of its file a clip plays, in the clip's own seconds */
const partOf = (clip: ResolvedClip) => ({ trim: playingOf(clip).trim ?? 0, length: clip.length as number });

const isAnimated = (clip: ResolvedClip) => Array.isArray(playingOf(clip).speed);
/** A paused clip counts as one at its file's own speed */
const rateOf = (clip: ResolvedClip): number => Number(playingOf(clip).speed) || 1;

/** How long the file is at the clip's speed. Until it has been read, the part in use is all there is to it. */
const whole = (clip: ResolvedClip, lasts?: number) => (lasts === undefined ? partOf(clip).trim + clip.length : lasts / rateOf(clip));

/** @internal The longest a clip can be before its file ends, where that is known */
export const roomOf = (clip: ResolvedClip, lasts?: number): number | undefined =>
	lasts === undefined || isAnimated(clip) ? undefined : Math.max(SHORTEST, whole(clip, lasts) - partOf(clip).trim);

/** What is new in the part a clip plays. A length that is a word stays one where it comes to the same. */
function played(clip: ResolvedClip, { trim, length }: { trim: number; length: number }, { kept, lasts }: Facts) {
	const was = partOf(clip);
	// An "auto" length runs to the end of the file, whatever the speed
	const comesTo = kept.length === "auto" && lasts !== undefined ? lasts - trim : was.length;
	return {
		...(!near(length, comesTo) && { length: round(length) }),
		...(!near(trim, was.trim) && { asset: { trim: round(trim) } })
	};
}

/** @internal When the next clip on the track starts that this one doesn't play over. Those that follow it with an "auto" start move along, and don't count. */
export function startOfNext(edit: Edit, clipId: string): number {
	const { trackIndex, clipIndex: at } = edit.getClipPositionById(clipId)!;
	const track = edit.getResolvedEdit().timeline.tracks[trackIndex].clips;
	const end = track[at].start + track[at].length;
	const kept = edit.getDocument()!.getClipsInTrack(trackIndex);
	const following = kept.slice(at + 1).findIndex(({ start }) => start !== "auto");
	const rest = following === -1 ? [] : track.slice(at + 1 + following);
	return Math.min(...[...track.slice(0, at), ...rest].map(({ start }) => start).filter(start => start > end - MILLISECOND));
}

const ANIMATED = "This clip's speed changes as it plays";
const uncut = (clip: ResolvedClip): string | undefined => {
	if (!playsFile(clip)) return "Only a video or a sound can be trimmed";
	return isAnimated(clip) ? ANIMATED : undefined;
};

/** @internal */
export const TIMING: Pick<ClipActions, "clip.timing" | "clip.trim" | "clip.slip" | "clip.speed"> = {
	"clip.timing": {
		reads: fileOf,
		change: (clip, { length = clip.length }, facts) =>
			played(clip, { ...partOf(clip), length: Math.min(length, roomOf(clip, facts.lasts) ?? Infinity) }, facts)
	},
	"clip.trim": {
		reads: fileOf,
		refuses: (clip, payload) => ((payload as { time?: number }).time === undefined ? uncut(clip) : "Trim by some seconds or to a time, not both"),
		change(clip, { edge, by = 0 }, facts) {
			const { trim, length } = partOf(clip);
			if (edge === "end") {
				const most = Math.max(SHORTEST, whole(clip, facts.lasts) - trim);
				return played(clip, { trim, length: clamp(length + by, SHORTEST, most) }, facts);
			}
			const to = clamp(trim + by, 0, trim + length - SHORTEST);
			return played(clip, { trim: to, length: length + trim - to }, facts);
		}
	},
	"clip.slip": {
		reads: fileOf,
		refuses: uncut,
		change(clip, { by = 0 }, facts) {
			const { trim, length } = partOf(clip);
			return played(clip, { trim: clamp(trim + by, 0, Math.max(0, whole(clip, facts.lasts) - length)), length }, facts);
		}
	},
	"clip.speed": {
		refuses(clip) {
			if (isAnimated(clip)) return ANIMATED;
			return "duck" in clip.asset && clip.asset.duck ? "Turn off ducking to change speed" : undefined;
		},
		change(clip, payload, { kept, nextStart = Infinity }) {
			const { speed, length } = payload as { speed?: number; length?: number };
			const { trim } = partOf(clip);
			const rate = rateOf(clip);
			const fitting = length === undefined || near(length, clip.length) ? rate : clamp((clip.length * rate) / length, SLOWEST, FASTEST);
			const to = speed ?? fitting;
			// A clip that is paused stays as long as it is
			const by = to ? rate / to : 1;
			const next = Math.min(Math.max(SHORTEST, clip.length * by), nextStart - clip.start);
			// An "auto" length doesn't follow the speed, so it can't stay
			const stays = by === 1 || kept.length === "end" || (kept.length !== "auto" && near(next, clip.length));
			return {
				...(!stays && { length: round(next) }),
				asset: { speed: to === 1 ? undefined : to, ...(!near(trim * by, trim) && { trim: round(trim * by) }) }
			};
		}
	}
};
