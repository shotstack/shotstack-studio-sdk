import { flag, ID, list, number, takes, text } from "@core/action-input";
import type { AudioAsset, Clip, ResolvedClip } from "@schemas";

import type { ClipActions, Part } from "./clip-changes";
import { faded, type Fades, fades, refaded, type Volume } from "./fades";

const HEARD = new Set(["audio", "video", "text-to-speech"]);
const SILENT = "This clip has no sound";
const NONE: Fades = { level: 1, in: 0, out: 0 };

/** A video names its fade otherwise. */
type Sound = Partial<Omit<AudioAsset, "type">> & { volumeEffect?: AudioAsset["effect"] };
const soundOf = ({ asset }: Pick<ResolvedClip, "asset">) => asset as Sound;

/** @internal */
export const isHeard = ({ asset }: Pick<Clip, "asset">): boolean => HEARD.has(asset.type);
/** @internal */
export const isMuted = (clip: ResolvedClip): boolean => soundOf(clip).volume === 0;

/** The seconds that a fade of the format's own takes */
const ownFade = (length: number): number => Math.min(2, length / 2);
const fits = (seconds: number, length: number) => !seconds || Math.abs(seconds - ownFade(length)) < 0.01;

/** @internal How loud a clip plays and how long it takes to fade, or undefined where its volume moves in another way */
export function fadesOf(clip: ResolvedClip): Fades | undefined {
	const { volume = 1, effect, volumeEffect = effect } = soundOf(clip);
	if (typeof volume !== "number") return fades(volume);
	const seconds = ownFade(clip.length);
	return { level: volume, in: /^fadeIn/.test(volumeEffect ?? "") ? seconds : 0, out: /fadeOut$/i.test(volumeEffect ?? "") ? seconds : 0 };
}

/** A dip under other clips has to stay below the volume. A video refuses the key, even an empty one. */
const dip = (clip: ResolvedClip, level: number) => ((soundOf(clip).duck?.volume ?? -1) >= level ? { duck: { volume: undefined } } : {});

/** The clip with this volume and these fades. The format's own fade works with a duck and keeps to any length; one that takes other seconds is written as keyframes. */
function sounding(clip: ResolvedClip, is: Fades): Part<Clip> {
	const { volume = 1, effect, volumeEffect } = soundOf(clip);
	const own = fits(is.in, clip.length) && fits(is.out, clip.length);
	const named = own && [is.in && "fadeIn", is.out && (is.in ? "FadeOut" : "fadeOut")].filter(Boolean).join("");
	const next = own ? is.level : faded(is, clip.length);
	return {
		asset: {
			...(next !== volume && { volume: next }),
			...dip(clip, is.level),
			...(effect && { effect: undefined }),
			...(volumeEffect && { volumeEffect: undefined }),
			...(named && { [clip.asset.type === "video" ? "volumeEffect" : "effect"]: named })
		} as Part<Clip["asset"]>
	};
}

/** @internal How a clip sounded when it last did, and how long it was then */
export interface Heard {
	src?: string;
	/** Undefined for a clip that says none */
	volume?: Volume;
	dip?: number;
	length: number;
}

/** What a muted clip comes back to */
const volumeOf = (clip: ResolvedClip, { volume, length = 0 }: Partial<Heard> = {}): Volume | undefined =>
	(volume !== undefined && refaded(volume, length, clip.length)) || volume;

/** @internal Keeps how the clips of each track sound in `heard`, which one that is muted has its last sound in. */
export function hear(
	tracks: ReadonlyArray<ReadonlyArray<Clip & { id?: string }>>,
	lengths: ReadonlyMap<string, { length: number }>,
	heard: Map<string, Heard>
): void {
	const all = tracks.flat();
	tracks.forEach(clips =>
		clips.forEach((clip, index) => {
			const { src, volume, duck } = clip.asset as Sound;
			const length = lengths.get(clip.id!)?.length;
			if (!isHeard(clip) || length === undefined) return;
			if (volume !== 0) {
				heard.set(clip.id!, structuredClone({ src, volume, dip: duck?.volume, length }));
				return;
			}
			if (heard.has(clip.id!)) return;
			// The second half of a split clip follows the first on its track, and a copy can be anywhere. Both come from a muted clip.
			const first = [...clips.slice(0, index).reverse(), ...all]
				.filter(({ asset }) => (asset as Sound).volume === 0)
				.map(({ id }) => heard.get(id!))
				.find(other => other && other.src === src);
			if (first) heard.set(clip.id!, first);
		})
	);
}

