import { Player, PlayerType } from "@canvas/players/player";
import type { Edit } from "@core/edit-session";
import { type Size } from "@layouts/geometry";
import { SvgAssetSchema, type ResolvedClip, type SvgAsset } from "@schemas";
import { initResvg, renderSvgAssetToPng, type CanvasSvgAsset } from "@shotstack/shotstack-canvas";
import * as pixi from "pixi.js";

import { createPlaceholderGraphic } from "./placeholder-graphic";

export class SvgPlayer extends Player {
	private static resvgInitialized: boolean = false;
	private static resvgInitPromise: Promise<void> | null = null;
	private texture: pixi.Texture | null = null;
	private sprite: pixi.Sprite | null = null;
	private renderedWidth: number = 0;
	private renderedHeight: number = 0;
	private pendingRender: Promise<void> | null = null;
	private lastRedraw = 0;
	private placeholder: pixi.Graphics | null = null;

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		super(edit, clipConfiguration, PlayerType.Svg);
	}

	private static async initializeResvg(): Promise<void> {
		if (SvgPlayer.resvgInitialized) {
			return;
		}

		if (SvgPlayer.resvgInitPromise) {
			await SvgPlayer.resvgInitPromise;
			return;
		}

		SvgPlayer.resvgInitPromise = (async () => {
			await initResvg();
			SvgPlayer.resvgInitialized = true;
		})();

		await SvgPlayer.resvgInitPromise;
	}

	public override async load(): Promise<void> {
		await super.load();

		let svgAsset = this.clipConfiguration.asset as SvgAsset;

		if (svgAsset.src) {
			const resolvedSrc = this.edit.resolveMergeFields(svgAsset.src);
			if (resolvedSrc !== svgAsset.src) {
				svgAsset = { ...svgAsset, src: resolvedSrc };
			}
		}

		try {
			const validationResult = SvgAssetSchema.safeParse(svgAsset);
			if (!validationResult.success) {
				this.recordLoadError(`Invalid svg asset: ${validationResult.error.issues.map(i => i.message).join("; ")}`);
				this.createFallbackGraphic();
				return;
			}

			await SvgPlayer.initializeResvg();
			await this.doRender();
			this.configureKeyframes();
		} catch (error) {
			console.error("Failed to render SVG asset:", error);
			this.recordLoadError(error);
			this.createFallbackGraphic();
		}
	}

	public override async reloadAsset(): Promise<void> {
		this.loadError = null;
		this.lastRedraw += 1;
		const redraw = this.lastRedraw;
		// A clip that has changed again, or gone, has no use for this redraw or its failure
		const dropped = (): boolean => redraw !== this.lastRedraw || this.contentContainer.destroyed;
		// Renders take turns, and whoever started one deals with its failure
		await this.pendingRender?.catch(() => undefined);
		if (dropped()) return;

		this.pendingRender = this.doRender();
		try {
			await this.pendingRender;
		} catch (error) {
			if (dropped()) return;
			console.error("Failed to render SVG asset:", error);
			this.recordLoadError(error);
			this.createFallbackGraphic();
		} finally {
			this.pendingRender = null;
		}
	}

	private createFallbackGraphic(): void {
		const width = this.clipConfiguration.width || this.edit.size.width;
		const height = this.clipConfiguration.height || this.edit.size.height;

		this.clearPicture();
		this.placeholder = createPlaceholderGraphic(width, height);

		this.renderedWidth = width;
		this.renderedHeight = height;
		this.contentContainer.addChild(this.placeholder);
		this.configureKeyframes();
	}

	/** The old picture stays up until its replacement is ready to take its place, so the clip never blinks */
	private clearPicture(): void {
		this.placeholder?.destroy();
		this.placeholder = null;
		this.sprite?.destroy();
		this.sprite = null;
		this.texture?.destroy(true);
		this.texture = null;
	}

	public override update(deltaTime: number, elapsed: number): void {
		super.update(deltaTime, elapsed);
	}

	public override dispose(): void {
		super.dispose();

		this.pendingRender = null;
		this.clearPicture();
	}

	public override getSize(): Size {
		if (this.clipConfiguration.width && this.clipConfiguration.height) {
			return {
				width: this.clipConfiguration.width,
				height: this.clipConfiguration.height
			};
		}

		return {
			width: this.renderedWidth || this.edit.size.width,
			height: this.renderedHeight || this.edit.size.height
		};
	}

	public override getContentSize(): Size {
		return {
			width: this.renderedWidth || this.edit.size.width,
			height: this.renderedHeight || this.edit.size.height
		};
	}

	protected override getFitScale(): number {
		return 1;
	}

	public override supportsEdgeResize(): boolean {
		return true;
	}

	protected override onDimensionsChanged(): Promise<void> {
		return this.reloadAsset();
	}

	private async doRender(): Promise<void> {
		const svgAsset = this.clipConfiguration.asset as SvgAsset;
		const width = this.clipConfiguration.width || this.edit.size.width;
		const height = this.clipConfiguration.height || this.edit.size.height;

		const result = await renderSvgAssetToPng(svgAsset as CanvasSvgAsset, {
			defaultWidth: width,
			defaultHeight: height
		});

		const blob = new Blob([result.png as BlobPart], { type: "image/png" });
		const imageUrl = URL.createObjectURL(blob);

		const image = new Image();
		image.src = imageUrl;

		await new Promise<void>((resolve, reject) => {
			image.onload = () => resolve();
			image.onerror = () => reject(new Error("Failed to load SVG image"));
		});

		URL.revokeObjectURL(imageUrl);
		// The clip can be deleted while its drawing is made
		if (this.contentContainer.destroyed) return;

		this.clearPicture();
		this.renderedWidth = result.width;
		this.renderedHeight = result.height;
		this.texture = pixi.Texture.from(image);
		this.sprite = new pixi.Sprite(this.texture);
		this.contentContainer.addChild(this.sprite);

		if (this.clipConfiguration.width && this.clipConfiguration.height) {
			this.applyFixedDimensions();
		}
	}
}
