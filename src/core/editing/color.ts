import type { Asset, SvgAsset } from "@schemas";

const PAINT = /(\b(?:fill|stroke)\s*[=:]\s*["']?)(?!none)(#[\da-f]+|[a-z]+(?:\([^)]*\))?)/gi;
/** What a drawing's fills and strokes don't say the colour of */
const MORE = /<(?:image|style|pattern|linearGradient|radialGradient)\b/i;

/** @internal The colour of words, or of a drawing that has only one */
export function colorIn(asset: Asset): string | undefined {
	if (asset.type === "rich-text" || asset.type === "rich-caption") return asset.font?.color;
	if (asset.type !== "svg" || MORE.test(asset.src)) return undefined;
	const colors = new Set([...asset.src.matchAll(PAINT)].map(([, , color]) => color.toLowerCase()));
	return colors.size === 1 ? [...colors][0] : undefined;
}

/** @internal */
export const painted = ({ src }: SvgAsset, color: string): string => src.replace(PAINT, (_, before: string) => before + color);
