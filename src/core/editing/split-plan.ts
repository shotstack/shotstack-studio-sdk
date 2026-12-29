import { KeyframeBuilder, TIME_EPSILON } from "@animations/keyframe-builder";
import { type Seconds, sec } from "@core/timing/types";
import type { Clip, ResolvedClip, Tween } from "@schemas";

type StartTrim = (t: Seconds) => number | null;

export interface SplitInput {
	clip: Clip;
	resolved: ResolvedClip;
	cut: Seconds;
	frame: Seconds;
	isReferenced: boolean;
	isGenerating: boolean;
	/** A merge field feeds the `start`, `length` or `asset.trim` of the clip or of a luma the cut goes through. */
	isTimingBound: boolean;
	startTrim: StartTrim;
	/** The lumas on the clip that the cut goes through. */
	lumas?: { clip: Clip; resolved: ResolvedClip; unmeasured?: boolean; startTrim: StartTrim }[];
}

export interface SplitPlan {
	first: Partial<Clip>;
	second: Clip;
	lumas: { first: Partial<Clip>; second: Clip }[];
}

export interface SplitRefusal {
	refused: string;
}

// With no in-point to move, these would replay from their start in a second half; a luma splits only with its content
const UNSPLITTABLE_TYPES = new Set(["rich-caption", "html5", "html", "image-to-video", "title", "luma"]);

// Types whose "auto" length is the source duration minus trim, so it still ends in place once the trim moves
const AUTO_LENGTH_FROM_TRIM = new Set(["video", "audio"]);

const FADE_KEY: Record<string, string> = { audio: "effect", video: "volumeEffect" };

// Playhead times carry float error, and a cut exactly one frame in must count as inside
const EPSILON = 1e-6;

type Fields = Record<string, unknown>;

const typeOf = (clip: Clip | ResolvedClip): string => (clip.asset as { type: string }).type;

const without = (fields: Fields, key: string): Fields => {
	const next = { ...fields };
	delete next[key];
	return next;
};

const isTween = (item: unknown): boolean => typeof item === "object" && item !== null && ("from" in item || "to" in item);

/** Rebuilds `value` with every array of tweens replaced by `fn`'s result, keeping the reference of anything it leaves alone. */
function mapTweens(value: unknown, fn: (tweens: Tween[], key: string) => unknown, key = ""): unknown {
	if (Array.isArray(value)) {
		if (value.length > 0 && value.every(isTween)) return fn(value as Tween[], key);
		const items = value.map(item => mapTweens(item, fn, key));
		return items.some((item, index) => item !== value[index]) ? items : value;
	}
	if (typeof value !== "object" || value === null) return value;
	const entries = Object.entries(value).map(([name, child]) => [name, mapTweens(child, fn, name)] as const);
	return entries.some(([name, child]) => child !== (value as Fields)[name]) ? Object.fromEntries(entries) : value;
}

function someTweens(clip: Clip, test: (tweens: Tween[], key: string) => boolean): boolean {
	let found = false;
	mapTweens(clip, (tweens, key) => {
		found ||= test(tweens, key);
		return tweens;
	});
	return found;
}

function hasLinkedTiming(clip: Clip): boolean {
	const { trim } = clip.asset as { trim?: unknown };
	return (
		(typeof clip.start === "string" && clip.start !== "auto") ||
		(typeof clip.length === "string" && clip.length !== "auto" && clip.length !== "end") ||
		typeof trim === "string" ||
		someTweens(clip, tweens => tweens.some(({ start, length }) => typeof start === "string" || typeof length === "string"))
	);
}

// Numbers are never strings; the two name fields are, unless a merge field stands in
const isLinkedField = ([field, value]: [string, unknown]): boolean =>
	typeof value === "string" && (!["interpolation", "easing"].includes(field) || value.includes("{{"));

const hasLinkedKeyframes = (clip: Clip): boolean => someTweens(clip, tweens => tweens.some(tween => Object.entries(tween).some(isLinkedField)));

type Timed = Tween & { start: number; length: number };

// The player skips a tween without a numeric start and length
const hasTiming = (tween: Tween): tween is Timed => Number.isFinite(tween.start) && Number.isFinite(tween.length);

