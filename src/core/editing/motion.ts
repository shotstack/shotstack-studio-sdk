import { choice, ID, number, object, orNull, takes } from "@core/action-input";
import { type Clip, type ResolvedClip, type RichTextAsset, RichTextAnimationSchema } from "@schemas";

import type { ClipActions, Part } from "./clip-changes";
import type { ClipDescription } from "./describe";
import { isSeen } from "./picture";

export type WordMotion = NonNullable<RichTextAsset["animation"]>;

const WAYS = ["left", "right", "up", "down"] as const;
type Way = (typeof WAYS)[number];
type Side = "in" | "out";
/** How much longer each takes than normal */
const SPEEDS = { slow: 2, fast: 0.5 };
type Speed = keyof typeof SPEEDS;
const SLOW = ["zoomIn", "zoomOut", "slide"] as const;

/** How a clip comes in or goes out */
export interface Motion {
	style: "fade" | "carousel" | "wipe" | "zoom" | "slide" | "reveal" | "shuffle";
	/** Where it moves to. A style that has ways goes its first without one. */
	way?: Way;
	/** Normal speed without one. A zoom has no other. */
	speed?: Speed;
}

/** A zoom or a pan as long as the clip */
export interface SlowMotion {
	style: (typeof SLOW)[number];
	/** Of a slide, which goes left without one */
	way?: Way;
	speed?: Speed;
}

/** What `clip.motion` takes */
export interface StudioMotion {
	/** `seconds` is at normal speed: a slow one takes twice as long, and a fast one half. */
	readonly transitions: Readonly<Record<Motion["style"], { ways: readonly Way[]; seconds: number }>>;
	/** By preset. `byWord` is whether it can go word by word, and `timed` whether it has a duration. */
	readonly words: Readonly<Record<WordMotion["preset"], { ways: readonly Way[]; byWord: boolean; timed: boolean }>>;
}

/** @internal */
export const MOTIONS: StudioMotion = {
	transitions: {
		fade: { ways: [], seconds: 1 },
		carousel: { ways: WAYS, seconds: 0.5 },
		wipe: { ways: ["left", "right"], seconds: 1 },
		zoom: { ways: [], seconds: 0.4 },
		slide: { ways: WAYS, seconds: 0.5 },
		reveal: { ways: [], seconds: 1 },
		shuffle: { ways: WAYS, seconds: 1 }
	},
	words: {
		typewriter: { ways: [], byWord: true, timed: true },
		ascend: { ways: ["up", "down"], byWord: false, timed: true },
		shift: { ways: WAYS, byWord: true, timed: true },
		fadeIn: { ways: [], byWord: true, timed: true },
		slideIn: { ways: WAYS, byWord: true, timed: true },
		movingLetters: { ways: WAYS, byWord: false, timed: false }
	}
};

/** A shuffle is named by the side it comes from or goes to, then the corner it turns about. */
const SHUFFLES: Record<Way, Record<Side, string>> = {
	left: { in: "RightBottom", out: "LeftBottom" },
	right: { in: "LeftBottom", out: "RightBottom" },
	up: { in: "BottomRight", out: "TopRight" },
	down: { in: "TopRight", out: "BottomRight" }
};

const capital = (word = ""): string => word.charAt(0).toUpperCase() + word.slice(1);
const given = (way?: string, speed?: string) => ({
	...(way && { way: way.toLowerCase() as Way }),
	...(speed && { speed: speed.toLowerCase() as Speed })
});

/** @internal A shuffle about a corner that we don't write reads as the one that goes the same way. */
export function readMotion(name: string | undefined, side: Side): Motion | undefined {
	const [, style, rest = "", speed] = /^([a-z]+)(.*?)(Slow|Fast)?$/.exec(name ?? "") ?? [];
	if (!style || !(style in MOTIONS.transitions)) return undefined;
	const way = WAYS.find(each => (style === "shuffle" ? rest.startsWith(SHUFFLES[each][side].slice(0, 3)) : rest === capital(each)));
	return { style: style as Motion["style"], ...given(way, speed) };
}

/** @internal In seconds */
export const lengthOf = ({ style, speed }: Motion): number => MOTIONS.transitions[style].seconds * (speed ? SPEEDS[speed] : 1);

function nameOf({ style, way = MOTIONS.transitions[style]?.ways[0], speed }: Motion, side: Side): string {
	const to = way && style === "shuffle" ? SHUFFLES[way][side] : capital(way);
	return `${style}${to}${style === "zoom" ? "" : capital(speed)}`;
}

/** The name of `motion`, or the one that the clip has where that reads as the same motion */
function writeMotion(motion: Motion, side: Side, { transition }: Clip): string {
	const name = nameOf(motion, side);
	const was = transition?.[side];
	const now = readMotion(was, side);
	return was && now && nameOf(now, side) === name ? was : name;
}

