import type { Edit } from "@core/edit-session";
import { toLoadUrl } from "@core/shared/utils";
import { type Size } from "@layouts/geometry";
import { type ResolvedClip, type ImageAsset } from "@schemas";
import * as pixi from "pixi.js";

import { cropTexture, recutTexture } from "./crop-texture";
import { createPlaceholderGraphic } from "./placeholder-graphic";
import { Player, PlayerType } from "./player";

export class ImagePlayer extends Player {
	private texture: pixi.Texture<pixi.ImageSource> | null;
	private wholeTexture: pixi.Texture<pixi.ImageSource> | null;
	private sprite: pixi.Sprite | null;
	private placeholder: pixi.Graphics | null;
	private loads = 0;
	private shownUrl: string | null = null;

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		super(edit, clipConfiguration, PlayerType.Image);

		this.texture = null;
		this.wholeTexture = null;
		this.sprite = null;
		this.placeholder = null;
	}

	public override async load(): Promise<void> {
		await super.load();
		try {
			await this.loadTexture();
			this.configureKeyframes();
		} catch (error) {
			this.recordLoadError(error);
			this.createFallbackGraphic();
		}
	}

	private createFallbackGraphic(): void {
		const displaySize = this.getDisplaySize();
		this.clearPlaceholder();

		this.placeholder = createPlaceholderGraphic(displaySize.width, displaySize.height);
		this.contentContainer.addChild(this.placeholder);
		this.configureKeyframes();
	}

	public override update(deltaTime: number, elapsed: number): void {
		super.update(deltaTime, elapsed);
	}

	public override dispose(): void {
		this.disposeTexture();
		this.clearPlaceholder();
		super.dispose();
	}

	public override getSize(): Size {
		if (this.clipConfiguration.width && this.clipConfiguration.height) {
			return {
				width: this.clipConfiguration.width,
				height: this.clipConfiguration.height
			};
		}

		if (this.sprite) {
			return { width: this.sprite.width, height: this.sprite.height };
		}

		return this.placeholder ? this.getDisplaySize() : { width: 0, height: 0 };
	}

	public override getContentSize(): Size {
		if (this.sprite) {
			return { width: this.sprite.width, height: this.sprite.height };
		}

		return this.placeholder ? this.getDisplaySize() : { width: 0, height: 0 };
	}

	/** Reload the image asset when asset.src changes (e.g., merge field update) */
	public override async reloadAsset(): Promise<void> {
		this.disposeTexture();
		if (this.shownUrl) this.edit.releaseAsset(this.shownUrl);
		this.shownUrl = null;
		this.clearPlaceholder();
		this.loadError = null;

		try {
			await this.loadTexture();
		} catch (error) {
			this.recordLoadError(error);
			this.createFallbackGraphic();
		}
	}

	public override recrop(): void {
		if (!this.texture || !this.wholeTexture) return;

		this.texture = recutTexture(this.wholeTexture, this.texture, (this.clipConfiguration.asset as ImageAsset).crop, this.sprite);
		this.applyFixedDimensions();
	}

	private async loadTexture(): Promise<void> {
		this.loads += 1;
		const load = this.loads;
		const imageAsset = this.clipConfiguration.asset as ImageAsset;
		const { src } = imageAsset;
		if (!src) {
			// Prompt-bearing assets route to pending placeholder players — reaching here without a src is invalid data
			throw new Error("Image asset has no src to load.");
		}

		const loadUrl = toLoadUrl(src);
		const loadOptions: pixi.UnresolvedAsset = { src: loadUrl, crossorigin: "anonymous", data: {} };
		const texture = await this.edit.assetLoader.load<pixi.Texture<pixi.ImageSource>>(loadUrl, loadOptions);
		// The file changed as this one loaded, and the load that followed shows it
		if (load !== this.loads) {
			if (texture) this.edit.releaseAsset(loadUrl);
			return;
		}

		if (!(texture?.source instanceof pixi.ImageSource)) {
			if (texture) {
				texture.destroy(true);
				await this.edit.assetLoader.rejectAsset(loadUrl);
			}
			throw new Error(`Invalid image source '${src}'.`);
		}

		this.clearPlaceholder();
		this.shownUrl = loadUrl;
		this.wholeTexture = texture;
		this.texture = cropTexture(texture, (this.clipConfiguration.asset as ImageAsset).crop);
		this.sprite = new pixi.Sprite(this.texture);
		this.contentContainer.addChild(this.sprite);

		if (this.clipConfiguration.width && this.clipConfiguration.height) {
			this.applyFixedDimensions();
		}
	}

	private disposeTexture(): void {
		if (this.sprite) {
			this.contentContainer.removeChild(this.sprite);
			this.sprite.destroy();
			this.sprite = null;
		}
		// DON'T destroy the texture - it's managed by Assets
		// The unloadClipAssets() method handles proper cleanup via Assets.unload()
		this.texture = null;
		this.wholeTexture = null;
	}

	private clearPlaceholder(): void {
		if (this.placeholder) {
			this.contentContainer.removeChild(this.placeholder);
			this.placeholder.destroy();
			this.placeholder = null;
		}
	}

	public override supportsEdgeResize(): boolean {
		return true;
	}
}
