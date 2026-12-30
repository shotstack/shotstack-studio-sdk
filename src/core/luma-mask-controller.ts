import { LumaPlayer } from "@canvas/players/luma-player";
import { type Player, PlayerType } from "@canvas/players/player";
import type { Canvas } from "@canvas/shotstack-canvas";
import * as pixi from "pixi.js";

import { EditEvent, InternalEvent, type EditEventMap, type InternalEventMap } from "./events/edit-events";
import type { EventEmitter } from "./events/event-emitter";
import { findContentForLuma } from "./luma-pairing";

const LUMA_MASK_RESOLUTION = 0.5;

interface ActiveLumaMask {
	lumaPlayer: LumaPlayer;
	maskSprite: pixi.Sprite;
	maskTexture: pixi.RenderTexture;
	tempContainer: pixi.Container;
	contentClip: Player;
	width: number;
	height: number;
}

interface PendingMaskCleanup {
	maskSprite: pixi.Sprite;
	frameCount: number;
}

/**
 * Manages luma mask setup, updates, and cleanup for the Edit class.
 * Luma masks apply grayscale video/image textures as alpha masks to content clips.
 */
export class LumaMaskController {
	private activeLumaMasks: ActiveLumaMask[] = [];
	private pendingMaskCleanup: PendingMaskCleanup[] = [];
	private renderer: pixi.Renderer | null = null;
	private readonly onClipChangedBound: () => void;
	private readonly onPlayerLoadedBound: (payload: { player: Player; trackIndex: number; clipIndex: number }) => void;

	constructor(
		private getCanvas: () => Canvas | null,
		private getTracks: () => Player[][],
		private events: EventEmitter<EditEventMap & InternalEventMap>,
		private getContentClipIdForLuma: (lumaClipId: string) => string | null = () => null
	) {
		this.onClipChangedBound = () => this.rebuildLumaMasksIfNeeded();
		this.onPlayerLoadedBound = payload => this.onPlayerLoaded(payload);
	}

	/**
	 * Initialize luma masking by setting up event listeners.
	 */
	initialize(): void {
		this.setupEventListeners();
	}

	/**
	 * Update luma masks each frame. For video sources, regenerates mask texture.
	 */
	update(): void {
		this.updateLumaMasks();
		this.processPendingMaskCleanup();
	}

	/**
	 * Get the number of active luma masks.
	 */
	getActiveMaskCount(): number {
		return this.activeLumaMasks.length;
	}

	/**
	 * Clean up all luma masks.
	 */
	dispose(): void {
		this.removeEventListeners();
		this.renderer = null;

		for (const mask of this.activeLumaMasks) {
			const wrapper = mask.contentClip.getLumaWrapper();
			if (wrapper && !wrapper.destroyed) {
				wrapper.mask = null;
			}
			mask.tempContainer.destroy({ children: true });
			mask.maskSprite.destroy({ texture: true });
		}
		this.activeLumaMasks = [];

		for (const item of this.pendingMaskCleanup) {
			try {
				item.maskSprite.parent?.removeChild(item.maskSprite);
				item.maskSprite.destroy({ texture: true });
			} catch {
				// Ignore cleanup errors during dispose
			}
		}
		this.pendingMaskCleanup = [];
	}

	/**
	 * Clean up luma mask when a luma player is being deleted.
	 */
	cleanupForPlayer(player: Player): void {
		const maskIndex = this.activeLumaMasks.findIndex(mask => mask.lumaPlayer === player);
		if (maskIndex === -1) {
			return;
		}

		const mask = this.activeLumaMasks[maskIndex];

		this.activeLumaMasks.splice(maskIndex, 1);

		this.applyPlayingMask(mask.contentClip);

		mask.maskSprite.parent?.removeChild(mask.maskSprite);
		mask.tempContainer.destroy({ children: true });

		this.pendingMaskCleanup.push({ maskSprite: mask.maskSprite, frameCount: 0 });
	}

