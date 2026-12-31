import { KeyframeBuilder } from "@animations/keyframe-builder";
import type { Edit } from "@core/edit-session";
import { calculateFitScale, type FitMode } from "@core/layout/fit-system";
import { MEDIA_LOAD_DEADLINE_MS, toLoadUrl } from "@core/shared/utils";
import { type Size } from "@layouts/geometry";
import { type ResolvedClip, type VideoAsset } from "@schemas";
import * as pixi from "pixi.js";

import { createPlaceholderGraphic } from "./placeholder-graphic";
import { keyframeValueOrDefault, Player, PlayerType } from "./player";

// Chrome throws NotSupportedError for playbackRate outside this range.
const MIN_PLAYBACK_RATE = 0.0625;
const MAX_PLAYBACK_RATE = 16;
const SPEED_STEP_SECONDS = 0.01;

type AnimatedSpeed = { curve: KeyframeBuilder; sourceOffsets: Float64Array };

/** Resolves with the event that ended the seek, or undefined when the element wasn't seeking. */
function seekVideo(video: HTMLVideoElement, time: number): Promise<string | undefined> {
	return new Promise(resolve => {
		const events = ["seeked", "abort", "emptied", "error"];
		const onSettled = (event?: Event) => {
			for (const type of events) video.removeEventListener(type, onSettled);
			resolve(event?.type);
		};
		for (const type of events) video.addEventListener(type, onSettled);
		// eslint-disable-next-line no-param-reassign -- seeking is the point
		if (Math.abs(video.currentTime - time) > 0.01) video.currentTime = time;
		// A seek already under way (from the playhead tick) still has to finish before its frame can be read.
		if (!video.seeking) onSettled();
	});
}

export function createAnimatedSpeed(tweens: VideoAsset["speed"], length: number): AnimatedSpeed | null {
	if (!Array.isArray(tweens) || tweens.length === 0) return null;
	const sorted = [...tweens].sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
	// The render bridges gaps between speed tweens linearly, whatever the next tween's interpolation.
	const bridged = sorted.flatMap((tween, index) => {
		const previous = sorted[index - 1];
		const gapStart = (previous?.start ?? 0) + (previous?.length ?? 0);
		const gap = (tween.start ?? 0) - gapStart;
		return previous && gap > 0
			? [{ from: previous.to, to: tween.from, start: gapStart, length: gap, interpolation: "linear" as const }, tween]
			: [tween];
	});
	const curve = new KeyframeBuilder(bridged);
	// Trapezoid rule, matching the render, so linear ramps land exactly.
	const sourceOffsets = new Float64Array(Math.ceil(length / SPEED_STEP_SECONDS) + 1);
	for (let i = 1; i < sourceOffsets.length; i += 1) {
		const from = curve.getValue((i - 1) * SPEED_STEP_SECONDS);
		const to = curve.getValue(i * SPEED_STEP_SECONDS);
		sourceOffsets[i] = sourceOffsets[i - 1] + ((from + to) / 2) * SPEED_STEP_SECONDS;
	}
	return { curve, sourceOffsets };
}

/** Source seconds the speed curve covers over the first `time` seconds of the clip. */
function sourceOffsetAt({ sourceOffsets }: AnimatedSpeed, time: number): number {
	const position = Math.min(time / SPEED_STEP_SECONDS, sourceOffsets.length - 1);
	const index = Math.floor(position);
	const next = Math.min(index + 1, sourceOffsets.length - 1);
	return sourceOffsets[index] + (sourceOffsets[next] - sourceOffsets[index]) * (position - index);
}

export class VideoPlayer extends Player {
	private texture: pixi.Texture<pixi.VideoSource> | null;
	private sprite: pixi.Sprite | null;
	private placeholder: pixi.Graphics | null;
	private isPlaying: boolean;

	private volumeKeyframeBuilder: KeyframeBuilder;
	private animatedSpeed: AnimatedSpeed | null;

	private syncTimer: number;
	private activeSyncTimer: number;
	private skipVideoUpdate: boolean;

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		super(edit, clipConfiguration, PlayerType.Video);