/** One side of a transition. A length of its own overrides the speed, so it stays only while the style or the way changes. */
function writeSide(motion: Motion | null, side: Side, kept: Clip) {
	const length = `${side}Length` as const;
	const was = kept.transition?.[side];
	const name = motion ? writeMotion(motion, side, kept) : undefined;
	const now = readMotion(was, side);
	const isPaced = motion && motion.style !== "zoom" && now?.style !== "zoom";
	const goes = !name || name === was || (isPaced && motion.speed !== now?.speed);
	return { [side]: name, ...(goes && kept.transition?.[length] !== undefined && { [length]: undefined }) };
}

const readSlow = (effect = ""): SlowMotion | undefined => {
	const [, style, way, speed] = /^(zoomIn|zoomOut|slide)(.*?)(Slow|Fast)?$/.exec(effect) ?? [];
	return style ? { style: style as SlowMotion["style"], ...given(way, speed) } : undefined;
};

const writeSlow = ({ style, way = "left", speed }: SlowMotion): string => `${style}${style === "slide" ? capital(way) : ""}${capital(speed)}`;

const wordsOf = ({ asset }: Pick<ResolvedClip, "asset"> | Clip): WordMotion | undefined => (asset.type === "rich-text" ? asset.animation : undefined);

/** The whole animation of words that move as `now` does, with `next` over it */
function writeWords(now: WordMotion | undefined, next: Partial<WordMotion>) {
	const { preset, duration, style, direction } = { ...now, ...next } as WordMotion;
	const { ways, byWord, timed } = MOTIONS.words[preset];
	return {
		preset,
		duration: timed ? duration : undefined,
		style: byWord ? style : undefined,
		direction: direction && ways.includes(direction) ? direction : undefined
	};
}

/** @internal How a clip moves, or null for one that can't be seen */
export function motionOf(clip: ResolvedClip): ClipDescription["motion"] {
	if (!isSeen(clip)) return null;
	const [enters, leaves] = [readMotion(clip.transition?.in, "in"), readMotion(clip.transition?.out, "out")];
	const [slow, words] = [readSlow(clip.effect), wordsOf(clip)];
	return { ...(enters && { in: enters }), ...(leaves && { out: leaves }), ...(slow && { slow }), ...(words && { words: { ...words } }) };
}

/** @internal */
export const MOTION: Pick<ClipActions, "clip.motion"> = {
	"clip.motion": {
		description: "Sets how a clip comes in, goes out and moves as it plays: a part left out stays as it is, and null takes it off.",
		input: takes(
			{
				clipId: ID,
				"in?": orNull(
					object({
						style: choice(Object.keys(MOTIONS.transitions)),
						"way?": choice(
							WAYS,
							"The way it moves, so left comes in from the right; left by default. A wipe goes only left or right, and a fade, zoom or reveal no way."
						),
						"speed?": choice(Object.keys(SPEEDS), "Normal when left out, and always for a zoom")
					})
				),
				"out?": orNull({ type: "object", description: "With the style, way and speed of in, and left goes out to the left" }),
				"slow?": orNull(
					object(
						{ style: choice(SLOW), "way?": choice(WAYS, "For a slide; left by default"), "speed?": choice(Object.keys(SPEEDS)) },
						"A slow zoom or pan for as long as the clip plays"
					)
				),
				"words?": orNull(
					object(
						{
							"preset?": choice(Object.keys(MOTIONS.words)),
							"duration?": number("Seconds; movingLetters has none"),
							"style?": choice(RichTextAnimationSchema.shape.style.unwrap().options, "ascend and movingLetters go only by the character"),
							"direction?": choice(WAYS, "ascend goes only up or down, and typewriter and fadeIn have none")
						},
						"How the text of a rich-text clip comes in, letter by letter or word by word. It needs a preset at first, and what is left out later stays."
					)
				)
			},
			{ clipId: "photo", in: { style: "slide", way: "left" }, out: { style: "fade" } }
		),
		refuses(clip, { in: enters, out: leaves, words }, { kept }) {
			if (!isSeen(clip)) return "Only what shows can move";
			if (words && clip.asset.type !== "rich-text") return "Only words can move by the letter";
			if (words && !((words.preset ?? wordsOf(kept)?.preset ?? "") in MOTIONS.words)) return "Choose how the words move first";
			const lost = [enters, leaves].find(motion => motion?.way && !MOTIONS.transitions[motion.style]?.ways.includes(motion.way));
			return lost ? `This motion doesn't go ${lost.way}` : undefined;
		},
		change({ asset }, { in: enters, out: leaves, slow, words }, { kept }) {
			const transition = {
				...(enters !== undefined && writeSide(enters, "in", kept)),
				...(leaves !== undefined && writeSide(leaves, "out", kept))
			};
			return {
				...(Object.keys(transition).length && { transition }),
				...(slow !== undefined && { effect: slow ? writeSlow(slow) : undefined }),
				// Captions and plain text have an `animation` of their own
				...(words !== undefined && asset.type === "rich-text" && { asset: { animation: words ? writeWords(wordsOf(kept), words) : undefined } })
			} as Part<Clip>;
		}
	}
};