	/**
	 * Handle PlayerLoaded event - set up luma mask if player is a luma player.
	 */
	private onPlayerLoaded(payload: { player: Player; trackIndex: number; clipIndex: number }): void {
		const { player, trackIndex } = payload;

		// Content clip loaded — set up any luma mask deferred while its size was unknown
		if (player.playerType !== PlayerType.Luma) {
			this.rebuildLumaMasksIfNeeded();
			return;
		}

		const lumaPlayer = player as LumaPlayer;
		const lumaSprite = lumaPlayer.getSprite();

		// Texture should always be ready when PlayerLoaded fires (after load completes)
		if (!lumaSprite?.texture) {
			console.warn("PlayerLoaded fired for luma player before texture ready");
			return;
		}

		const tracks = this.getTracks();
		if (trackIndex >= tracks.length) {
			return;
		}

		const contentClip = findContentForLuma(tracks[trackIndex], lumaPlayer, this.getContentClipIdForLuma);

		if (!contentClip) {
			return;
		}

		// Check if mask already exists (avoid duplicates)
		const existingMask = this.activeLumaMasks.find(m => m.lumaPlayer === lumaPlayer);
		if (existingMask) {
			return;
		}

		this.setupLumaMask(lumaPlayer, lumaSprite.texture, contentClip);

		// Hide the luma player container (lumas are rendered as masks, not visible clips)
		lumaPlayer.getContainer().parent?.removeChild(lumaPlayer.getContainer());
	}

	private setupLumaMask(lumaPlayer: LumaPlayer, lumaTexture: pixi.Texture, contentClip: Player): void {
		const canvas = this.getCanvas();
		if (!canvas) {
			return;
		}

		const { renderer } = canvas.application;
		// A canvas has none until it has loaded, and the first frame after that masks the clip
		if (!renderer) return;
		const { width, height } = contentClip.getSize();

		// Defer until the content clip has loaded — a mask baked at size 0 blacks out the clip
		if (width <= 0 || height <= 0) {
			return;
		}

		const tempContainer = new pixi.Container();
		const tempSprite = new pixi.Sprite(lumaTexture);
		tempSprite.width = width;
		tempSprite.height = height;

		const invertFilter = new pixi.ColorMatrixFilter();
		invertFilter.negative(false);
		tempSprite.filters = [invertFilter];
		tempContainer.addChild(tempSprite);

		const maskTexture = pixi.RenderTexture.create({ width, height, resolution: LUMA_MASK_RESOLUTION });
		renderer.render({ container: tempContainer, target: maskTexture, clear: true });

		const maskSprite = new pixi.Sprite(maskTexture);
		// Pixi draws the sprite over the clip until its first use as a mask
		maskSprite.renderable = false;

		contentClip.getContainer().addChild(maskSprite);

		this.activeLumaMasks.push({ lumaPlayer, maskSprite, maskTexture, tempContainer, contentClip, width, height });
		this.applyPlayingMask(contentClip);
	}

	/** A clip holds one mask at a time, and the render leaves it whole while none of its lumas is playing. */
	private applyPlayingMask(contentClip: Player): void {
		const wrapper = contentClip.getLumaWrapper();
		if (!wrapper || wrapper.destroyed) return;

		const playing = this.activeLumaMasks.find(mask => mask.contentClip === contentClip && mask.lumaPlayer.isActive());
		wrapper.mask = playing?.maskSprite ?? null;
	}

	private updateLumaMasks(): void {
		const renderer = this.getCanvas()?.application.renderer ?? null;
		if (renderer !== this.renderer) {
			this.renderer = renderer;
			// A canvas puts every clip on its stage as it loads, lumas too, and masks go with the renderer that drew them
			[...this.activeLumaMasks].forEach(({ lumaPlayer }) => this.cleanupForPlayer(lumaPlayer));
			this.rebuildLumaMasksIfNeeded();
		}
		if (!renderer) return;

		this.rebuildResizedMasks();

		for (const mask of this.activeLumaMasks) {
			this.applyPlayingMask(mask.contentClip);

			// Every tick, because a seeked frame lands after the video's time has already changed
			if (mask.lumaPlayer.isVideoSource() && mask.lumaPlayer.isActive()) {
				// Re-render in place: replacing/destroying this texture each frame nulls the mask filter's cached GPU bind group mid-render.
				renderer.render({ container: mask.tempContainer, target: mask.maskTexture, clear: true });
			}
		}
	}

