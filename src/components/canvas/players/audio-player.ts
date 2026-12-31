import { KeyframeBuilder } from "@animations/keyframe-builder";
import type { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { type Size } from "@layouts/geometry";
import { AudioLoadParser } from "@loaders/audio-load-parser";
import { type AudioAsset, type ResolvedClip, type Keyframe } from "@schemas";
import { duckedVolumeFor, scanDucking } from "@shotstack/shotstack-canvas/duck";
import * as howler from "howler";
import * as pixi from "pixi.js";

import { keyframeValueOrDefault, Player, PlayerType } from "./player";

export class AudioPlayer extends Player {
	private audioResource: howler.Howl | null;
	private isPlaying: boolean;

	private volumeKeyframeBuilder: KeyframeBuilder | undefined;
	private effectiveVolume: Keyframe[] | number = 1;
	private disposed = false;

	private syncTimer: number;

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		super(edit, clipConfiguration, PlayerType.Audio);

		this.audioResource = null;
		this.isPlaying = false;
		this.syncTimer = 0;
	}

	public override async load(): Promise<void> {
		await super.load();

		const audioClipConfiguration = this.clipConfiguration.asset as AudioAsset;

		const identifier = audioClipConfiguration.src;
		if (!identifier) {
			// Prompt-bearing assets route to pending placeholder players — reaching here without a src is invalid data
			throw new Error("Audio asset has no src to load.");
		}
		const loadOptions: pixi.UnresolvedAsset = { src: identifier, parser: AudioLoadParser.Name };
		const audioResource = await this.edit.assetLoader.load<howler.Howl>(identifier, loadOptions);

		const isValidAudioSource = audioResource instanceof howler.Howl;
		if (!isValidAudioSource) {
			throw new Error(`Invalid audio source '${audioClipConfiguration.src}'.`);
		}

		this.audioResource = audioResource;

		// Create volume keyframes after timing is resolved (not in constructor)
		this.rebuildVolumeKeyframeBuilder();

		// Set initial volume immediately so the Howl never sits at the default of 1.0
		this.audioResource.volume(this.getVolume());

		this.configureKeyframes();

		// dispose() can run during the awaits above; subscribing after it would never be undone.
		if (this.disposed) return;
		const events = this.edit.getInternalEvents();
		events.on(InternalEvent.Resolved, this.rebuildDuckedVolume);
		events.on(InternalEvent.DuckLevelsChanged, this.rebuildDuckedVolume);
	}

	public override update(deltaTime: number, elapsed: number): void {
		super.update(deltaTime, elapsed);

		this.syncTimer += elapsed;

		this.getContainer().alpha = 0;

		if (!this.audioResource || this.audioResource.state() !== "loaded") {
			this.isPlaying = false;
			return;
		}

		const isContextRunning = !howler.Howler.usingWebAudio || howler.Howler.ctx?.state === "running";
		const speed = this.getAssetSpeed();
		const sourceTime = this.getSourceTime();
		const shouldClipPlay = this.edit.isPlaying && this.isActive() && speed > 0;

		if (shouldClipPlay) {
			if (!this.isPlaying) {
				this.isPlaying = true;
				this.audioResource.volume(this.getVolume());
				this.audioResource.rate(speed);
				if (isContextRunning) this.audioResource.seek(sourceTime);
				this.audioResource.play();
			}

			if (isContextRunning && this.audioResource.volume() !== this.getVolume()) {
				this.audioResource.volume(this.getVolume());
			}

			// Howler's rate getter dereferences the first sound, which may not exist after teardown.
			if (this.audioResource.playing() && this.audioResource.rate() !== speed) {
				this.audioResource.rate(speed);
			}

			// Desync threshold: 0.1 seconds (100ms)
			const desyncThreshold = 0.1;
			// Both audioResource.seek() and sourceTime are in source-media seconds
			const shouldSync = Math.abs((this.audioResource.seek() as number) - sourceTime) > desyncThreshold;

			if (isContextRunning && shouldSync) {
				this.audioResource.seek(sourceTime);
			}
		}

		if (this.isPlaying && !shouldClipPlay) {
			this.isPlaying = false;
			this.audioResource.pause();
		}

		// When paused, sync every 100ms for scrubbing
		const shouldSync = this.syncTimer > 100;
		if (isContextRunning && !this.edit.isPlaying && this.isActive() && shouldSync) {
			this.syncTimer = 0;
			this.audioResource.seek(sourceTime);
		}
	}

	public override dispose(): void {
		this.disposed = true;
		const events = this.edit.getInternalEvents();
		events.off(InternalEvent.Resolved, this.rebuildDuckedVolume);
		events.off(InternalEvent.DuckLevelsChanged, this.rebuildDuckedVolume);

		if (this.audioResource) {
			this.audioResource.stop();
			this.audioResource.unload();
		}
		this.audioResource = null;
		this.volumeKeyframeBuilder = undefined;

		super.dispose();
	}

	/** Reload the audio asset when asset.src changes (e.g., merge field update or loadEdit) */
	public override async reloadAsset(): Promise<void> {
		if (this.audioResource) {
			this.audioResource.stop();
			this.audioResource.unload();
		}
		this.audioResource = null;
		this.isPlaying = false;
		this.syncTimer = 0;

		const audioAsset = this.clipConfiguration.asset as AudioAsset;
		const { src } = audioAsset;
		if (!src) {
			throw new Error("Audio asset has no src to load.");
		}
		const loadOptions: pixi.UnresolvedAsset = { src, parser: AudioLoadParser.Name };
		const audioResource = await this.edit.assetLoader.load<howler.Howl>(src, loadOptions);

		if (!(audioResource instanceof howler.Howl)) {
			throw new Error(`Invalid audio source '${audioAsset.src}'.`);
		}

		this.audioResource = audioResource;
		this.rebuildVolumeKeyframeBuilder();
		this.audioResource.volume(this.getVolume());
	}

	public override reconfigureAfterRestore(): void {
		super.reconfigureAfterRestore();

		// Rebuild volume keyframes with updated timing
		this.rebuildVolumeKeyframeBuilder();
	}

	public override getSize(): Size {
		return { width: 0, height: 0 };
	}

	public getVolume(): number {
		// A failed keyframe build can leave loaded audio available to the ticker.
		if (!this.volumeKeyframeBuilder) {
			return this.getBaseVolume();
		}
		return this.volumeKeyframeBuilder.getValue(this.getPlaybackTime());
	}

	/** The volume the keyframes were built from, clip-local, with any fade or dips already applied. */
	public getEffectiveVolume(): Keyframe[] | number {
		return this.effectiveVolume;
	}

	public override getSourceDuration(): number | null {
		const duration = this.audioResource?.duration();
		return typeof duration === "number" && duration > 0 ? duration : null;
	}

	public getCurrentDrift(): number {
		if (!this.audioResource) return 0;
		// Both seek() and getSourceTime() are in source-media seconds
		return Math.abs((this.audioResource.seek() as number) - this.getSourceTime());
	}

	private getBaseVolume(): number {
		const audioAsset = this.clipConfiguration.asset as AudioAsset;
		return typeof audioAsset.volume === "number" ? audioAsset.volume : 1;
	}

	// A clip's dips follow the clips it ducks under, which can move without this clip changing.
	private readonly rebuildDuckedVolume = (): void => {
		if ((this.clipConfiguration.asset as AudioAsset).duck) this.rebuildVolumeKeyframeBuilder();
	};

	private rebuildVolumeKeyframeBuilder(): void {
		const audioAsset = this.clipConfiguration.asset as AudioAsset;
		const baseVolume = this.getBaseVolume();
		this.effectiveVolume = this.createVolumeKeyframes(audioAsset, baseVolume);
		this.volumeKeyframeBuilder = new KeyframeBuilder(this.effectiveVolume);
	}

	private createVolumeKeyframes(asset: AudioAsset, baseVolume: number): Keyframe[] | number {
		const { effect, volume } = asset;

		if (asset.duck) {
			const resolved = this.edit.getResolvedEdit();
			const clip = resolved.timeline.tracks.flatMap(track => track.clips).find(({ id }) => id === this.clipId) ?? this.clipConfiguration;
			// The dips already carry the asset's fade.
			return duckedVolumeFor(clip, scanDucking(resolved).aliases, this.edit.getDuckLevels().levelsFor(clip.id));
		}

		// Let the curve builder report invalid tween lists.
		if (Array.isArray(volume)) return volume;

		if (!effect || effect === "none") {
			return keyframeValueOrDefault(volume, baseVolume);
		}

		const clipLength = this.getLength();
		const fade = Math.min(2, clipLength / 2);

		if (effect === "fadeIn") {
			return [{ from: 0, to: baseVolume, start: 0, length: fade }];
		}
		if (effect === "fadeOut") {
			return [{ from: baseVolume, to: 0, start: clipLength - fade, length: fade }];
		}
		// fadeInFadeOut
		return [
			{ from: 0, to: baseVolume, start: 0, length: fade },
			{ from: baseVolume, to: 0, start: clipLength - fade, length: fade }
		];
	}
}
