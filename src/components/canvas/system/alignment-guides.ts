import * as pixi from "pixi.js";

const GUIDE_COLOR = 0xff00ff; // Bright magenta
const GUIDE_WIDTH = 2;
const DASH_LENGTH = 6;
const GAP_LENGTH = 4;

export class AlignmentGuides {
	private graphics: pixi.Graphics;
	private canvasWidth: number;
	private canvasHeight: number;

	constructor(container: pixi.Container, canvasWidth: number, canvasHeight: number) {
		this.canvasWidth = canvasWidth;
		this.canvasHeight = canvasHeight;

		this.graphics = new pixi.Graphics();
		this.graphics.zIndex = -1; // Under the handles and anything else over the frame
		container.addChild(this.graphics);
	}

	clear(): void {
		this.graphics.clear();
	}

	/**
	 * Draw a solid guide line for canvas alignment (extends full canvas width/height)
	 */
	drawCanvasGuide(axis: "x" | "y", position: number): void {
		this.addLine(axis, position, 0, axis === "x" ? this.canvasHeight : this.canvasWidth);
		this.graphics.fill({ color: GUIDE_COLOR });
	}

	/**
	 * Draw a dotted guide line for clip-to-clip alignment (bounded to clip area)
	 */
	drawClipGuide(axis: "x" | "y", position: number, start: number, end: number): void {
		const step = DASH_LENGTH + GAP_LENGTH;
		const along = axis === "x" ? this.canvasHeight : this.canvasWidth;
		// Dashes are counted from `start`, and only those in the frame are drawn, so bounds far off it cost nothing
		const direction = end < start ? -1 : 1;
		const toFrame = direction === 1 ? -start : start - along;
		const first = Math.max(0, Math.floor(toFrame / step));
		const count = Math.min(Math.floor(Math.abs(end - start) / step), Math.ceil((toFrame + along) / step)) - first;
		for (let i = 0; i < count; i += 1) {
			const from = start + direction * (first + i) * step;
			const to = from + direction * DASH_LENGTH;
			this.addLine(axis, position, Math.min(from, to), Math.max(from, to));
		}
		this.graphics.fill({ color: GUIDE_COLOR });
	}

	/** Cut to the frame, as the guides sit above its mask */
	private addLine(axis: "x" | "y", position: number, start: number, end: number): void {
		const isVertical = axis === "x";
		const [across, along] = isVertical ? [this.canvasWidth, this.canvasHeight] : [this.canvasHeight, this.canvasWidth];
		const clamp = (value: number, max: number): number => Math.min(Math.max(value, 0), max);
		const [side, from] = [clamp(position - GUIDE_WIDTH / 2, across), clamp(start, along)];
		const [thickness, length] = [clamp(position + GUIDE_WIDTH / 2, across) - side, clamp(end, along) - from];
		if (thickness <= 0 || length <= 0) return;
		if (isVertical) this.graphics.rect(side, from, thickness, length);
		else this.graphics.rect(from, side, length, thickness);
	}

	updateSize(width: number, height: number): void {
		this.canvasWidth = width;
		this.canvasHeight = height;
	}

	dispose(): void {
		this.graphics.destroy();
	}
}
