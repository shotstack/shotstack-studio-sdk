import type { Edit } from "@core/edit-session";
import { computeAiAssetNumber, isAiAsset } from "@core/shared/ai-asset-utils";
import { toLoadUrl } from "@core/shared/utils";
import { type Size } from "@layouts/geometry";
import { type ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

import { AiPendingOverlay } from "./generation/pending-overlay";
import { bindGenerationState } from "./generation/state-binding";
import { createPlaceholderGraphic } from "./placeholder-graphic";
import { Player, PlayerType } from "./player";

export class ImageToVideoPlayer extends Player {
	private sprite: pixi.Sprite | null = null;
	private texture: pixi.Texture<pixi.ImageSource> | null = null;
	private placeholder: pixi.Graphics | null = null;
	private aiOverlay: AiPendingOverlay | null = null;
	private unbindGeneration: (() => void) | null = null;

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		super(edit, clipConfiguration, PlayerType.ImageToVideo);
	}

	public override async load(): Promise<void> {
		await super.load();

		const displaySize = this.getDisplaySize();

		// Compute asset number from resolved state
		const allClips = this.edit.getResolvedEdit()?.timeline.tracks.flatMap(t => t.clips) ?? [];
		const assetNumber = computeAiAssetNumber(allClips, this.clipId ?? "");

		// Extract resolved prompt and asset type
		const { asset } = this.clipConfiguration;
		const prompt = isAiAsset(asset) ? asset.prompt || "" : "";
		const assetType = isAiAsset(asset) ? asset.type : "image-to-video";

		// Legacy image-to-video carries its input image in src; the unified video
		// asset carries it in options.inputSrc (src holds the generated output).
		const { type, src, options } = asset as { type?: string; src?: string; options?: { inputSrc?: string } };
		const inputImage = type === "image-to-video" ? src : options?.inputSrc;
		const loaded = inputImage ? await this.tryLoadTexture(inputImage) : false;
		// Disposal during the texture fetch leaves nothing to attach to: an overlay built now
		// would keep its own animation loop and event subscriptions alive for the session.
		if (this.contentContainer.destroyed) return;

		if (!loaded) {
			this.placeholder = createPlaceholderGraphic(displaySize.width, displaySize.height);
			this.contentContainer.addChild(this.placeholder);
		}

		this.aiOverlay = new AiPendingOverlay({
			mode: loaded ? "badge" : "panel",
			icon: "video",
			width: displaySize.width,
			height: displaySize.height,
			assetNumber: assetNumber ?? undefined,
			prompt,
			assetType
		});
		this.unbindGeneration = bindGenerationState(this.edit, this.clipId ?? null, this.aiOverlay);

		this.contentContainer.addChild(this.aiOverlay.getContainer());
		this.configureKeyframes();
	}

	public override update(deltaTime: number, elapsed: number): void {
		super.update(deltaTime, elapsed);

		const displaySize = this.getDisplaySize();
		this.aiOverlay?.resize(displaySize.width, displaySize.height);

		const overlayContainer = this.aiOverlay?.getContainer();
		if (overlayContainer) {
			const containerScale = this.getContainerScale();
			const size = this.getSize();

			// Counter-scale so overlay renders at screen-space pixels
			overlayContainer.scale.set(1 / containerScale.x, 1 / containerScale.y);

			// Position at the top-left of the visible content rect
			overlayContainer.position.set(
				size.width / 2 - displaySize.width / (2 * containerScale.x),
				size.height / 2 - displaySize.height / (2 * containerScale.y)
			);
		}
	}

	public override getSize(): Size {
		const displaySize = this.getDisplaySize();

		if (this.clipConfiguration.width && this.clipConfiguration.height) {
			return {
				width: this.clipConfiguration.width,
				height: this.clipConfiguration.height
			};
		}

		return {
			width: this.sprite?.width || displaySize.width,
			height: this.sprite?.height || displaySize.height
		};
	}

	public override dispose(): void {
		if (this.sprite) {
			this.contentContainer.removeChild(this.sprite);
			this.sprite.destroy();
			this.sprite = null;
		}
		this.texture = null;

		this.placeholder?.destroy();
		this.placeholder = null;

		this.unbindGeneration?.();
		this.unbindGeneration = null;
		this.aiOverlay?.dispose();
		this.aiOverlay = null;

		super.dispose();
	}

	private async tryLoadTexture(src: string): Promise<boolean> {
		try {
			const loadUrl = toLoadUrl(src);
			const loadOptions: pixi.UnresolvedAsset = { src: loadUrl, crossorigin: "anonymous", data: {} };
			const texture = await this.edit.assetLoader.load<pixi.Texture<pixi.ImageSource>>(loadUrl, loadOptions, this);

			if (!(texture?.source instanceof pixi.ImageSource)) {
				if (texture) {
					texture.destroy(true);
					await this.edit.assetLoader.rejectAsset(loadUrl, this);
				}
				return false;
			}

			this.texture = texture;
			this.sprite = new pixi.Sprite(this.texture);
			this.contentContainer.addChild(this.sprite);

			if (this.clipConfiguration.width && this.clipConfiguration.height) {
				this.applyFixedDimensions();
			}
			return true;
		} catch {
			return false;
		}
	}
}
