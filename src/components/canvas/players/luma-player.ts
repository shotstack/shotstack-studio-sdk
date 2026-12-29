import type { Edit } from "@core/edit-session";
import { type Size } from "@layouts/geometry";
import { type ResolvedClip, type LumaAsset } from "@schemas";
import * as pixi from "pixi.js";

import { Player, PlayerType } from "./player";

type LumaSource = pixi.ImageSource | pixi.VideoSource;

export class LumaPlayer extends Player {
	private texture: pixi.Texture<LumaSource> | null;
	private ownsTexture = false;
	private sprite: pixi.Sprite | null;
	private isPlaying: boolean;

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		super(edit, clipConfiguration, PlayerType.Luma);

		this.texture = null;
		this.sprite = null;
		this.isPlaying = false;
	}

	public override async load(): Promise<void> {
		await super.load();

		const lumaAsset = this.clipConfiguration.asset as LumaAsset;

		const identifier = lumaAsset.src;
		const loadOptions: pixi.UnresolvedAsset = { src: identifier, data: { autoPlay: false, muted: true } };
		const { assetLoader } = this.edit;
		const { contentContainer } = this;
		const ownsTexture = assetLoader.isTimedLumaVideo(identifier);
		if (ownsTexture) {
			if (contentContainer.destroyed) return;
			assetLoader.incrementRef(identifier); // Edit releases this reference when it disposes the clip.
		}
		const texture = ownsTexture
			? await assetLoader.loadVideoUnique(identifier, { ...loadOptions, data: { ...loadOptions.data, autoLoad: false } }, "canplay")
			: await assetLoader.load<pixi.Texture<LumaSource>>(identifier, loadOptions);

		if (ownsTexture && contentContainer.destroyed) {
			texture?.destroy(true);
			return;
		}

		const isValidLumaSource = texture?.source instanceof pixi.ImageSource || texture?.source instanceof pixi.VideoSource;
		if (!isValidLumaSource) {
			if (texture) {
				texture.destroy(true);
				await this.edit.assetLoader.rejectAsset(identifier);
			}
			throw new Error(`Invalid luma source '${lumaAsset.src}'.`);
		}

		// Fix alpha channel rendering for WebM VP9 videos
		// PixiJS 8's auto-detection is buggy, causing invisible rendering
		if (texture.source instanceof pixi.VideoSource) {
			const { source } = texture;
			source.alphaMode = "no-premultiply-alpha";
			if (ownsTexture) {
				// Pixi can overwrite the alpha mode when its probe finishes.
				source
					.load()
					.then(() => {
						if (!source.destroyed) source.alphaMode = "no-premultiply-alpha";
					})
					.catch(() => {});
			}
		}

		this.ownsTexture = ownsTexture;
		this.texture = texture;
		this.sprite = new pixi.Sprite(this.texture);

		this.contentContainer.addChild(this.sprite);
		this.configureKeyframes();
	}

	public override update(deltaTime: number, elapsed: number): void {
		super.update(deltaTime, elapsed);

		if (!this.texture) {
			return;
		}

		if (this.texture.source instanceof pixi.VideoSource === false) {
			return;
		}

		// The matte's trim is its in-point, as for the render
		const sourceTime = this.getSourceTime();
		const shouldClipPlay = this.edit.isPlaying && this.isActive();

		if (shouldClipPlay) {
			if (!this.isPlaying) {
				this.isPlaying = true;
				this.texture.source.resource.currentTime = sourceTime;
				this.texture.source.resource.play().catch(console.error);
			}

			if (this.texture.source.resource.volume !== this.getVolume()) {
				this.texture.source.resource.volume = this.getVolume();
			}

			const desyncThreshold = 0.1;
			const shouldSync = Math.abs(this.texture.source.resource.currentTime - sourceTime) > desyncThreshold;

			if (shouldSync) {
				this.texture.source.resource.currentTime = sourceTime;
			}
		}

		if (!shouldClipPlay && this.isPlaying) {
			this.isPlaying = false;
			this.texture.source.resource.pause();
		}

		if (!this.edit.isPlaying && this.isActive()) {
			this.texture.source.resource.currentTime = sourceTime;
		}
	}

	public override dispose(): void {
		super.dispose();

		this.sprite?.destroy();
		this.sprite = null;

		if (this.ownsTexture && this.texture?.source instanceof pixi.VideoSource) {
			this.texture.source.autoUpdate = false;
			this.texture.destroy(true);
		}
		this.texture = null;
		this.isPlaying = false;
	}

	public override getSize(): Size {
		if (this.clipConfiguration.width && this.clipConfiguration.height) {
			return {
				width: this.clipConfiguration.width,
				height: this.clipConfiguration.height
			};
		}
		return { width: this.sprite?.width ?? 0, height: this.sprite?.height ?? 0 };
	}

	public getVolume(): number {
		return 0;
	}

	public getSprite(): pixi.Sprite | null {
		return this.sprite;
	}

	public override getSourceDuration(): number | null {
		const duration = this.texture?.source instanceof pixi.VideoSource ? this.texture.source.resource.duration : NaN;
		return Number.isFinite(duration) && duration > 0 ? duration : null;
	}

	public isVideoSource(): boolean {
		return this.texture?.source instanceof pixi.VideoSource;
	}
}
