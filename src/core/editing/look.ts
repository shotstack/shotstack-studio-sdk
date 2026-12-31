import { anyOf, choice, flag, ID, list, number, object, orNull, takes, text } from "@core/action-input";
import { type Clip, FilterSchema, type ResolvedClip, type RichCaptionAsset, type RichTextAsset } from "@schemas";

import type { ClipActions, Facts, Part } from "./clip-changes";
import { colorIn, isColor, painted } from "./color";
import { isSeen } from "./picture";

export type Filter = NonNullable<Clip["filters"]>[number];

/** How words look. `active` and `animation` are for captions. */
export type TextStyle = Pick<RichTextAsset, "font" | "style" | "stroke" | "shadow" | "background" | "padding"> &
	Pick<RichCaptionAsset, "active" | "animation">;

/** One value of a filter */
export interface Adjustment {
	type: "grade" | "brightness" | "contrast" | "saturation" | "hue" | "sharpen" | "blur" | "pixelate";
	/** Which, for a filter with several, such as the `tint` of a grade. `value` by default. */
	key?: string;
}

/** The value that changes nothing */
const RESTS: Record<Adjustment["type"], number> = { grade: 0, brightness: 0, contrast: 1, saturation: 1, hue: 0, sharpen: 0, blur: 0, pixelate: 0 };

/** `filters` with this value in the first of its type, which leaves once it does nothing, unless it `stays` */
function adjusted(filters: readonly Filter[], { type, key = "value", value, stays }: Adjustment & { value: number; stays?: boolean }): Filter[] {
	const index = filters.findIndex(filter => filter.type === type);
	const rests = value === RESTS[type] && !stays;
	const values = Object.entries({ ...filters[index], type, [key]: rests ? undefined : value }).filter(([, part]) => part !== undefined);
	// What else a filter with one `value` has, such as the radius of a sharpen, does nothing without it
	if (rests && (key === "value" || values.length === 1)) return filters.filter((_filter, at) => at !== index);
	const next = Object.fromEntries(values) as unknown as Filter;
	return index < 0 ? [...filters, next] : filters.map((filter, at) => (at === index ? next : filter));
}

const listed = (filters: readonly Filter[]) => (filters.length ? [...filters] : undefined);
/** A clip's named look, and its own filters after that */
const parts = ({ filters = [] }: Clip, { named }: Facts) => {
	const first = filters.length ? (named?.(filters) ?? 0) : 0;
	return [filters.slice(0, first), filters.slice(first)];
};

type Dressed = Pick<ResolvedClip, "asset"> | Clip;
const isWritten = ({ asset: { type } }: Dressed) => type === "rich-text" || type === "rich-caption";
/** Clips of one family can wear each other's look. */
const family = ({ asset: { type } }: Dressed) => (type === "image" || type === "video" || type === "svg" ? "picture" : type);
const sourceOf = (from: string | Clip, { other }: Facts) => (typeof from === "string" ? other?.(from) : from);

const filled = <Fields extends object>(fields: Fields) => (Object.values(fields).some(value => value !== undefined) ? fields : undefined);
/** `to` with these parts of `from`, and without those that `from` lacks */
const dressed = (from: object, to: object, keys: readonly string[]) => ({
	...to,
	...Object.fromEntries(keys.filter(key => key in from || key in to).map(key => [key, from[key as keyof typeof from]]))
});
const TEXT = ["font", "style", "stroke", "shadow", "background", "border", "padding", "align", "active"];