// The keyframe builder throws on these, so the player never draws them
const hasOverlappingKeyframes = (clip: Clip): boolean =>
	someTweens(clip, tweens => {
		const timed = tweens.filter(hasTiming).sort((a, b) => a.start - b.start);
		return timed.some((tween, i) => i > 0 && timed[i - 1].start + timed[i - 1].length - tween.start > TIME_EPSILON);
	});

// Easing restarts on each side of a cut, which changes the source span a speed ramp covers
const splitsBezierSpeed = (clip: Clip, at: number): boolean =>
	someTweens(clip, (tweens, key) =>
		tweens.some(
			tween =>
				key === "speed" &&
				hasTiming(tween) &&
				tween.interpolation === "bezier" &&
				tween.start < at - EPSILON &&
				tween.start + tween.length > at + EPSILON
		)
	);

const numberOr0 = (value: unknown): number => (typeof value === "number" ? value : 0);

// A bezier gap uses "smooth" handles, which no named easing has, so easeInOut stands in
function gapBetween(previous: Timed, next: Timed, linear: boolean): Timed {
	const start = previous.start + previous.length;
	const interpolation = linear ? "linear" : (next.interpolation ?? "linear");
	const gap: Timed = { from: numberOr0(previous.to), to: numberOr0(next.from), start, length: next.start - start, interpolation };
	return interpolation === "bezier" ? { ...gap, easing: "easeInOut" } : gap;
}

/** Cuts keyframes `cut` seconds into their clip; `linearGaps` bridges the gaps between them linearly, as video speed does. */
export function splitTweens(tweens: Tween[], cut: Seconds, linearGaps = false): [Tween[], Tween[]] {
	const timed = tweens.filter(hasTiming).sort((a, b) => a.start - b.start);
	if (timed.length === 0) return [tweens, []];

	const index = timed.findIndex(tween => tween.start >= cut - EPSILON);
	const split = index === -1 ? timed.length : index;
	const first: Tween[] = timed.slice(0, split);
	const second: Tween[] = timed.slice(split).map(tween => ({ ...tween, start: Math.max(0, tween.start - cut) }));

	const last = first[first.length - 1] as Timed | undefined;
	const crossing = last && last.start + last.length > cut + EPSILON ? (first.pop() as Timed) : undefined;
	const segment = crossing ?? (last && timed[split] ? gapBetween(last, timed[split], linearGaps) : undefined);
	// A flat gap holds one value on both halves
	if (segment && (crossing || segment.from !== segment.to)) {
		const value = (linearGaps && !crossing ? new KeyframeBuilder([segment]) : new KeyframeBuilder(timed)).getValue(cut);
		// A constant segment holds `from` through the cut, so both pieces keep their endpoints
		const lead = { ...segment, length: cut - segment.start, ...(segment.interpolation === "constant" ? {} : { to: value }) };
		const tail = { ...segment, start: 0, length: segment.start + segment.length - cut, from: value };
		if (lead.length > EPSILON) first.push(lead);
		if (tail.length > EPSILON) second.unshift(tail);
	}
	return [[...first, ...tweens.filter(tween => !hasTiming(tween))], second];
}

// A half with no tweens left is the value the whole curve holds there, written as a plain number
function tweenHalf(tweens: Tween[], cut: Seconds, linearGaps: boolean, side: 0 | 1): Tween[] | number {
	const half = splitTweens(tweens, cut, linearGaps)[side];
	if (half.length === 0) return new KeyframeBuilder(tweens).getValue(cut);
	return half.length === tweens.length && half.every((tween, i) => tween === tweens[i]) ? tweens : half;
}

function textAnimationEnd(resolved: ResolvedClip): number {
	const { animation } = resolved.asset as { animation?: { duration?: unknown } };
	if (!animation) return 0;
	// Without a duration the canvas sizes the animation to the text, capped at 90% of the clip
	return typeof animation.duration === "number" ? animation.duration : resolved.length * 0.9;
}

/** Whether `time` is at least a frame inside the clip at both ends. A NaN time is outside. */
export function isInsideClip(start: number, length: number, time: number, frame: number): boolean {
	return time - start >= frame - EPSILON && start + length - time >= frame - EPSILON;
}