		this.texture = null;
		this.sprite = null;
		this.placeholder = null;
		this.isPlaying = false;

		const videoAsset = this.clipConfiguration.asset as VideoAsset;

		this.volumeKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(videoAsset.volume, 1));
		this.animatedSpeed = createAnimatedSpeed(videoAsset.speed, this.getLength());
		this.syncTimer = 0;
		this.activeSyncTimer = 0;
		this.skipVideoUpdate = false;
	}

	public override async load(): Promise<void> {
		this.skipVideoUpdate = true;
		await super.load();
		try {
			await this.loadVideo();
			this.configureKeyframes();
		} catch (error) {
			console.warn(`[VideoPlayer.load] FAILED clipId=${this.clipId}:`, error);
			this.recordLoadError(error);
			this.createFallbackGraphic();
		} finally {
			this.skipVideoUpdate = false;
		}
	}

	private createFallbackGraphic(): void {
		const { width, height } = this.getDisplaySize();
		this.clearPlaceholder();

		this.placeholder = createPlaceholderGraphic(width, height);
		this.contentContainer.addChild(this.placeholder);
		this.configureKeyframes();
	}

	public override update(deltaTime: number, elapsed: number): void {
		super.update(deltaTime, elapsed);

		if (this.skipVideoUpdate) {
			return;
		}

		this.syncTimer += elapsed;

		if (!this.texture) {
			return;
		}

		const speed = this.getAssetSpeed();
		const sourceTime = this.getSourceTime();
		const nativeRate = speed >= MIN_PLAYBACK_RATE && speed <= MAX_PLAYBACK_RATE;
		const shouldClipPlay = this.edit.isPlaying && this.isActive() && nativeRate;
		const desyncThreshold = 0.3;

		if (shouldClipPlay) {
			this.applyPlaybackVolume();
			if (!this.isPlaying) {
				this.isPlaying = true;
				this.activeSyncTimer = 0;
				// Preserve the prepared frame unless playback has moved substantially.
				if (Math.abs(this.texture.source.resource.currentTime - sourceTime) > desyncThreshold) {
					this.texture.source.resource.currentTime = sourceTime;
				}
				this.texture.source.resource.play().catch(console.error);
			}

			if (this.texture.source.resource.playbackRate !== speed) {
				this.texture.source.resource.playbackRate = speed;
			}

			// Rate-limit sync checks to once per second to prevent audio stuttering
			this.activeSyncTimer += elapsed;
			if (this.activeSyncTimer > 1000) {
				this.activeSyncTimer = 0;
				// Desync threshold: 0.3 seconds (300ms)
				const drift = Math.abs(this.texture.source.resource.currentTime - sourceTime);
				if (drift > desyncThreshold) {
					this.texture.source.resource.currentTime = sourceTime;
				}
			}
		}

		if (!shouldClipPlay && this.isPlaying) {
			this.isPlaying = false;
			this.texture.source.resource.pause();
		}

		// Prepare future clips after a backward seek, before they become visible.
		// Active paused/frozen clips still sync every 100ms for scrubbing.
		const shouldSync = this.syncTimer > 100;
		if (this.edit.playbackTime < this.getStart() || ((!this.edit.isPlaying || !nativeRate) && this.isActive() && shouldSync)) {
			this.syncTimer = 0;
			if (Math.abs(this.texture.source.resource.currentTime - sourceTime) > 0.01) {
				this.texture.source.resource.currentTime = sourceTime;
			}
		}
	}

	public override async prepareStaticRender(): Promise<void> {
		const video = this.texture?.source.resource;
		// Export swaps in a decoded canvas frame; only a live element can still be mid-seek.
		if (video instanceof HTMLVideoElement) await seekVideo(video, this.getSourceTime());
	}

	public override dispose(): void {
		this.disposeVideo();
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

	// The render filters a video at its own size when that is smaller than the size it draws at, and upscales after.
	protected override getFrameUpscale(): number {
		const source = this.sprite?.texture;
		if (!source?.width || !source.height) return 1;
		const fit = (this.clipConfiguration.fit ?? "crop") as FitMode;
		return Math.max(1, calculateFitScale(source, this.getDisplaySize(), fit));
	}

	public override supportsEdgeResize(): boolean {
		return true;
	}

	/** Reload the video asset when asset.src changes (e.g., merge field update) */
	public override async reloadAsset(): Promise<void> {
		this.skipVideoUpdate = true;
		this.isPlaying = false;
		this.syncTimer = 0;
		this.activeSyncTimer = 0;

		this.loadError = null;
		try {
			this.disposeVideo();
			this.clearPlaceholder();
			await this.loadVideo();
		} catch (error) {
			console.warn(`[VideoPlayer.reloadAsset] FAILED clipId=${this.clipId}:`, error);
			this.recordLoadError(error);
			this.createFallbackGraphic();
		} finally {
			this.skipVideoUpdate = false;
		}
	}

	public override reconfigureAfterRestore(): void {
		super.reconfigureAfterRestore();

		const videoAsset = this.clipConfiguration.asset as VideoAsset;
		this.volumeKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(videoAsset.volume, 1));
		this.animatedSpeed = createAnimatedSpeed(videoAsset.speed, this.getLength());
	}

	private async loadVideo(): Promise<void> {
		const videoAsset = this.clipConfiguration.asset as VideoAsset;
		const { src } = videoAsset;
		if (!src) {
			// Prompt-bearing assets route to pending placeholder players — reaching here without a src is invalid data
			throw new Error("Video asset has no src to load.");
		}

		if (src.endsWith(".mov")) {
			throw new Error(`Video source '${src}' is not supported. .mov files cannot be played in the browser. Please convert to .webm or .mp4 first.`);
		}

		const loadUrl = toLoadUrl(src);
		const loadOptions: pixi.UnresolvedAsset = { src: loadUrl, data: { autoPlay: false, muted: videoAsset.volume === 0 } };

		// Use unique loader to create independent video element per player
		// This prevents conflicts when multiple clips use the same video source
		const texture = await this.edit.assetLoader.loadVideoUnique(this.clipId ? `${this.clipId}:${loadUrl}` : loadUrl, loadOptions);

		if (!texture || !(texture.source instanceof pixi.VideoSource)) {
			throw new Error(`Invalid video source '${src}'.`);
		}

		this.clearPlaceholder();

		// Fix alpha channel rendering for WebM VP9 videos (PixiJS 8 auto-detection is buggy)
		texture.source.alphaMode = "no-premultiply-alpha";

		this.texture = this.createCroppedTexture(texture);

		// Ensure the video has at least one decoded frame before adding to render tree
		// This prevents WebGL errors when GPU tries to upload uninitialized texture data
		const video = (this.texture.source as pixi.VideoSource).resource;
		if (video instanceof HTMLVideoElement && video.readyState < 2) {
			await new Promise<void>((resolve, reject) => {
				const { muted } = video;
				let settled = false;
				let deadline: ReturnType<typeof setTimeout>;
				let settle: () => void;
				let fail: () => void;
				const cleanup = () => {
					clearTimeout(deadline);
					video.removeEventListener("loadeddata", settle);
					video.removeEventListener("error", fail);
					video.pause();
					video.muted = muted;
				};
				settle = () => {
					if (settled) return;
					settled = true;
					cleanup();
					resolve();
				};
				fail = () => {
					if (settled) return;
					settled = true;
					cleanup();
					reject(new Error("Video decoding failed"));
				};
				deadline = setTimeout(fail, MEDIA_LOAD_DEADLINE_MS);
				video.addEventListener("loadeddata", settle);
				video.addEventListener("error", fail);
				// iOS decodes no frame before playback starts; muted inline playback needs no user gesture.
				video.muted = true;
				video.play().catch(settle);
			});
		}

		if (video instanceof HTMLVideoElement) {
			const outcome = await seekVideo(video, this.getSourceTime());
			// Disposal and source replacement cancel the seek without producing a frame.
			if (this.texture?.source.resource !== video || outcome === "abort" || outcome === "emptied") return;
			if (outcome === "error") throw new Error("Video seeking failed.");
		}

		this.sprite = new pixi.Sprite(this.texture);
		this.contentContainer.addChild(this.sprite);

		this.applyPlaybackVolume();
		video.preservesPitch = false;
	}

	private disposeVideo(): void {
		if (this.texture?.source?.resource) {
			this.texture.source.resource.pause();
			// Release video resource - each player owns its own video element
			this.texture.source.resource.src = "";
			this.texture.source.resource.load();
		}
		if (this.sprite) {
			this.contentContainer.removeChild(this.sprite);
			this.sprite.destroy();
			this.sprite = null;
		}
		// Destroy the texture since we own it (created via loadVideoUnique)
		if (this.texture) {
			this.texture.destroy(true);
			this.texture = null;
		}
	}

	private clearPlaceholder(): void {
		if (!this.placeholder) {
			return;
		}

		this.contentContainer.removeChild(this.placeholder);
		this.placeholder.destroy();
		this.placeholder = null;
	}

	public getVolume(): number {
		return this.volumeKeyframeBuilder.getValue(this.getPlaybackTime());
	}

	private applyPlaybackVolume(): void {
		const video = this.texture?.source.resource;
		if (!video) return;

		// iOS can ignore volume writes, so a clip configured at zero needs an explicit mute.
		const muted = (this.clipConfiguration.asset as VideoAsset).volume === 0;
		if (!muted) {
			const volume = this.getVolume();
			if (video.volume !== volume) video.volume = volume;
		}
		if (video.muted !== muted) video.muted = muted;
	}

	public override getAssetSpeed(): number {
		return this.animatedSpeed ? this.animatedSpeed.curve.getValue(this.getPlaybackTime()) : super.getAssetSpeed();
	}

	public override getSourceTime(): number {
		if (!this.animatedSpeed) return super.getSourceTime();
		const { trim = 0 } = this.clipConfiguration.asset as VideoAsset;
		return trim + sourceOffsetAt(this.animatedSpeed, this.getPlaybackTime());
	}

	public override getStartTrim(delta: number): { delta: number; trim: number } | null {
		if (!this.animatedSpeed) return super.getStartTrim(delta);
		const { trim = 0 } = this.clipConfiguration.asset as VideoAsset;
		if (delta >= 0) return { delta, trim: Math.max(0, trim + sourceOffsetAt(this.animatedSpeed, delta)) };

		// Before the clip the curve holds its first speed
		const speed = this.animatedSpeed.curve.getValue(0);
		const clamped = speed > 0 ? Math.max(delta, -trim / speed) : delta;
		return { delta: clamped, trim: Math.max(0, trim + clamped * speed) };
	}

	public override getMaxLength(): number | null {
		return this.animatedSpeed ? null : super.getMaxLength();
	}

	public override getSourceDuration(): number | null {
		const duration = this.texture?.source?.resource?.duration;
		return typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : null;
	}

	public getCurrentDrift(): number {
		if (!this.texture?.source?.resource) return 0;
		// Both currentTime and getSourceTime() are in source-media seconds
		return Math.abs(this.texture.source.resource.currentTime - this.getSourceTime());
	}

	private createCroppedTexture(texture: pixi.Texture<pixi.VideoSource>): pixi.Texture<pixi.VideoSource> {
		const videoAsset = this.clipConfiguration.asset as VideoAsset;

		if (!videoAsset.crop) {
			return texture;
		}

		const originalWidth = texture.width;
		const originalHeight = texture.height;

		// Guard against uninitialized textures - skip cropping until GPU upload completes
		if (originalWidth <= 0 || originalHeight <= 0) {
			return texture;
		}

		const left = Math.floor((videoAsset.crop?.left ?? 0) * originalWidth);
		const right = Math.floor((videoAsset.crop?.right ?? 0) * originalWidth);
		const top = Math.floor((videoAsset.crop?.top ?? 0) * originalHeight);
		const bottom = Math.floor((videoAsset.crop?.bottom ?? 0) * originalHeight);

		const x = left;
		const y = top;
		const width = originalWidth - left - right;
		const height = originalHeight - top - bottom;

		const crop = new pixi.Rectangle(x, y, width, height);
		return new pixi.Texture({ source: texture.source, frame: crop });
	}
}
