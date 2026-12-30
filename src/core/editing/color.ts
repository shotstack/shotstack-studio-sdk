import { type Asset, RichTextAssetSchema, type SvgAsset } from "@schemas";

/** An animation's fill is what it does at its end */
const PAINT = /(\b(?:fill|stroke)\s*[=:]\s*["']?)(?!none|transparent|inherit|freeze|remove)(#[\da-f]+|[a-z]+(?:\([^)]*\))?)/gi;
/** What a drawing's fills and strokes don't say the colour of */
const MORE = /<(?:image|style|pattern|linearGradient|radialGradient)\b|\b(?:fill|stroke)\s*[=:]\s*["']?url\(/i;

/** @internal The colour of words, or of a drawing that has only one */
export function colorIn(asset: Asset): string | undefined {
	if (asset.type === "rich-text" || asset.type === "rich-caption") return asset.font?.color;
	if (asset.type !== "svg" || MORE.test(asset.src)) return undefined;
	// What `currentColor` is drawn in is black
	const colors = new Set([...asset.src.matchAll(PAINT)].map(([, , color]) => color.toLowerCase().replace("currentcolor", "#000000")));
	return colors.size === 1 ? [...colors][0] : undefined;
}

/** @internal Whether words take it. The edit's schema lets any text into a drawing. */
export const isColor = (color: string): boolean => RichTextAssetSchema.safeParse({ type: "rich-text", text: "Hi", font: { color } }).success;

/** @internal */
export const painted = ({ src }: SvgAsset, color: string): string => src.replace(PAINT, (_, before: string) => before + color);
