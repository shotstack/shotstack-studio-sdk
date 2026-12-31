import { choice, ID, number, object, orNull, takes, text } from "@core/action-input";
import { NOTHING_CHANGED } from "@core/actions";
import type { Edit } from "@core/edit-session";
import type { ClipFrame } from "@core/plugins";
import type { Size, Vector } from "@layouts/geometry";
import { toEdit } from "@layouts/position-builder";
import type { Clip, Crop, ResolvedClip, VideoAsset } from "@schemas";
import * as pixi from "pixi.js";

import type { ClipActions } from "./clip-changes";
import { roomOf } from "./timing";

const UNSEEN = new Set(["audio", "text-to-speech", "luma"]);
/** @internal Whether a clip draws something of its own */
export const isSeen = ({ asset }: { asset: { type: string } }): boolean => !UNSEEN.has(asset.type);

/** @internal Whether captions are written from what is said in the clip of this name */
export const isCaptioned = (edit: Edit, alias = ""): boolean =>
	(edit.getDocument()?.getTracks() ?? []).some(({ clips }) => clips.some(({ asset }) => (asset as { src?: string }).src === `alias://${alias}`));

/** @internal */
export const EDGES = ["left", "center", "right", "top", "middle", "bottom"] as const;
export type Edge = (typeof EDGES)[number];
/** @internal Whether an edge, or the way a clip pans, is to a side and not up or down */
export const isAcross = (way: string): boolean => ["left", "center", "right"].includes(way);

const FILES = ["image", "video", "audio"];
const SHARE = number(undefined, 0, 1);

/** @internal How far a clip is from an edge of the frame, or its middle, by the box around the clip as it's turned. Or why it can't go there. */
export function toEdge(frame: ClipFrame, { width, height }: Size, to: Edge): Vector | string {
	if (!frame.width || !frame.height) return "This clip is still loading";
	const box = new pixi.Bounds(0, 0, frame.width, frame.height);
	box.applyMatrix(toEdit(frame));
	const { x = 0, y = 0 }: Partial<Vector> = {
		left: { x: -box.minX },
		center: { x: (width - box.minX - box.maxX) / 2 },
		right: { x: width - box.maxX },
		top: { y: -box.minY },
		middle: { y: (height - box.minY - box.maxY) / 2 },
		bottom: { y: height - box.maxY }
	}[to];
	return Math.hypot(x, y) < 0.01 ? NOTHING_CHANGED : { x, y };
}

/** @internal */
export const PICTURE: Pick<ClipActions, "clip.flip" | "clip.crop" | "clip.replace"> = {
	"clip.flip": {
		description: "Flips a clip over, or back if it's flipped that way already.",
		input: takes(
			{ clipId: ID, axis: choice(["horizontal", "vertical"], "horizontal swaps left and right") },
			{ clipId: "photo", axis: "horizontal" }
		),
		refuses: clip => (isSeen(clip) && clip.asset.type !== "rich-caption" ? undefined : "This clip can't be flipped"),
		change: (clip, { axis }) => (axis ? { transform: { flip: { [axis]: clip.transform?.flip?.[axis] === true ? undefined : true } } } : {})
	},
	"clip.crop": {
		description: "Cuts the sides off an image or a video.",
		input: takes(
			{
				clipId: ID,
				crop: orNull(
					object(
						{ "left?": SHARE, "right?": SHARE, "top?": SHARE, "bottom?": SHARE },
						"The share of the picture cut off each side, such as 0.25 for a quarter. A side left out stays as it is, and null takes the crop off."
					)
				)
			},
			{ clipId: "photo", crop: { left: 0.25 } }
		),
		refuses: ({ asset: { type } }) => (type === "image" || type === "video" ? undefined : "Only a picture or a video can be cropped"),
		change(_clip, { crop }, { kept }) {
			const given = Object.entries(crop ?? {}).flatMap(([side, share]) => (share === undefined ? [] : [[side, Math.round(share * 10000) / 10000]]));
			const sides = crop === null ? {} : { ...(kept.asset as { crop?: Crop }).crop, ...Object.fromEntries(given) };
			return { asset: { crop: Object.values(sides).some(share => share !== 0) ? sides : undefined } };
		}
	},
	"clip.replace": {
		description:
			"Puts another file in a clip's place, played from its beginning, and keeps the clip's start, position and look, and its length unless the file is shorter.",
		input: takes(
			{ clipId: ID, type: choice(FILES, "Of the new file, at the URL src. A sound can only take the place of a sound."), src: text() },
			{ clipId: "photo", type: "video", src: "https://example.com/beach.mp4" }
		),
		whole: true,
		reads: (_clip, { type, src }) => (type === "image" ? undefined : src),
		refuses({ asset }, { type }, { captioned }) {
			const isSound = asset.type === "audio";
			if (!isSound && (!isSeen({ asset }) || /^(rich-|adjustment)/.test(asset.type))) return "Only a picture, a video or a sound can be replaced";
			if (type && !FILES.includes(type)) return 'Give type as "image", "video" or "audio"';
			if (type && isSound !== (type === "audio")) return isSound ? "A sound can only give way to a sound" : "A picture can't give way to a sound";
			return type === "image" && captioned ? "This clip has captions, so it needs a video" : undefined;
		},
		change(clip, { type, src }, { kept, lasts }) {
			if (!type || !src) return {};
			const isSame = clip.asset.type === type;
			// A render generates a prompt again, in place of the file beside it
			const { trim, prompt, model, options, ...own } = kept.asset as VideoAsset;
			const most = roomOf({ ...clip, asset: { ...(isSame && clip.asset), trim: 0 } as ResolvedClip["asset"] }, lasts) ?? Infinity;
			return {
				asset: { ...(isSame ? own : own.crop && { crop: own.crop }), type, src } as Clip["asset"],
				// "auto" would take the new file's length
				...((kept.length === "auto" || most < clip.length) && { length: Math.min(clip.length, most) })
			};
		}
	}
};