	/** Checked each tick, because a transaction's preview changes a clip's size without an event */
	private rebuildResizedMasks(): void {
		const resized = this.activeLumaMasks.filter(mask => {
			const { width, height } = mask.contentClip.getSize();
			// A clip measures nothing while its new file loads, and keeps its mask until then
			return width > 0 && height > 0 && (width !== mask.width || height !== mask.height);
		});
		if (resized.length === 0) return;

		resized.forEach(({ lumaPlayer }) => this.cleanupForPlayer(lumaPlayer));
		this.rebuildLumaMasksIfNeeded();
	}

	private setupEventListeners(): void {
		// PlayerLoaded handles initial mask setup for new luma players
		this.events.on(InternalEvent.PlayerLoaded, this.onPlayerLoadedBound);
		// ClipUpdated handles property changes to existing masks
		this.events.on(EditEvent.ClipUpdated, this.onClipChangedBound);
		// PlayerMovedBetweenTracks re-detaches luma containers after track reparenting
		this.events.on(InternalEvent.PlayerMovedBetweenTracks, this.onClipChangedBound);
		// TimelineUpdated fires once timing resolves, when masks built on placeholder lengths can be re-paired
		this.events.on(EditEvent.TimelineUpdated, this.onClipChangedBound);
		// Note: ClipAdded and ClipRestored trigger PlayerLoaded, so no need to subscribe separately
	}

	private removeEventListeners(): void {
		this.events.off(InternalEvent.PlayerLoaded, this.onPlayerLoadedBound);
		this.events.off(EditEvent.ClipUpdated, this.onClipChangedBound);
		this.events.off(InternalEvent.PlayerMovedBetweenTracks, this.onClipChangedBound);
		this.events.off(EditEvent.TimelineUpdated, this.onClipChangedBound);
	}

	private processPendingMaskCleanup(): void {
		for (let i = this.pendingMaskCleanup.length - 1; i >= 0; i -= 1) {
			const item = this.pendingMaskCleanup[i];
			item.frameCount += 1;

			if (item.frameCount >= 3) {
				try {
					item.maskSprite.parent?.removeChild(item.maskSprite);
					item.maskSprite.destroy({ texture: true });
				} catch {
					// Ignore cleanup errors
				}
				this.pendingMaskCleanup.splice(i, 1);
			}
		}
	}

	/**
	 * Update existing luma masks when clip properties change.
	 * This is called in response to ClipUpdated events for already-loaded players.
	 */
	private rebuildLumaMasksIfNeeded(): void {
		const canvas = this.getCanvas();
		if (!canvas) return;

		const tracks = this.getTracks();
		for (const trackClips of tracks) {
			for (const lumaPlayer of trackClips.filter((clip): clip is LumaPlayer => clip.playerType === PlayerType.Luma)) {
				// Hide luma player container (lumas are rendered as masks, not visible clips)
				lumaPlayer.getContainer().parent?.removeChild(lumaPlayer.getContainer());

				const contentClip = findContentForLuma(trackClips, lumaPlayer, this.getContentClipIdForLuma);
				let existingMask = this.activeLumaMasks.find(m => m.lumaPlayer === lumaPlayer);

				// A relation or timing change can move a luma to a different clip
				if (existingMask && existingMask.contentClip !== contentClip) {
					this.cleanupForPlayer(lumaPlayer);
					existingMask = undefined;
				}

				// Only set up mask if player is already loaded (texture ready)
				if (!existingMask && contentClip) {
					const lumaSprite = lumaPlayer.getSprite();
					if (lumaSprite?.texture) {
						this.setupLumaMask(lumaPlayer, lumaSprite.texture, contentClip);
					}
				}
			}
		}
	}
}
