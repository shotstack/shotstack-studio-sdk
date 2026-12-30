import type { Crop } from "@schemas";

import type { ClipActions } from "./clip-changes";

const UNSEEN = new Set(["audio", "text-to-speech", "luma"]);
/** @internal Whether a clip draws something of its own */
export const isSeen = ({ asset }: { asset: { type: string } }): boolean => !UNSEEN.has(asset.type);

/** @internal */
export const PICTURE: Pick<ClipActions, "clip.flip" | "clip.crop"> = {
	"clip.flip": {
		refuses: clip => (isSeen(clip) && clip.asset.type !== "rich-caption" ? undefined : "This clip can't be flipped"),
		change: (clip, { axis }) => (axis ? { transform: { flip: { [axis]: clip.transform?.flip?.[axis] === true ? undefined : true } } } : {})
	},
	"clip.crop": {
		refuses: ({ asset: { type } }) => (type === "image" || type === "video" ? undefined : "Only a picture or a video can be cropped"),
		change(_clip, { crop }, { kept }) {
			const given = Object.entries(crop ?? {}).flatMap(([side, share]) => (share === undefined ? [] : [[side, Math.round(share * 10000) / 10000]]));
			const sides = crop === null ? {} : { ...(kept.asset as { crop?: Crop }).crop, ...Object.fromEntries(given) };
			return { asset: { crop: Object.values(sides).some(share => share !== 0) ? sides : undefined } };
		}
	}
};