/** @internal */
export const LOOK: Pick<ClipActions, "clip.filter" | "clip.adjust" | "clip.color" | "clip.style" | "clip.copyLook"> = {
	"clip.filter": {
		description: "Puts a look made of filters on a clip, before the filters it has and in place of its older filter property.",
		input: takes(
			{
				clipId: ID,
				filters: orNull(
					list(
						object(
							{ type: choice(FilterSchema.options.flatMap(({ shape }) => shape.type.options)) },
							"With its values beside the type, as for clip.adjust. rgbSplit has x and y, from -1 to 1, and negative has none."
						),
						"In a layout that tells a look from other filters, a new one takes the place of the last, and null removes it. To set all the filters of a clip, run clip.set with the path filters."
					)
				)
			},
			{ clipId: "photo", filters: [{ type: "saturation", value: 0 }] }
		),
		refuses: clip => (isSeen(clip) ? undefined : "Only what shows can have a filter"),
		change: (_clip, { filters }, facts) => ({ filters: listed([...(filters ?? []), ...parts(facts.kept, facts)[1]]), filter: undefined })
	},
	"clip.adjust": {
		description: "Changes one value of how a clip looks, such as its contrast, or puts some back.",
		input: anyOf([
			takes(
				{
					clipId: ID,
					type: choice(Object.keys(RESTS)),
					"key?": text(
						"Which of its values. A grade needs one: exposure, temperature, tint, highlights, shadows or vibrance. A blur has value, x and y, and a sharpen value and radius, with value by default."
					),
					value: number(
						"brightness and grade -1 to 1 (exposure -4 to 4), contrast and saturation 0 to 4 with 1 for no change, hue in degrees, sharpen 0 to 40 (radius 0 to 10), blur 0 to 100 pixels, pixelate 0 to 1"
					),
					"stays?": flag("Keeps the filter at a value that does nothing, to add keyframes to")
				},
				{ clipId: "photo", type: "contrast", value: 1.2 }
			),
			takes(
				{ clipId: ID, reset: list(object({ type: choice(Object.keys(RESTS)), "key?": text() }), "Those to put back to no change") },
				{ clipId: "photo", reset: [{ type: "contrast" }, { type: "grade", key: "tint" }] }
			)
		]),
		refuses: clip => (isSeen(clip) ? undefined : "Only what shows can be adjusted"),
		change(_clip, payload, facts) {
			const [look, own] = parts(facts.kept, facts);
			const values = "reset" in payload ? payload.reset.map(one => ({ ...one, value: RESTS[one.type] })) : [payload];
			return { filters: listed([...look, ...values.filter(({ value }) => value !== undefined).reduce(adjusted, own)]) };
		}
	},
	"clip.color": {
		description: "Colours the text of a clip, or a drawing that has only one colour.",
		input: takes({ clipId: ID, color: text("As #rrggbb") }, { clipId: "title", color: "#ff8800" }),
		refuses(clip, { color }) {
			if (!isWritten(clip) && !colorIn(clip.asset)) return "This clip has no single colour";
			return isColor(color) ? undefined : "Give a colour such as #ff8800";
		},
		change({ asset }, { color }, { kept }) {
			if (!color) return {};
			if (asset.type === "svg") return { asset: { src: painted(asset, color) } };
			const { font, stroke } = asset as RichTextAsset;
			const { style } = kept.asset as RichTextAsset;
			return {
				asset: {
					font: { color },
					// A plain colour shows only without a gradient, and words that are only an outline show it there
					...(style?.gradient && { style: filled({ ...style, gradient: undefined }) }),
					...(font?.opacity === 0 && stroke && { stroke: { color } })
				}
			};
		}
	},
	"clip.style": {
		description: "Gives text or captions another look, in place of the outline, shadow and background they had.",
		input: takes(
			{
				clipId: ID,
				style: {
					type: "object",
					description:
						"Any of font, style, stroke, shadow, background and padding, as in a rich-text asset of Shotstack's edit format, and active and animation for captions. What font leaves out stays, such as its family and size. Captions lose their style, active and animation unless they're given again."
				}
			},
			{
				clipId: "title",
				style: { font: { color: "#ffffff", weight: 700 }, shadow: { offsetX: 2, offsetY: 2, blur: 4, color: "#000000", opacity: 0.6 } }
			}
		),
		whole: true,
		refuses: clip => (isWritten(clip) ? undefined : "Only words have a style"),
		change(clip, { style: look = {} }, { kept }) {
			const asset = kept.asset as RichTextAsset;
			const { font, style, ...rest } = look;
			const bare = { ...asset, stroke: undefined, shadow: undefined, ...(asset.background && { background: undefined, padding: undefined }) };
			const isHollow = (clip.asset as RichTextAsset).font?.opacity === 0;
			const worn = { ...asset.font, ...(isHollow && { opacity: 1 }), ...font };
			if (clip.asset.type === "rich-caption")
				return { asset: { ...bare, active: undefined, animation: undefined, ...rest, style, font: filled(worn) } as Part<Clip["asset"]> };
			// A gradient would cover the colour of the words, and fill hollow ones
			const isPlain = font?.color !== undefined || font?.opacity === 0;
			const set = { ...asset.style, ...(isPlain && { gradient: undefined }), ...style };
			return { asset: { ...bare, ...rest, font: filled({ ...worn, stroke: font?.stroke }), style: filled(set) } as Part<Clip["asset"]> };
		}
	},
	"clip.copyLook": {
		description: "Gives clips the look of another one of their kind: text, captions, or images, videos and drawings.",
		input: takes(
			{
				clipIds: list(ID, "The clips that change"),
				from: { type: ["string", "object"], description: "The id of the clip to copy from, or a whole clip of the edit format" },
				"only?": choice(["text", "motion", "adjustments"], "Just this part, where adjustments are what clip.adjust sets")
			},
			{ clipIds: ["film"], from: "photo" }
		),
		whole: true,
		refuses(clip, { from }, facts) {
			const source = sourceOf(from, facts);
			if (!source) return "Choose a clip to copy the look of";
			return isSeen(clip) && family(source) === family(clip) ? undefined : "These clips can't share a look";
		},
		change(clip, { from, only }, facts) {
			const { kept } = facts;
			const source = sourceOf(from, facts)!;
			const { opacity, blendMode, filter, filters, transition, effect } = source;
			const wearing = (keys: readonly string[]) => ({ asset: dressed(source.asset, kept.asset, keys) });
			if (only === "text") return wearing(TEXT);
			if (only === "motion") return { transition, effect, ...(isWritten(clip) && wearing(["animation"])) };
			if (only !== "adjustments")
				return isWritten(clip) ? wearing([...TEXT, "animation"]) : { opacity, blendMode, filter, filters, transition, effect };
			const [look, own] = parts(kept, facts);
			const adjustments = parts(source, facts)[1].filter(({ type }) => type in RESTS);
			return { filters: listed([...look, ...own.filter(({ type }) => !(type in RESTS)), ...adjustments]) };
		}
	}
};