/** @internal */
export const SOUND: Pick<ClipActions, "clip.volume" | "clip.mute" | "clip.fade" | "clip.duck"> = {
	"clip.volume": {
		description: "Sets how loud a clip is, and keeps its fades.",
		input: takes({ clipId: ID, volume: number("0 is silent, and 1 as loud as the file", 0, 1) }, { clipId: "music", volume: 0.5 }),
		refuses: clip => {
			if (!isHeard(clip)) return SILENT;
			return fadesOf(clip) ? undefined : "Remove the volume's keyframes to set one volume";
		},
		change(clip, { volume }, { heard }) {
			// Keyframes take any level, so the schema has to see this one as a plain volume to refuse it
			if (!(volume >= 0 && volume <= 1)) return { asset: { volume } as Part<Clip["asset"]> };
			const was = isMuted(clip) ? { ...clip, asset: { ...clip.asset, volume: volumeOf(clip, heard) } as ResolvedClip["asset"] } : clip;
			return sounding(clip, { ...(fadesOf(was) ?? NONE), level: volume });
		}
	},
	"clip.mute": {
		description: "Silences clips, or gives them back the volume they had.",
		input: takes({ clipIds: list(ID), on: flag() }, { clipIds: ["film", "music"], on: true }),
		refuses: clip => (isHeard(clip) ? undefined : SILENT),
		change(clip, { on }, { heard }) {
			if (on) return { asset: { volume: 0, ...dip(clip, 0) } as Part<Clip["asset"]> };
			if (!isMuted(clip)) return {};
			const dips = soundOf(clip).duck && heard?.dip !== undefined;
			return { asset: { volume: volumeOf(clip, heard), ...(dips && { duck: { volume: heard.dip } }) } as Part<Clip["asset"]> };
		}
	},
	"clip.fade": {
		description: "Fades the sound of a clip in or out, as clip.motion does its picture.",
		input: takes(
			{
				clipId: ID,
				"in?": number("Seconds that it takes at the start, 0 for none. Left out, it stays as it is.", 0),
				"out?": number("The same at the end", 0)
			},
			{ clipId: "music", in: 1, out: 3 }
		),
		refuses(clip, given) {
			if (!isHeard(clip)) return SILENT;
			if (isMuted(clip)) return "Turn the sound on to fade it";
			const wrong = (["in", "out"] as const).find(side => given[side] !== undefined && !(Number.isFinite(given[side]) && given[side] >= 0));
			if (wrong) return `${wrong} can't be ${given[wrong]}: give seconds from 0`;
			return fadesOf(clip) ? undefined : "Remove the volume's keyframes to fade this sound";
		},
		change(clip, given) {
			const was = fadesOf(clip) ?? NONE;
			const [enters, leaves] = [given.in ?? was.in, given.out ?? was.out];
			const beside = (seconds: number, other: number) => Math.min(seconds, Math.max(0, clip.length - other));
			if (given.in === undefined) return sounding(clip, { ...was, out: beside(leaves, enters) });
			if (given.out === undefined) return sounding(clip, { ...was, in: beside(enters, leaves) });
			const by = Math.min(1, clip.length / (enters + leaves));
			return sounding(clip, { ...was, in: enters * by, out: leaves * by });
		}
	},
	"clip.duck": {
		description: "Plays a sound lower while other clips play, such as music under a voice.",
		input: takes(
			{
				clipId: text("The sound that gets lower, an audio clip"),
				"under?": list(ID, "All the clips it gets lower for. Left out, they stay, and an empty list ends it."),
				"volume?": number("Its volume meanwhile, less than its own. One is chosen for you by default.", 0, 1)
			},
			{ clipId: "music", under: ["voice"], volume: 0.2 }
		),
		names: ({ under = [] }) => under,
		refuses(clip, { under, volume }, { aliasOf }) {
			const { volume: level = 1, speed = 1, duck } = soundOf(clip);
			if (under && !under.length) return undefined;
			if (clip.asset.type !== "audio") return "Only a sound can play lower under other clips";
			if (typeof level !== "number") return `${fades(level) ? "Turn off its fades" : "Remove the volume's keyframes"} to duck this sound`;
			if (speed !== 1) return "Ducking needs normal speed";
			if (volume !== undefined && volume >= level) return "Choose a level below the clip's volume";
			if (under ? under.includes(clip.id!) : !duck) return "Choose the clips to duck under";
			return under?.some(id => !aliasOf?.(id)) ? "One of these clips isn't in the edit" : undefined;
		},
		change: (_clip, { under, volume }, { aliasOf }) => ({
			asset: {
				duck:
					under && !under.length
						? undefined
						: { ...(under && { under: under.map(id => `alias://${aliasOf?.(id)}`) }), ...(volume !== undefined && { volume }) }
			} as Part<Clip["asset"]>
		})
	}
};