function refusal({ clip, resolved, cut, frame, lumas = [], isGenerating, isReferenced, isTimingBound }: SplitInput): string | null {
	const type = typeOf(resolved);
	if (UNSPLITTABLE_TYPES.has(type)) return "This clip type can't be split";
	// Its second half would replay the animation from its start
	if (type === "rich-text" && (resolved.asset as { animation?: unknown }).animation) return "Text with an animation can't be split";
	if (isGenerating) return "Wait for the clip to finish generating";
	if (isReferenced) return "Another clip is linked to this one";
	const clips = [clip, ...lumas.map(luma => luma.clip)];
	if (isTimingBound || clips.some(hasLinkedTiming)) return "This clip's timing is linked, so it can't be split";
	if (clips.some(hasLinkedKeyframes)) return "This clip's keyframes are linked, so it can't be split";
	if (clips.some(hasOverlappingKeyframes)) return "This clip's keyframes overlap, so it can't be split";
	if (splitsBezierSpeed(clip, cut - resolved.start)) return "Split before or after the speed change";

	if (!isInsideClip(resolved.start, resolved.length, cut, frame)) return "Move the playhead inside the clip";
	if (type === "text" && cut - resolved.start < textAnimationEnd(resolved)) return "Split after the text animation finishes";
	return null;
}

function halves(clip: Clip, resolved: ResolvedClip, cut: Seconds, startTrim: StartTrim): { first: Partial<Clip>; second: Clip } {
	const type = typeOf(resolved);
	const t = sec(cut - resolved.start);
	const keyframed = (side: 0 | 1) => mapTweens(clip, (tweens, key) => tweenHalf(tweens, t, key === "speed", side)) as Fields;
	const firstClip = keyframed(0);
	const first: Fields = { length: t };
	for (const [key, value] of Object.entries(firstClip)) {
		if (key !== "asset" && value !== (clip as Fields)[key]) first[key] = value;
	}
	const second: Fields = without(without(structuredClone(keyframed(1)), "id"), "alias");
	const keepsLength = clip.length === "end" || (clip.length === "auto" && AUTO_LENGTH_FROM_TRIM.has(type));
	// An "auto" start follows the first half's end, so the halves stay joined when earlier clips move
	second["start"] = clip.start === "auto" ? "auto" : cut;
	second["length"] = keepsLength ? clip.length : resolved.start + resolved.length - cut;

	let firstAsset = firstClip["asset"] as Fields;
	let secondAsset = second["asset"] as Fields;
	const trim = startTrim(t);
	if (trim !== null) secondAsset = { ...secondAsset, trim };

	const fadeKey = FADE_KEY[type];
	const fade = fadeKey ? (resolved.asset as Fields)[fadeKey] : undefined;
	if (fade === "fadeInFadeOut") {
		firstAsset = { ...firstAsset, [fadeKey]: "fadeIn" };
		secondAsset = { ...secondAsset, [fadeKey]: "fadeOut" };
	} else if (fade === "fadeIn") {
		secondAsset = without(secondAsset, fadeKey);
	} else if (fade === "fadeOut") {
		firstAsset = without(firstAsset, fadeKey);
	}
	if (type === "text") secondAsset = without(secondAsset, "animation");

	if (firstAsset !== clip.asset) first["asset"] = firstAsset;
	second["asset"] = secondAsset;

	const transition = clip.transition as Fields | undefined;
	if (transition?.["out"] !== undefined) first["transition"] = transition["in"] === undefined ? undefined : { in: transition["in"] };
	if (transition?.["out"] === undefined) delete second["transition"];
	else second["transition"] = { out: transition["out"] };

	return { first: first as Partial<Clip>, second: second as Clip };
}

/**
 * Plans cutting a clip in two at `cut`, timeline seconds, along with the lumas the cut goes through.
 * The first half keeps the clip's identity; the second is a new clip starting at the cut.
 */
export function planSplit(input: SplitInput): SplitPlan | SplitRefusal {
	const refused = refusal(input);
	if (refused) return { refused };

	const { first, second } = halves(input.clip, input.resolved, input.cut, input.startTrim);
	const { cut } = input;
	const lumas = (input.lumas ?? []).map(({ clip, resolved, unmeasured, startTrim }) => {
		const luma = halves(clip, resolved, cut, startTrim);
		// The timeline pairs a luma over a whole clip by exact timing, so its halves take numbers, as an "auto" or "end" length could drift
		return {
			first: { ...luma.first, start: resolved.start, length: sec(cut - resolved.start) },
			second: { ...luma.second, start: cut, length: unmeasured ? clip.length : sec(resolved.start + resolved.length - cut) }
		};
	});
	return { first, second, lumas };
}
