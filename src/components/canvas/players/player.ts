import { EffectPresetBuilder } from "@animations/effect-preset-builder";
import { KeyframeBuilder, type PresetPoint } from "@animations/keyframe-builder";
import { TransitionPresetBuilder } from "@animations/transition-preset-builder";
import { WipeFilter } from "@animations/wipe-filter";
import { type Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { calculateContainerScale, calculateFitScale, calculateSpriteTransform, type FitMode } from "@core/layout/fit-system";
import { type PlaybackReadiness } from "@core/pending-captures";
import { type ClipFrame } from "@core/plugins";
import { inferAssetTypeFromUrl } from "@core/shared/asset-utils";
import {
	type AliasReference,
	type ResolvedTiming,
	type Seconds,
	type TimingIntent,
	type TimingValue,
	isAliasReference,
	parseAliasName,
	sec
} from "@core/timing/types";
import { Pointer } from "@inputs/pointer";
import { type Size, type Vector } from "@layouts/geometry";
import { relativeToAbsolute, absoluteToRelative, rotationOriginOffset } from "@layouts/position-builder";
import { type Clip, type Keyframe, type ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

import { Entity } from "../../../core/shared/entity";

import { BlendFilter } from "./blend-filter";
import { type BuiltClipFilter, buildClipFilters, CLIP_BLUR_STRENGTH } from "./clip-filters";
import { COLOR_FILTERS, ColorFilter } from "./color-filter";

/** Asset types whose schema has a `trim` in-point; a luma has one only when its source is a video. */
const IN_POINT_ASSET_TYPES = new Set(["video", "audio", "caption", "text-to-speech"]);

// A property that holds neither a number nor tweens, such as an unresolved merge field, plays its default.
export function keyframeValueOrDefault(value: Keyframe[] | number | undefined, fallback: number): Keyframe[] | number {
	return typeof value === "number" || (Array.isArray(value) && value.length > 0) ? value : fallback;
}

/**
 * Tracks a merge field binding for a specific property path.
 * Used to restore placeholders on export for properties that haven't changed.
 */
export interface MergeFieldBinding {
	/** The original placeholder string, e.g., "{{ HERO_IMAGE }}" */
	placeholder: string;
	/** The resolved value at binding time, used for change detection */
	resolvedValue: string;
}

export enum PlayerType {
	Video = "video",
	Image = "image",
	Audio = "audio",
	Text = "text",
	RichText = "rich-text",
	Luma = "luma",
	Html = "html",
	Html5 = "html5",
	Shape = "shape",
	Caption = "caption",
	Svg = "svg",
	TextToImage = "text-to-image",
	ImageToVideo = "image-to-video",
	TextToSpeech = "text-to-speech",
	RichCaption = "rich-caption",
	Adjustment = "adjustment"
}

// Clip types whose render applies the clip filter, whether it draws them as an image or plays them as video.
const FILTERED_PLAYERS = new Set([
	PlayerType.Video,
	PlayerType.Image,
	PlayerType.Text,
	PlayerType.RichText,
	PlayerType.Shape,
	PlayerType.Caption,
	PlayerType.Html,
	PlayerType.Html5,
	PlayerType.Svg,
	PlayerType.TextToImage,
	PlayerType.RichCaption,
	PlayerType.Adjustment
]);

/**
 * Base class for all visual content players in the canvas.
 *
 * Player is responsible for rendering clip content (video, image, text, etc.)
 * and applying keyframe animations.
 *
 */
export abstract class Player extends Entity {
	private static readonly DiscardedFrameCount = 0;

	public layer: number;
	public shouldDispose: boolean;
	public readonly playerType: PlayerType;

	/**
	 * Stable ID from the document for reconciliation.
	 * Used to track this Player across document changes.
	 */
	public clipId: string | null = null;

	/** True when the player's asset needs external resolution (e.g. alias caption awaiting transcription). */
	public needsResolution = false;

	/**
	 * Why the asset couldn't be shown, or null. A failing player draws a placeholder and still
	 * resolves load() so the rest of the edit keeps loading; this is how the failure is reported.
	 */
	public loadError: string | null = null;

	protected edit: Edit;
	public clipConfiguration: ResolvedClip;

	private resolvedTiming: ResolvedTiming;
	private drawnFor: Pick<ResolvedClip, "width" | "height"> = {};

	private offsetXKeyframeBuilder?: KeyframeBuilder;
	private offsetYKeyframeBuilder?: KeyframeBuilder;
	private scaleKeyframeBuilder?: KeyframeBuilder;
	private opacityKeyframeBuilder?: KeyframeBuilder;
	private rotationKeyframeBuilder?: KeyframeBuilder;
	private skewXKeyframeBuilder?: KeyframeBuilder;
	private skewYKeyframeBuilder?: KeyframeBuilder;
	private maskXKeyframeBuilder?: KeyframeBuilder;
	private wipeBrightnessBuilder?: KeyframeBuilder;
	private wipeInFromRight: boolean = false;
	private wipeOutFromRight: boolean = false;
	private wipeOutStart: number = Number.POSITIVE_INFINITY;
	private wipeFilter: WipeFilter | null = null;
	private zoomBlurBuilder?: KeyframeBuilder;
	private zoomBlurFilter: pixi.BlurFilter | null = null;
	private zoomBlurRadius = 0;
	private blendMode: ResolvedClip["blendMode"];
	private blendFilter: BlendFilter | null = null;
	private clipFilterName: ResolvedClip["filter"];
	private clipFilter: pixi.Filter | null = null;
	private clipFilters: BuiltClipFilter[] = [];
	private clipFiltersKey = "[]";
	private rotationOrigin?: { x: KeyframeBuilder; y: KeyframeBuilder };

	private wipeMask: pixi.Graphics | null;
	protected lumaWrapper: pixi.Container;
	protected contentContainer: pixi.Container;

	constructor(edit: Edit, clipConfiguration: ResolvedClip, playerType: PlayerType) {
		super();

		this.edit = edit;
		this.layer = 0;
		this.shouldDispose = false;
		this.playerType = playerType;

		this.clipConfiguration = clipConfiguration;

		this.resolvedTiming = { start: clipConfiguration.start, length: clipConfiguration.length };

		this.wipeMask = null;

		// TODO: Lazy-init lumaWrapper in getLumaWrapper() to avoid allocating per player when unused
		this.lumaWrapper = new pixi.Container();
		this.contentContainer = new pixi.Container();
		this.lumaWrapper.addChild(this.contentContainer);
		this.getContainer().addChild(this.lumaWrapper);
		this.getContainer().onRender = () => this.sizeBlurs();
	}

	public reconfigureAfterRestore(): void {
		this.configureKeyframes();
	}

	/**
	 * Reload the asset for this player (e.g., when asset.src changes).
	 * Override in subclasses that have loadable assets (image, video).
	 * Default implementation is a no-op.
	 */
	public async reloadAsset(): Promise<void> {
		// Default: no-op. Override in ImagePlayer, VideoPlayer, etc.
	}

	/** Cut the loaded picture to the asset's crop */
	public recrop(): void {}

	protected configureKeyframes() {
		const length = this.getLength();
		const config = this.clipConfiguration;

		this.offsetXKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(config.offset?.x, 0));
		this.offsetYKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(config.offset?.y, 0));
		this.scaleKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(config.scale, 1));
		this.opacityKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(config.opacity, 1));
		this.rotationKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(config.transform?.rotate?.angle, 0));
		this.skewXKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(config.transform?.skew?.x, 0));
		this.skewYKeyframeBuilder = new KeyframeBuilder(keyframeValueOrDefault(config.transform?.skew?.y, 0));

		// Build resolved clip config for preset builders
		const resolvedClipConfig: ResolvedClip = {
			...config,
			start: this.getStart(),
			length
		};

		const effectSet = new EffectPresetBuilder(resolvedClipConfig).buildRelative(this.edit.size, this.getSize());
		const transitionSet = new TransitionPresetBuilder(resolvedClipConfig).buildRelative();

		// The render applies the effect, then the in transition, then the out, each over the curves left by those before.
		for (const preset of [effectSet, transitionSet.in, transitionSet.out]) {
			this.offsetXKeyframeBuilder.addPresetPoints(preset.offsetXKeyframes);
			this.offsetYKeyframeBuilder.addPresetPoints(preset.offsetYKeyframes);
			this.scaleKeyframeBuilder.addPresetPoints(preset.scaleKeyframes);
			this.opacityKeyframeBuilder.addPresetPoints(preset.opacityKeyframes);
			this.rotationKeyframeBuilder.addPresetPoints(preset.rotationKeyframes);
		}

		// Curves only transitions drive, resting at a value that leaves the clip untouched.
		const transitionCurve = (rest: number, ...phases: PresetPoint[][]) => {
			if (!phases.some(points => points.length)) return undefined;
			const builder = new KeyframeBuilder(rest);
			phases.forEach(points => builder.addPresetPoints(points));
			return builder;
		};
		const { in: transitionIn, out: transitionOut } = transitionSet;

		this.maskXKeyframeBuilder = transitionCurve(1, transitionIn.maskXKeyframes, transitionOut.maskXKeyframes);

		// Wipe brightness sweep (wipeLeft/wipeRight) — driven through WipeFilter, not a mask.
		this.wipeBrightnessBuilder = transitionCurve(-1, transitionIn.brightnessKeyframes, transitionOut.brightnessKeyframes);
		this.wipeInFromRight = transitionIn.wipeFromRight;
		this.wipeOutFromRight = transitionOut.wipeFromRight;
		this.wipeOutStart = transitionOut.brightnessKeyframes[0]?.time ?? Number.POSITIVE_INFINITY;

		this.zoomBlurBuilder = transitionCurve(0, transitionIn.blurKeyframes, transitionOut.blurKeyframes);

		const originX = transitionCurve(0.5, transitionIn.originXKeyframes, transitionOut.originXKeyframes);
		const originY = transitionCurve(0.5, transitionIn.originYKeyframes, transitionOut.originYKeyframes);
		this.rotationOrigin = originX && originY ? { x: originX, y: originY } : undefined;
	}

	private getRotationOriginOffset(angle: number, scale: Vector): Vector {
		if (!this.rotationOrigin) return { x: 0, y: 0 };
		const time = this.getPlaybackTime();
		const size = this.getSize();
		const origin = { x: this.rotationOrigin.x.getValue(time), y: this.rotationOrigin.y.getValue(time) };
		return rotationOriginOffset({ width: size.width * scale.x, height: size.height * scale.y }, origin, angle);
	}

	protected recordLoadError(error: unknown): void {
		this.loadError = error instanceof Error ? error.message : String(error);
	}

	public override async load(): Promise<void> {
		this.loadError = null;
		this.drawnFor = { width: this.clipConfiguration.width, height: this.clipConfiguration.height };
		if (this.lumaWrapper?.destroyed) {
			this.lumaWrapper = new pixi.Container();
			this.getContainer().addChild(this.lumaWrapper);
		}
		if (this.contentContainer?.destroyed) {
			this.contentContainer = new pixi.Container();
			this.lumaWrapper.addChild(this.contentContainer);
		}

		this.getContainer().sortableChildren = true;

		// Enable pointer events for click-to-select
		this.getContainer().cursor = "pointer";
		this.getContainer().eventMode = "static";
		this.getContainer().on?.("pointerdown", this.onPointerDown.bind(this));
	}

	public override update(_: number, __: number): void {
		this.applyPlayheadState();
	}

	/**
	 * Apply all playhead-time-dependent container state (visibility, transform, opacity, wipe mask)
	 * for the current playback time. Called by the per-frame tick and directly by static capture.
	 */
	public applyPlayheadState(): void {
		this.getContainer().visible = this.isActive();
		if (!this.isActive()) {
			return;
		}

		const frame = this.getFrame();
		this.getContainer().scale.set(frame.scaleX, frame.scaleY);
		this.getContainer().pivot.set(frame.pivotX, frame.pivotY);
		this.getContainer().position.set(frame.x, frame.y);

		this.updateFlip(frame);
		this.contentContainer.alpha = this.getOpacity();
		this.getContainer().angle = frame.rotation;
		this.getContainer().skew?.set(frame.skewX * (Math.PI / 180), frame.skewY * (Math.PI / 180));

		if (this.clipConfiguration.width && this.clipConfiguration.height) {
			this.applyFixedDimensions();
		}

		this.updateClipFilter();

		// Update wipe/reveal mask animation
		this.updateWipeMask();
		this.updateWipeFilter();
		this.updateZoomBlur();
		this.updateBlendMode();

		if (this.shouldDiscardFrame()) {
			this.contentContainer.alpha = 0;
		}
	}

	// The picture turns over inside the clip, so the clip's frame, its handles and its luma keep their sides.
	private updateFlip({ width, height }: ClipFrame): void {
		const { horizontal, vertical } = this.clipConfiguration.transform?.flip ?? {};
		this.contentContainer.scale.set(horizontal ? -1 : 1, vertical ? -1 : 1);
		this.contentContainer.position.set(horizontal ? width : 0, vertical ? height : 0);
	}

	private updateWipeMask(): void {
		if (!this.maskXKeyframeBuilder) {
			if (this.wipeMask) {
				this.getContainer().mask = null;
				this.wipeMask.destroy();
				this.wipeMask = null;
			}
			return;
		}

		const maskProgress = this.maskXKeyframeBuilder.getValue(this.getPlaybackTime());
		const size = this.getSize();

		// Create mask if it doesn't exist
		if (!this.wipeMask) {
			this.wipeMask = new pixi.Graphics();
			this.getContainer().addChild(this.wipeMask);
			this.getContainer().mask = this.wipeMask;
		}

		// Update mask to create wipe effect. The render reveals a clip before flipping it.
		const revealed = size.width * maskProgress;
		this.wipeMask.clear();
		this.wipeMask.rect(this.clipConfiguration.transform?.flip?.horizontal ? size.width - revealed : 0, 0, revealed, size.height);
		this.wipeMask.fill(0xffffff);
	}

	private updateClipFilter(): void {
		const filtered = FILTERED_PLAYERS.has(this.playerType);
		const name = filtered ? this.clipConfiguration.filter : undefined;
		const entries = filtered ? (this.clipConfiguration.filters ?? []) : [];
		const entriesKey = JSON.stringify(entries);
		let changed = false;

		if (name !== this.clipFilterName) {
			this.clipFilter?.destroy();
			this.clipFilter = this.createClipFilter(name);
			this.clipFilterName = name;
			changed = true;
		}

		if (entriesKey !== this.clipFiltersKey) {
			this.clipFilters.forEach(({ filter }) => filter.destroy());
			// Settled before building, so entries that fail to build fail once rather than on every frame.
			this.clipFilters = [];
			this.clipFiltersKey = entriesKey;
			this.clipFilters = buildClipFilters(entries);
			changed = true;
		}

		if (changed) this.syncContentFilters();
	}

	private createClipFilter(name: ResolvedClip["filter"]): pixi.Filter | null {
		if (name === "blur") {
			const blur = new pixi.BlurFilter();
			// The render's box blur clamps at the clip's edges, so they stay sharp.
			blur.repeatEdgePixels = true;
			return blur;
		}
		const color = name && COLOR_FILTERS[name];
		return color ? new ColorFilter(color) : null;
	}

	private syncContentFilters(): void {
		// The render filters a clip before its transitions.
		this.contentContainer.filters = [...this.clipFilters.map(({ filter }) => filter), this.clipFilter, this.wipeFilter].filter(
			(filter): filter is pixi.Filter => filter !== null
		);
	}

	private updateWipeFilter(): void {
		if (!this.wipeBrightnessBuilder) {
			this.removeWipeFilter();
			return;
		}
		if (!this.wipeFilter) {
			this.wipeFilter = new WipeFilter();
			this.syncContentFilters();
		}
		const time = this.getPlaybackTime();
		this.wipeFilter.brightness = this.wipeBrightnessBuilder.getValue(time);
		const fromRight = time >= this.wipeOutStart ? this.wipeOutFromRight : this.wipeInFromRight;
		// The render wipes a clip before flipping it, and this filter sweeps the flipped picture.
		this.wipeFilter.revealFromRight = fromRight !== Boolean(this.clipConfiguration.transform?.flip?.horizontal);
		const { width, height } = this.contentContainer.getLocalBounds();
		const { rotation, scale } = this.getContainer();
		this.wipeFilter.follow(rotation, width && scale.x ? (height * scale.y) / (width * scale.x) : 0);
	}

	private removeWipeFilter(): void {
		if (!this.wipeFilter) return;
		this.wipeFilter.destroy();
		this.wipeFilter = null;
		this.syncContentFilters();
	}

	private updateZoomBlur(): void {
		if (!this.zoomBlurBuilder) {
			if (!this.zoomBlurFilter) return;
			this.zoomBlurFilter.destroy();
			this.zoomBlurFilter = null;
			this.syncContainerFilters();
			return;
		}
		if (!this.zoomBlurFilter) {
			this.zoomBlurFilter = new pixi.BlurFilter();
			this.syncContainerFilters();
		}
		this.zoomBlurRadius = Math.trunc(this.zoomBlurBuilder.getValue(this.getPlaybackTime()));
		this.zoomBlurFilter.enabled = this.zoomBlurRadius > 0;
	}

	private updateBlendMode(): void {
		const { blendMode } = this.clipConfiguration;
		if (blendMode === this.blendMode) return;
		this.blendFilter?.destroy();
		this.blendFilter = blendMode && blendMode !== "normal" ? new BlendFilter(blendMode) : null;
		this.blendMode = blendMode;
		this.syncContainerFilters();
	}

	private syncContainerFilters(): void {
		// Blending comes last, and outside the clip's mattes, so it mixes the finished clip with the tracks below.
		this.getContainer().filters = [this.zoomBlurFilter, this.blendFilter].filter(filter => filter !== null);
	}

	// The render blurs by whole pixels before applying the clip's scale, so a blur grows with scale and the zoom it is
	// drawn at. Sizing it as each frame draws follows that zoom: the editor's on screen, 1:1 in a capture.
	private sizeBlurs(): void {
		if (!this.zoomBlurFilter && !(this.clipFilter instanceof pixi.BlurFilter) && !this.clipFilters.length) return;
		const time = this.getPlaybackTime();
		const canvas = this.getContainer().parent?.getGlobalTransform();
		const clipScale = this.scaleKeyframeBuilder?.getValue(time) ?? 1;
		const scale = clipScale * (canvas ? Math.hypot(canvas.a, canvas.b) : 1);
		const upscale = this.getFrameUpscale();
		const frameScale = scale * upscale;
		// Filters take the on-screen scale, which is only known as the frame draws.
		if (this.clipFilters.length) {
			// Their frame is the content as pixi draws it: its bounds inside any mask, at the container's scale without the
			// scaling the render applies after it filters. A clip scaled to nothing draws nothing, so its frame is left empty.
			const bounds = this.contentContainer.getLocalBounds();
			const { scale: drawn, rotation } = this.getContainer();
			const afterFilter = clipScale * upscale || 1;
			const frame = { width: (bounds.width * drawn.x) / afterFilter, height: (bounds.height * drawn.y) / afterFilter };
			this.clipFilters.forEach(({ update }) => update(time, frameScale, frame, rotation));
		}
		// pixi's Gaussian approximates the render's three box-blur passes.
		if (this.zoomBlurFilter) this.zoomBlurFilter.strength = this.zoomBlurRadius * scale;
		if (this.clipFilter instanceof pixi.BlurFilter) this.clipFilter.strength = CLIP_BLUR_STRENGTH * frameScale;
	}

	/** How much larger the clip draws than the frame the render filters, before the clip's own scale. */
	protected getFrameUpscale(): number {
		return 1;
	}

	public override dispose(): void {
		this.wipeMask?.destroy();
		this.wipeMask = null;
		this.wipeFilter?.destroy();
		this.wipeFilter = null;
		this.zoomBlurFilter?.destroy();
		this.zoomBlurFilter = null;
		this.blendFilter?.destroy();
		this.blendFilter = null;
		this.blendMode = undefined;
		this.clipFilter?.destroy();
		this.clipFilter = null;
		this.clipFilterName = undefined;
		this.clipFilters.forEach(({ filter }) => filter.destroy());
		this.clipFilters = [];
		this.clipFiltersKey = "[]";

		this.contentContainer?.destroy();
		this.lumaWrapper?.destroy();
	}

	public getStart(): Seconds {
		return this.resolvedTiming.start;
	}

	public getLength(): Seconds {
		return this.resolvedTiming.length;
	}

	public getEnd(): Seconds {
		return sec(this.resolvedTiming.start + this.resolvedTiming.length);
	}

	/**
	 * Get timing intent from document (source of truth).
	 * Returns "auto"/"end"/"alias://x" strings as stored in the document, not resolved numeric values.
	 */
	public getTimingIntent(): TimingIntent {
		if (this.clipId) {
			const docClip = this.edit.getDocumentClipById(this.clipId);
			if (docClip) {
				let startIntent: Seconds | "auto" | AliasReference;
				if (docClip.start === "auto") {
					startIntent = "auto";
				} else if (isAliasReference(docClip.start)) {
					startIntent = docClip.start as AliasReference;
				} else {
					startIntent = docClip.start as Seconds;
				}

				let lengthIntent: TimingValue;
				if (docClip.length === "auto" || docClip.length === "end") {
					lengthIntent = docClip.length;
				} else if (isAliasReference(docClip.length)) {
					lengthIntent = docClip.length as AliasReference;
				} else {
					lengthIntent = docClip.length as Seconds;
				}

				return { start: startIntent, length: lengthIntent };
			}
		}
		// Fallback: use resolved timing from clipConfiguration
		return {
			start: this.clipConfiguration.start,
			length: this.clipConfiguration.length
		};
	}

	/** @internal Whether its alias length leads to an "end" one */
	public followsEnd(): boolean {
		const clips =
			this.edit
				.getDocument()
				?.getTracks()
				.flatMap(track => track.clips) ?? [];
		let { length } = this.getTimingIntent() as { length: unknown };
		while (isAliasReference(length)) {
			const alias = parseAliasName(length);
			length = clips.find(clip => clip.alias === alias)?.length;
		}
		return length === "end";
	}

	public getResolvedTiming(): ResolvedTiming {
		return { ...this.resolvedTiming };
	}

	public setResolvedTiming(timing: ResolvedTiming): void {
		this.resolvedTiming = { ...timing };
		this.clipConfiguration.start = timing.start;
		this.clipConfiguration.length = timing.length;
	}

	/**
	 * Get the clip configuration with timing intent applied.
	 * Note: The document restores merge field placeholders, in `toJSON()` and `getTemplateClip()`.
	 */
	public getExportableClip(): Clip {
		const exported = structuredClone(this.clipConfiguration) as Record<string, unknown>;

		// Apply timing intent (preserves "auto", "end" strings)
		const intent = this.getTimingIntent();
		exported["start"] = intent.start;
		exported["length"] = intent.length;

		return exported as Clip;
	}

	// ─────────────────────────────────────────────────────────────────────────────

	private get drawTime(): number {
		return this.edit.thumbnailTime ?? this.edit.playbackTime;
	}

	/**
	 * Get the playback time relative to clip start, in seconds.
	 */
	public getPlaybackTime(): number {
		const clipTime = this.drawTime - this.getStart();

		if (clipTime < 0) return 0;
		if (clipTime > this.getLength()) return this.getLength();

		return clipTime;
	}

	/**
	 * Playback speed of the asset (1 = normal). Matches `asset.speed` used by renders.
	 */
	public getAssetSpeed(): number {
		const { speed } = this.clipConfiguration.asset as { speed?: unknown };
		return typeof speed === "number" ? speed : 1;
	}

	/**
	 * Map clip playback time to source media time. Matches render output:
	 * sourceTime = speed × (trim + playbackTime), i.e. trim is also scaled by speed.
	 */
	public getSourceTime(): number {
		const { trim = 0 } = this.clipConfiguration.asset as { trim?: number };
		return this.getAssetSpeed() * (trim + this.getPlaybackTime());
	}

	/** Duration of the source media in seconds, or null when unknown or not applicable. */
	public getSourceDuration(): number | null {
		return null;
	}

	/**
	 * Longest clip length the source media can fill at the current trim and speed
	 * (duration / speed − trim), or null when unbounded or the media isn't loaded yet.
	 */
	public getMaxLength(): number | null {
		const duration = this.getSourceDuration();
		if (duration === null) return null;

		const speed = this.getAssetSpeed();
		if (speed <= 0) return null;

		const { trim = 0 } = this.clipConfiguration.asset as { trim?: number };
		return Math.max(0.1, duration / speed - trim);
	}

	/**
	 * Moving the start by `delta` seconds with the end fixed: the delta clamped to the source before the in-point,
	 * and the trim that keeps every remaining frame where it was. Null when the asset has no in-point.
	 */
	public getStartTrim(delta: number): { delta: number; trim: number } | null {
		const { type, src = "", trim = 0 } = this.clipConfiguration.asset as { type: string; src?: string; trim?: number };
		if (!IN_POINT_ASSET_TYPES.has(type) && !(type === "luma" && inferAssetTypeFromUrl(src) === "video")) return null;

		// A constant speed scales trim as well as playback, so trim moves 1:1 with the start
		const clamped = Math.max(delta, -trim);
		return { delta: clamped, trim: trim + clamped };
	}

	public abstract getSize(): Size;

	/**
	 * Returns the source content dimensions (before fit scaling).
	 */
	public getContentSize(): Size {
		return this.getSize();
	}

	protected getDisplaySize(): Size {
		return {
			width: this.clipConfiguration.width ?? this.edit.size.width,
			height: this.clipConfiguration.height ?? this.edit.size.height
		};
	}

	/** @internal */
	public getContentContainer(): pixi.Container {
		return this.contentContainer;
	}

	/** @internal */
	public getLumaWrapper(): pixi.Container {
		return this.lumaWrapper;
	}

	public getOpacity(): number {
		const opacity = this.opacityKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 1;
		return Math.min(1, Math.max(0, opacity));
	}

	public getPosition(): Vector {
		const offset: Vector = {
			x: this.offsetXKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 0,
			y: this.offsetYKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 0
		};

		return relativeToAbsolute(this.edit.size, this.getSize(), this.clipConfiguration.position ?? "center", offset);
	}

	public getPivot(): Vector {
		const size = this.getSize();
		return { x: size.width / 2, y: size.height / 2 };
	}

	/** @internal Where the clip sits at the time being drawn, whether or not it has drawn since it last changed */
	public getFrame(): ClipFrame {
		const { width, height } = this.getSize();
		const pivot = this.getPivot();
		const position = this.getPosition();
		const scale = this.getContainerScale();
		const rotation = this.getRotation();
		const turn = this.getRotationOriginOffset(rotation, scale);
		const skew = this.getSkew();
		return {
			x: position.x + pivot.x + turn.x,
			y: position.y + pivot.y + turn.y,
			width,
			height,
			rotation,
			skewX: skew.x,
			skewY: skew.y,
			scaleX: scale.x,
			scaleY: scale.y,
			pivotX: pivot.x,
			pivotY: pivot.y,
			resizable: this.supportsEdgeResize(),
			visible: this.isActive()
		};
	}

	/** @internal What `read` gives where the clip is by its own values, without a transition, or a slow effect but for the one given */
	public atRest<T>(read: () => T, effect?: ResolvedClip["effect"]): T {
		const { clipConfiguration } = this;
		try {
			this.clipConfiguration = { ...clipConfiguration, transition: undefined, effect };
			this.configureKeyframes();
			return read();
		} finally {
			this.clipConfiguration = clipConfiguration;
			this.configureKeyframes();
		}
	}

	/**
	 * Calculate the new offset position after moving by a pixel delta.
	 * Returns the new offset without mutating player state.
	 * Used for keyboard arrow key positioning.
	 * @internal
	 */
	public calculateMoveOffset(deltaX: number, deltaY: number): { x: number; y: number } {
		const currentPos = this.atRest(() => this.getPosition());
		const newAbsolutePos = { x: currentPos.x + deltaX, y: currentPos.y + deltaY };

		const relativePos = absoluteToRelative(this.edit.size, this.getSize(), this.clipConfiguration.position ?? "center", newAbsolutePos);

		return { x: relativePos.x, y: relativePos.y };
	}

	protected getFitScale(): number {
		const targetSize = {
			width: this.clipConfiguration.width ?? this.edit.size.width,
			height: this.clipConfiguration.height ?? this.edit.size.height
		};
		const contentSize = this.getContentSize();
		const fit = (this.clipConfiguration.fit ?? "crop") as FitMode;

		return calculateFitScale(contentSize, targetSize, fit);
	}

	public getScale(): number {
		return (this.scaleKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 1) * this.getFitScale();
	}

	protected getContainerScale(): Vector {
		const baseScale = this.scaleKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 1;
		const contentSize = this.getContentSize();
		const fit = (this.clipConfiguration.fit ?? "crop") as FitMode;
		const hasFixedDimensions = Boolean(this.clipConfiguration.width && this.clipConfiguration.height);

		return calculateContainerScale(contentSize, this.edit.size, fit, baseScale, hasFixedDimensions);
	}

	public getRotation(): number {
		return this.rotationKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 0;
	}

	public getSkew(): { x: number; y: number } {
		return {
			x: this.skewXKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 0,
			y: this.skewYKeyframeBuilder?.getValue(this.getPlaybackTime()) ?? 0
		};
	}

	// Only players that pre-render frames can play choppily while they prepare.
	public getPlaybackReadiness(): PlaybackReadiness {
		return null;
	}

	public getCaptureProgress(): number {
		return 1;
	}

	public isPlaybackBuffering(): boolean {
		return false;
	}

	public isActive(): boolean {
		return this.drawTime >= this.getStart() && this.drawTime < this.getEnd();
	}

	/**
	 * Project this player's current frame into the Pixi scene for a one-off static capture. `strict` rejects when the
	 * frame can't be drawn, where a snapshot would leave the clip out.
	 * @internal
	 */
	public async prepareStaticRender(_options?: { strict?: boolean }): Promise<void> {
		// Default: content is already a Pixi-scene projection — nothing to do.
	}

	/** @internal Undo any transient scene mutation made by prepareStaticRender(). Default: no-op. */
	public endStaticRender(): void {
		// Default: no-op.
	}

	public shouldDiscardFrame(): boolean {
		return this.getPlaybackTime() < Player.DiscardedFrameCount;
	}

	/**
	 * Handle pointer down — emit click event for selection handling.
	 * All drag/resize/rotate interaction is handled by SelectionHandles.
	 */
	private onPointerDown(event: pixi.FederatedPointerEvent): void {
		if (event.button !== Pointer.ButtonLeftClick) {
			return;
		}

		this.edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player: this });
	}

	protected applyFixedDimensions(): void {
		const clipWidth = this.clipConfiguration.width;
		const clipHeight = this.clipConfiguration.height;
		if (!clipWidth || !clipHeight) return;

		// Find sprite by type, not index (mask may be children[0] after refresh)
		const sprite = this.contentContainer.children.find(child => child instanceof pixi.Sprite) as pixi.Sprite | undefined;
		if (!sprite?.texture) return;

		const nativeWidth = sprite.texture.width;
		const nativeHeight = sprite.texture.height;
		const fit = this.clipConfiguration.fit || "crop";

		// Get or create the crop mask
		const existingMask = this.contentContainer.mask;
		let clipMask: pixi.Graphics;
		if (existingMask instanceof pixi.Graphics) {
			clipMask = existingMask;
		} else if (!existingMask) {
			clipMask = new pixi.Graphics();
			this.contentContainer.addChild(clipMask);
			this.contentContainer.mask = clipMask;
		} else {
			return;
		}

		// Expand mask to accommodate centered border strokes
		// Canvas library renders borders centered on content boundary (half extends outward)
		const { asset } = this.clipConfiguration;
		const borderWidth = asset && "border" in asset && asset.border && typeof asset.border === "object" ? (asset.border.width ?? 0) : 0;

		const halfBorder = borderWidth / 2;

		clipMask.clear();
		clipMask.rect(-halfBorder, -halfBorder, clipWidth + borderWidth, clipHeight + borderWidth);
		clipMask.fill(0xffffff);

		sprite.anchor.set(0.5, 0.5);

		// Use pure function for sprite transform calculation
		const nativeSize = { width: nativeWidth, height: nativeHeight };
		const targetSize = { width: clipWidth, height: clipHeight };
		const transform = calculateSpriteTransform(nativeSize, targetSize, fit as FitMode);

		sprite.scale.set(transform.scaleX, transform.scaleY);
		sprite.position.set(transform.positionX, transform.positionY);
	}

	protected applyAnchorPositioning(anchor: string, clipWidth: number, clipHeight: number, sprite: pixi.Sprite): void {
		const renderedWidth = sprite.width;
		const renderedHeight = sprite.height;

		const hasMask = Boolean(sprite.mask);
		if (hasMask) {
			sprite.position.set(0, 0);
			return;
		}

		const a = (anchor ?? "center").toLowerCase();

		let offsetX = 0;
		let offsetY = 0;

		if (a.includes("left") || a === "left") {
			offsetX = 0;
		} else if (a.includes("right") || a === "right") {
			offsetX = clipWidth - renderedWidth;
		} else {
			offsetX = (clipWidth - renderedWidth) / 2;
		}

		if (a.includes("top") || a === "top") {
			offsetY = 0;
		} else if (a.includes("bottom") || a === "bottom") {
			offsetY = clipHeight - renderedHeight;
		} else {
			offsetY = (clipHeight - renderedHeight) / 2;
		}

		sprite.position.set(offsetX, offsetY);
	}

	/**
	 * Override in subclasses to enable edge resize handles for dimension changes.
	 * When true, edge handles will be shown instead of corner scale handles.
	 */
	public supportsEdgeResize(): boolean {
		return false;
	}

	/**
	 * Called once a change to the clip's width or height settles. Override in subclasses to handle re-rendering.
	 */
	protected onDimensionsChanged(): void | Promise<void> {
		// Default implementation does nothing - subclasses override this
	}

	/** Safe to call after any change: a clip still at the size it was drawn for is left alone. Gives the redraw where it takes time. */
	public notifyDimensionsChanged(): void | Promise<void> {
		const { width, height } = this.clipConfiguration;
		if (width === this.drawnFor.width && height === this.drawnFor.height) return undefined;
		this.drawnFor = { width, height };
		return this.onDimensionsChanged();
	}
}
