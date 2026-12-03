import { type Seconds, sec } from "@core/timing/types";
import type { Clip, ResolvedClip } from "@schemas";

type StartTrim = (t: Seconds) => number | null;

export interface SplitInput {
	clip: Clip;
	resolved: ResolvedClip;
	cut: Seconds;
	frame: Seconds;
	isReferenced: boolean;
	isGenerating: boolean;
	/** A merge field feeds the clip's or its luma's `start`, `length` or `asset.trim`. */
	isTimingBound: boolean;
	startTrim: StartTrim;
	luma?: { clip: Clip; resolved: ResolvedClip; startTrim: StartTrim };
}

export interface SplitPlan {
	first: Partial<Clip>;
	second: Clip;
	lumaFirst?: Partial<Clip>;
	lumaSecond?: Clip;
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

function hasLinkedTiming(clip: Clip): boolean {
	const { trim } = clip.asset as { trim?: unknown };
	return (
		(typeof clip.start === "string" && clip.start !== "auto") ||
		(typeof clip.length === "string" && clip.length !== "auto" && clip.length !== "end") ||
		typeof trim === "string"
	);
}

const isTween = (item: unknown): boolean => typeof item === "object" && item !== null && ("from" in item || "to" in item);

function hasKeyframes(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(item => isTween(item) || hasKeyframes(item));
	return typeof value === "object" && value !== null && Object.values(value).some(hasKeyframes);
}

function textAnimationEnd(resolved: ResolvedClip): number {
	const { animation } = resolved.asset as { animation?: { duration?: unknown } };
	if (!animation) return 0;
	// Without a duration the canvas sizes the animation to the text, capped at 90% of the clip
	return typeof animation.duration === "number" ? animation.duration : resolved.length * 0.9;
}

function refusal({ clip, resolved, cut, frame, luma, isGenerating, isReferenced, isTimingBound }: SplitInput): string | null {
	const type = typeOf(resolved);
	if (UNSPLITTABLE_TYPES.has(type)) return "This clip type can't be split";
	// Its second half would replay the animation from its start
	if (type === "rich-text" && (resolved.asset as { animation?: unknown }).animation) return "Text with an animation can't be split";
	if (isGenerating) return "Wait for the clip to finish generating";
	if (isReferenced) return "Another clip is linked to this one";
	if (isTimingBound || hasLinkedTiming(clip) || (luma && hasLinkedTiming(luma.clip))) return "This clip's timing is linked, so it can't be split";
	if (hasKeyframes(clip) || hasKeyframes(luma?.clip)) return "Clips with keyframes can't be split yet";

	const t = cut - resolved.start;
	// Negated so a NaN cut fails it too
	if (!(t >= frame - EPSILON && resolved.start + resolved.length - cut >= frame - EPSILON)) return "Move the playhead inside the clip";
	if (type === "text" && t < textAnimationEnd(resolved)) return "Split after the text animation finishes";
	return null;
}

function halves(clip: Clip, resolved: ResolvedClip, cut: Seconds, startTrim: StartTrim): { first: Partial<Clip>; second: Clip } {
	const type = typeOf(resolved);
	const t = sec(cut - resolved.start);
	const first: Fields = { length: t };
	const second: Fields = without(without(structuredClone(clip) as Fields, "id"), "alias");
	const keepsLength = clip.length === "end" || (clip.length === "auto" && AUTO_LENGTH_FROM_TRIM.has(type));
	// An "auto" start follows the first half's end, so the halves stay joined when earlier clips move
	second["start"] = clip.start === "auto" ? "auto" : cut;
	second["length"] = keepsLength ? clip.length : resolved.start + resolved.length - cut;

	let firstAsset = clip.asset as Fields;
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
 * Plans cutting a clip in two at `cut`, timeline seconds, along with its attached luma.
 * The first half keeps the clip's identity; the second is a new clip starting at the cut.
 */
export function planSplit(input: SplitInput): SplitPlan | SplitRefusal {
	const refused = refusal(input);
	if (refused) return { refused };

	const { first, second } = halves(input.clip, input.resolved, input.cut, input.startTrim);
	if (!input.luma) return { first, second };

	const { cut, resolved } = input;
	const luma = halves(input.luma.clip, input.luma.resolved, cut, input.luma.startTrim);
	// A luma pairs with its content by exact timing, so each half copies its content half's numbers
	return {
		first,
		second,
		lumaFirst: { ...luma.first, start: resolved.start, length: sec(cut - resolved.start) },
		lumaSecond: { ...luma.second, start: cut, length: sec(resolved.start + resolved.length - cut) }
	};
}
