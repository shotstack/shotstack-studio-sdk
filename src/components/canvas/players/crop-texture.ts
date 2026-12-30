import type { Crop } from "@schemas";
import * as pixi from "pixi.js";

/** A view of the picture inside the crop, or the picture itself without one */
export function cropTexture<T extends pixi.TextureSource>(whole: pixi.Texture<T>, crop?: Crop): pixi.Texture<T> {
	const { width, height } = whole;
	// A video has no size until its first upload to the GPU
	if (!crop || width <= 0 || height <= 0) return whole;

	const left = Math.floor((crop.left ?? 0) * width);
	const right = Math.floor((crop.right ?? 0) * width);
	const top = Math.floor((crop.top ?? 0) * height);
	const bottom = Math.floor((crop.bottom ?? 0) * height);

	return new pixi.Texture({ source: whole.source, frame: new pixi.Rectangle(left, top, width - left - right, height - top - bottom) });
}

/** Cuts the picture again for the sprite and frees the cut it replaces, never the whole picture */
export function recutTexture<T extends pixi.TextureSource>(
	whole: pixi.Texture<T>,
	previous: pixi.Texture<T>,
	crop: Crop | undefined,
	sprite: pixi.Sprite | null
): pixi.Texture<T> {
	const next = cropTexture(whole, crop);
	// eslint-disable-next-line no-param-reassign -- showing the new cut is the point
	if (sprite) sprite.texture = next;
	if (previous !== whole) previous.destroy();
	return next;
}
