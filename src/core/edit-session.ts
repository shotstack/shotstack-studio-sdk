import { TIME_EPSILON } from "@animations/keyframe-builder";
import { AdjustmentPlayer } from "@canvas/players/adjustment-player";
import { type Player, PlayerType } from "@canvas/players/player";
import { PlayerFactory } from "@canvas/players/player-factory";
import type { Canvas } from "@canvas/shotstack-canvas";
import { DuckLevelService } from "@core/audio/duck-levels";
// TODO: Consolidate commands - many have overlapping concerns and could be unified
import { tryParseClipJson, tryParseTracksJson } from "@core/clipboard/clip-json";
import { insertClipWithOverlapPolicy, pasteClipAt } from "@core/clipboard/paste-dispatcher";
import { remintPastedClipIdentity } from "@core/clipboard/remint-pasted-alias";
import { parseSvgIntrinsicSize, sanitiseSvg } from "@core/clipboard/svg-clipboard";
import { AddClipCommand } from "@core/commands/add-clip-command";
import { AddTrackCommand } from "@core/commands/add-track-command";
import { AddTracksCommand } from "@core/commands/add-tracks-command";
import { documentAliasNames, pruneMissingDuckReferences } from "@core/commands/alias-reference-utils";
import { DeleteClipCommand } from "@core/commands/delete-clip-command";
import { DeleteTrackCommand } from "@core/commands/delete-track-command";
import { MoveClipCommand } from "@core/commands/move-clip-command";
import { MoveClipWithMatteCommand } from "@core/commands/move-clip-with-matte-command";
import { SetOutputAspectRatioCommand } from "@core/commands/set-output-aspect-ratio-command";
import { SetOutputDestinationsCommand } from "@core/commands/set-output-destinations-command";
import { SetOutputFormatCommand } from "@core/commands/set-output-format-command";
import { SetOutputFpsCommand } from "@core/commands/set-output-fps-command";
import { SetOutputResolutionCommand } from "@core/commands/set-output-resolution-command";
import { SetOutputSizeCommand } from "@core/commands/set-output-size-command";
import { SetTimelineBackgroundCommand } from "@core/commands/set-timeline-background-command";
import { SetUpdatedClipCommand } from "@core/commands/set-updated-clip-command";
import { SplitClipCommand, TIMING_PATHS, readSplitInput } from "@core/commands/split-clip-command";
import { TrimClipEndCommand } from "@core/commands/trim-clip-end-command";
import { TrimClipStartCommand } from "@core/commands/trim-clip-start-command";
import { type TimingUpdateParams, UpdateClipTimingCommand } from "@core/commands/update-clip-timing-command";
import { UpdateTextContentCommand } from "@core/commands/update-text-content-command";
import type { MergeFieldBinding } from "@core/edit-document";
import { isInsideClip, planSplit } from "@core/editing/split-plan";
import { EditEvent, InternalEvent, type EditEventMap, type InternalEventMap } from "@core/events/edit-events";
import { EventEmitter, type ReadonlyEventEmitter } from "@core/events/event-emitter";
import { parseFontFamily } from "@core/fonts/font-config";
import type { GenerationConfig, GenerationStatus, GenerationStatusProvider } from "@core/generation/generation-status";
import { LumaMaskController } from "@core/luma-mask-controller";
import { findContentForLuma, findLumasForContent } from "@core/luma-pairing";
import { fromSerialized, MergeFieldService, toSerialized, type SerializedMergeField } from "@core/merge";
import { parseEditTemplate, safeParseClipTemplate, safeParseEditTemplate, safeParseTemplate } from "@core/merge/enum-merge-fields";
import { calculateSizeFromPreset, OutputSettingsManager } from "@core/output-settings-manager";
import { captureProgressOf, countPendingCaptures, type PendingCaptures } from "@core/pending-captures";
import { SelectionManager } from "@core/selection-manager";
import { GENERATION_TYPE, isAiAsset, promptProperty } from "@core/shared/ai-asset-utils";
import { inferAssetTypeFromUrl } from "@core/shared/asset-utils";
import { findEligibleSourceClips, ensureClipAlias } from "@core/shared/source-clip-finder";
import { deepMerge, generateUuid, nextFrame, setNestedValue, toLoadUrl } from "@core/shared/utils";
import { calculateTimelineEnd, mediaSrc, resolveAutoStart } from "@core/timing/resolver";
import { type Milliseconds, type ResolutionContext, type Seconds, sec, isAliasReference } from "@core/timing/types";
import { TimingManager } from "@core/timing-manager";
import type { Size } from "@layouts/geometry";
import { AssetLoader } from "@loaders/asset-loader";
import { FontLoadParser, type LoadedFontFace } from "@loaders/font-load-parser";
import {
	HexColorSchema,
	ResolvedClipSchema,
	TrackSchema,
	type Clip,
	type Destination,
	type Edit as EditConfig,
	type ResolvedClip,
	type ResolvedEdit,
	type Track
} from "@schemas";
import { matchTimelineFont } from "@shotstack/shotstack-canvas";
import { calculateOverlap } from "@timeline/interaction/interaction-calculations";
import * as pixi from "pixi.js";
import { z } from "zod";

import { CommandQueue } from "./commands/command-queue";
import { CommandNoop, type EditCommand, type CommandContext, type CommandResult } from "./commands/types";
import { EditDocument } from "./edit-document";
import { AssetGenerator, type AssetGeneratorHandler, type AssetGeneratorOptions, type ClipGenerationState } from "./generation/asset-generator";
import type { GenerationSettingsHandler } from "./generation/generation-settings";
import { migrateLegacyGeneratedAsset } from "./generation/legacy-asset-migration";
import type { GenerationAssetType, GenerationModelDefinition } from "./generation/model-catalogue";
import { PlayerReconciler } from "./player-reconciler";
import { resolve as resolveDocument, resolveClip as resolveClipById, type SingleClipContext } from "./resolver";
import { InvalidAssetUrlError, extractClipUrls, extractTrackUrls } from "./url-validation";

/** Internal type for clips with hydrated IDs during edit updates */
type ClipWithId = Clip & { id?: string };

export interface EditOptions {
	html5Prerender?: "on-load" | "on-play";
}

// Strict, so a misspelt option fails like an invalid template instead of being ignored.
const EditOptionsSchema: z.ZodType<EditOptions> = z.strictObject({
	html5Prerender: z.enum(["on-load", "on-play"]).optional()
});

/**
 * A one-step clip move: one frame earlier or later along its track, or one track up (towards the top) or down.
 * @internal
 */
export interface ClipMove {
	kind: "nudge" | "track";
	direction: -1 | 1;
}

// ─── Edit Session Class ───────────────────────────────────────────────────────

export class Edit {
	// ─── Constants ────────────────────────────────────────────────────────────
	private static readonly MAX_HISTORY_SIZE = 100;
	/** @internal */
	public static readonly SEEK_ELAPSED_MARKER = 101 as Milliseconds;

	// ─── Core Configuration ───────────────────────────────────────────────────
	private document: EditDocument;
	private readonly html5Prerender: NonNullable<EditOptions["html5Prerender"]>;
	/** @internal */
	public size: Size;
	private backgroundColor: string;

	// ─── Primary State ────────────────────────────────────────────────────────
	private tracks: Player[][];
	public playbackTime: number;
	public totalDuration: number;
	public isPlaying: boolean;
	private playWallAnchorMs = 0;
	private playTimeAnchorSeconds = 0;

	// ─── Derived State ────────────────────────────────────────────────────────
	private get clips(): Player[] {
		return this.tracks.flat();
	}

	// ─── Services ─────────────────────────────────────────────────────────────
	/** @internal */
	public assetLoader: AssetLoader;
	private internalEvents: EventEmitter<EditEventMap & InternalEventMap>;
	public events: ReadonlyEventEmitter<EditEventMap>;
	private canvas: Canvas | null = null;

	// ─── Subsystems ──────────────────────────────────────────────────────────-
	private timingManager!: TimingManager;
	private lumaMaskController: LumaMaskController;
	private playerReconciler: PlayerReconciler;
	private assetGenerator: AssetGenerator;
	private duckLevels: DuckLevelService;
	/** @internal */
	public generationSettings?: GenerationSettingsHandler;
	private outputSettings!: OutputSettingsManager;
	private selectionManager!: SelectionManager;
	/** @internal */
	protected mergeFieldService: MergeFieldService;

	// ─── Command History ──────────────────────────────────────────────────────
	private commandHistory: EditCommand[] = [];
	private commandIndex: number = -1;
	private commandQueue = new CommandQueue();

	// ─── Internal Bookkeeping ─────────────────────────────────────────────────
	private clipsToDispose = new Set<Player>();
	private clipErrors = new Map<string, { error: string; assetType: string }>();
	private updateErrors = new WeakMap<Player, string>();
	private lastGenerationConfigKey: string | null = null;
	private playerByClipId = new Map<string, Player>();
	private lumaContentRelations = new Map<string, string>();
	private fontMetadata = new Map<string, { baseFamilyName: string; weight: number; italic: boolean; postscriptName?: string }>();
	private isBatchingEvents: boolean = false;
	private isExporting: boolean = false;
	private lastResolved: ResolvedEdit | null = null;
	private soundtrackId: string | null = null;

	/**
	 * Clip removal reaches the generator the way it reaches the reconciler: from resolved state,
	 * once the mutation is committed. Bookkeeping only — emitting from here re-enters the command queue.
	 */
	private readonly onResolvedForGeneration = ({ edit }: { edit: ResolvedEdit }): void => {
		const live = new Set<string>();
		for (const track of edit.timeline.tracks) for (const clip of track.clips) live.add(clip.id);
		this.assetGenerator.abortMissing(live);
	};

	private readonly onResolvedForDucking = ({ edit }: { edit: ResolvedEdit }): void => this.duckLevels.refresh(edit);

	// Clearing the key on deselection lets a re-selected clip announce itself again.
	private emitGenerationConfig = (): void => {
		const clipId = this.getSelectedClipInfo()?.player.clipId ?? null;
		const resolved = clipId ? this.getResolvedClipById(clipId) : null;
		const raw = clipId ? this.getDocumentClipById(clipId) : null;
		if (!clipId || !resolved || !raw || !isAiAsset(resolved.asset)) {
			if (this.lastGenerationConfigKey !== null) {
				this.lastGenerationConfigKey = null;
				this.assetGenerator.describe(null);
			}
			return;
		}

		const asset = resolved.asset as unknown as Record<string, unknown>;
		const type = GENERATION_TYPE[String(asset["type"])];
		const promptValue = asset[promptProperty(resolved.asset)];
		const { options } = asset;
		const config: GenerationConfig = {
			clipId,
			asset,
			type,
			...(typeof asset["model"] === "string" ? { model: asset["model"] } : {}),
			options: typeof options === "object" && options !== null && !Array.isArray(options) ? (options as Record<string, unknown>) : {},
			// The resolver fabricates a placeholder for "auto", so only the raw clip can say the length is unknown.
			length: raw.length === "auto" ? undefined : resolved.length,
			prompt: typeof promptValue === "string" ? promptValue : ""
		};

		const key = JSON.stringify(config);
		if (key === this.lastGenerationConfigKey) return;
		this.lastGenerationConfigKey = key;
		this.assetGenerator.describe(config);
	};

	/**
	 * Create an Edit instance from a template configuration.
	 */
	constructor(template: EditConfig, options: EditOptions = {}) {
		// Validate template eagerly so invalid configs fail at construction time
		parseEditTemplate(template);
		this.html5Prerender = EditOptionsSchema.parse(options).html5Prerender ?? "on-load";

		this.tracks = [];
		this.playbackTime = sec(0);
		this.totalDuration = sec(0);
		this.isPlaying = false;

		this.document = new EditDocument(template);

		const resolution = this.document.getResolution();
		const aspectRatio = this.document.getAspectRatio();
		this.backgroundColor = this.document.getBackground() ?? "#000000";
		this.size = resolution ? calculateSizeFromPreset(resolution, aspectRatio) : this.document.getSize();

		this.assetLoader = new AssetLoader();
		this.internalEvents = new EventEmitter();
		this.events = this.internalEvents;

		this.lumaMaskController = new LumaMaskController(
			() => this.canvas,
			() => this.tracks,
			this.internalEvents,
			lumaClipId => this.getContentClipIdForLuma(lumaClipId)
		);
		this.playerReconciler = new PlayerReconciler(this);
		this.assetGenerator = new AssetGenerator({
			getClipAsset: clipId => this.getResolvedClipById(clipId)?.asset as Record<string, unknown> | undefined,
			applyGeneratedSrc: (clipId, url) => this.applyGeneratedSrc(clipId, url),
			emitStarted: clipId => this.internalEvents.emit(EditEvent.ClipGenerationStarted, { clipId }),
			emitCompleted: clipId => this.internalEvents.emit(EditEvent.ClipGenerationCompleted, { clipId }),
			emitFailed: (clipId, error) => this.internalEvents.emit(EditEvent.ClipGenerationFailed, { clipId, error }),
			emitStatusChanged: clipId => this.internalEvents.emit(InternalEvent.GenerationStatusChanged, { clipId })
		});
		this.mergeFieldService = new MergeFieldService(this.internalEvents);
		this.duckLevels = new DuckLevelService(this.internalEvents);
		this.internalEvents.on(InternalEvent.Resolved, this.onResolvedForDucking);
		this.outputSettings = new OutputSettingsManager(this);
		this.selectionManager = new SelectionManager(this);
		this.timingManager = new TimingManager(this);

		this.setupIntentListeners();
		this.setupGenerationListeners();
	}

	/**
	 * Load the edit session.
	 */
	public async load(): Promise<void> {
		await this.initializeFromDocument();
	}

	/**
	 * Initialize runtime from the document.
	 */
	private async initializeFromDocument(source: string = "load"): Promise<void> {
		const { document, tracks } = this;
		const isCurrent = () => document === this.document && tracks === this.tracks;
		const rawEdit = document.toJSON();

		// 1. Load merge fields into service
		const serializedMergeFields = rawEdit.merge ?? [];
		this.mergeFieldService.loadFromSerialized(serializedMergeFields);

		// 2. Invalidate resolved cache and detect merge field bindings
		this.lastResolved = null;
		const bindingsPerClip = this.detectMergeFieldBindings(serializedMergeFields);

		// 3. Parse raw edit
		const parsedEdit = parseEditTemplate(rawEdit) as EditConfig;

		// 4. Load fonts
		await Promise.all((parsedEdit.timeline.fonts ?? []).map(font => this.loadFont(font.src)));
		if (!isCurrent()) return;

		// 5. Resolve the document
		const resolvedEdit = this.getResolvedEdit();

		// 6. Initialize luma mask controller
		this.lumaMaskController.initialize();

		// 7. Create players
		this.timingManager.loading = true;
		const checks = this.assetLoader.deferredCorsChecks?.slice() ?? [];
		this.assetLoader.deferredCorsChecks = checks;
		try {
			await this.playerReconciler.reconcileInitial(resolvedEdit);
			if (!isCurrent()) return;

			// 8. Set up clip bindings for merge field tracking
			for (const [clipId, bindings] of bindingsPerClip) {
				if (bindings.size > 0) {
					this.document.setClipBindingsForClip(clipId, bindings);
				}
			}

			// 9. Resolve async timing (auto-length for videos, etc.)
			await this.timingManager.resolveAllTiming();
		} finally {
			if (this.assetLoader.deferredCorsChecks === checks) {
				this.assetLoader.deferredCorsChecks = null;
				for (const check of checks) check();
			}
		}
		if (!isCurrent()) return;
		this.timingManager.loading = false;

		// 9.5 Pair each luma with its content once lengths are measured, since pairing goes by time overlap
		this.normalizeLumaAttachments();
		this.resolve();

		// 10. Update total duration
		this.updateTotalDuration();

		// Players built their dips at step 7, before timing resolved, and a Custom or unmeasurable dip never gets a level to rebuild on.
		this.internalEvents.emit(InternalEvent.DuckLevelsChanged, {});

		// 11. Load soundtrack if present
		if (parsedEdit.timeline.soundtrack) {
			this.soundtrackId ??= generateUuid();
			const clip = this.getSoundtrackClip(this.getResolvedEdit());
			if (clip && !this.getPlayerByClipId(clip.id)) {
				const player = this.createPlayerFromAssetType(clip);
				player.layer = this.tracks.length + 1;
				player.clipId = clip.id;
				this.registerPlayerByClipId(clip.id, player);
				await this.addPlayer(this.tracks.length, player);
			}
			if (!isCurrent()) return;
		}

		this.internalEvents.emit(EditEvent.TimelineUpdated, { current: this.getEdit() });
		this.emitEditChanged(source);
	}

	/** @internal */
	public getInternalEvents(): EventEmitter<EditEventMap & InternalEventMap> {
		return this.internalEvents;
	}

	/** @internal */
	public update(deltaTime: number, elapsed: Milliseconds): void {
		for (const clip of this.clips) {
			if (clip.shouldDispose) this.queueDisposeClip(clip);
			try {
				clip.update(deltaTime, elapsed);
				if (this.updateErrors.delete(clip)) {
					const edit = this;
					this.internalEvents.emit(EditEvent.TimelineUpdated, {
						get current() {
							return edit.getEdit();
						}
					});
				}
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error);
				if (this.updateErrors.get(clip) !== errorMessage) {
					this.updateErrors.set(clip, errorMessage);
					const indices = this.findClipIndices(clip);
					if (indices) {
						const assetType = (clip.clipConfiguration.asset as { type?: string })?.type ?? "unknown";
						this.internalEvents.emit(EditEvent.ClipLoadFailed, { ...indices, error: errorMessage, assetType });
					}
				}
			}
		}

		this.disposeClips();

		this.updateLumaMasks();
		this.drawBackdrops();

		if (this.isPlaying) {
			const wallElapsedSeconds = (performance.now() - this.playWallAnchorMs) / 1000;
			this.playbackTime = sec(Math.max(0, Math.min(this.playTimeAnchorSeconds + wallElapsedSeconds, this.totalDuration)));
			if (this.playbackTime === this.totalDuration) this.pause();
		}
	}

	/** @internal */
	public updateLumaMasks(): void {
		this.lumaMaskController.update();
	}

	/** @internal Redraws what each playing adjustment clip covers, lowest first so a clip shows the ones beneath it. */
	public drawBackdrops(): void {
		if (!this.canvas) return;
		for (const player of this.tracks.flat().reverse()) {
			if (player instanceof AdjustmentPlayer && player.isActive()) player.drawBackdrop(this.canvas.application.renderer);
		}
	}

	/** @internal */
	public dispose(): void {
		this.generationSettings = undefined;
		this.clearClips();
		this.internalEvents.off(InternalEvent.Resolved, this.onResolvedForGeneration);
		this.internalEvents.off(InternalEvent.Resolved, this.onResolvedForDucking);
		for (const name of Edit.GenerationConfigTriggers) this.internalEvents.off(name, this.emitGenerationConfig);
		this.assetGenerator.abortAll();
		this.duckLevels.dispose();
		this.lumaMaskController.dispose();
		this.playerReconciler.dispose();
		this.timingManager.dispose();

		for (const cmd of this.commandHistory) cmd.dispose?.();
		this.commandHistory = [];
		this.commandIndex = -1;

		this.lumaContentRelations.clear();

		PlayerFactory.cleanup();
	}

	/* @internal Update canvas visuals after size change (viewport mask, background, zoom). */
	public updateCanvasForSize(): void {
		this.internalEvents.emit(InternalEvent.ViewportSizeChanged, {
			width: this.size.width,
			height: this.size.height,
			backgroundColor: this.backgroundColor
		});
		this.internalEvents.emit(InternalEvent.ViewportNeedsZoomToFit);
	}

	public play(): void {
		this.isPlaying = true;
		this.playWallAnchorMs = performance.now();
		this.playTimeAnchorSeconds = this.playbackTime;
		this.internalEvents.emit(EditEvent.PlaybackPlay);
	}

	public pause(): void {
		this.isPlaying = false;
		this.internalEvents.emit(EditEvent.PlaybackPause);
	}

	public seek(target: number): void {
		this.playbackTime = sec(Math.max(0, Math.min(target, this.totalDuration)));
		this.pause();
		this.update(0, Edit.SEEK_ELAPSED_MARKER);
	}

	public stop(): void {
		this.seek(sec(0));
	}

	/**
	 * Reload the edit with a new configuration (hot-reload).
	 */
	public async loadEdit(edit: EditConfig): Promise<void> {
		// Validate the incoming config before any mutations
		parseEditTemplate(edit);

		// Stop playback before mutating — prevents audio bleed from old players
		this.pause();

		if (this.tracks.length > 0 && !this.timingManager.loading && !this.hasStructuralChanges(edit)) {
			this.lastResolved = null;

			// Clone so preserveClipIdsForGranularUpdate doesn't mutate the caller's object
			const cloned = structuredClone(edit);
			this.preserveClipIdsForGranularUpdate(cloned);

			const oldTracks = this.document.getTracks();
			const oldOutput = this.document.getOutput();

			this.document = new EditDocument(cloned);
			this.isBatchingEvents = true;
			await this.applyGranularChanges(cloned, oldTracks, oldOutput);
			this.updateTotalDuration();
			this.isBatchingEvents = false;
			this.emitEditChanged("loadEdit:granular");
			return;
		}

		// Save state for rollback — if initialization fails after mutation,
		// we restore so the session remains usable for a retry
		const prevDocument = this.document;
		const prevLastResolved = this.lastResolved;
		const prevSize = this.size;
		const prevBackgroundColor = this.backgroundColor;

		try {
			this.lastResolved = null;
			this.document = new EditDocument(edit);

			const resolution = this.document.getResolution();
			const aspectRatio = this.document.getAspectRatio();
			this.size = resolution ? calculateSizeFromPreset(resolution, aspectRatio) : this.document.getSize();
			this.backgroundColor = this.document.getBackground() ?? "#000000";

			this.internalEvents.emit(InternalEvent.ViewportSizeChanged, {
				width: this.size.width,
				height: this.size.height,
				backgroundColor: this.backgroundColor
			});
			this.internalEvents.emit(InternalEvent.ViewportNeedsZoomToFit);
			this.clearClips();
			this.assetGenerator.abortAll();

			await this.initializeFromDocument("loadEdit");
		} catch (error) {
			this.document = prevDocument;
			this.lastResolved = prevLastResolved;
			this.size = prevSize;
			this.backgroundColor = prevBackgroundColor;
			throw error;
		}
	}

	/** @internal */
	public getSoundtrackPlayer(): Player | null {
		return this.soundtrackId ? this.getPlayerByClipId(this.soundtrackId) : null;
	}

	/** @internal The soundtrack is played on a separate track outside the editable tracks. */
	public getSoundtrackClip(resolved: ResolvedEdit): ResolvedClip | null {
		const { soundtrack, tracks } = resolved.timeline;
		if (!this.soundtrackId || !soundtrack) return null;

		const duration = tracks.reduce((end, track) => track.clips.reduce((max, clip) => Math.max(max, clip.start + clip.length), end), 0);
		return {
			id: this.soundtrackId,
			asset: {
				type: "audio",
				src: soundtrack.src,
				effect: soundtrack.effect,
				volume: soundtrack.volume ?? 1
			},
			fit: "crop",
			start: sec(0),
			length: sec(duration)
		};
	}
	/**
	 * Serialise the current edit to plain JSON.
	 */
	public getEdit(options?: { includeIds?: boolean }): EditConfig {
		const doc = this.document.toJSON(options);
		const mergeFields = this.mergeFieldService.toSerializedArray();
		if (mergeFields.length > 0) doc.merge = mergeFields;
		return doc;
	}

	// ─── ID-Based Clip Mutations (public passthroughs) ─────────────────────────

	/**
	 * Look up a clip by its stable ID.
	 * @returns A copy of the clip, or null if no clip with that ID exists. Mutating the
	 * returned object has no effect on the edit — use `updateClipById` to make changes.
	 */
	public getClipById(clipId: string): Clip | null {
		const clip = this.document.getClipById(clipId)?.clip;
		return clip ? structuredClone(clip) : null;
	}

	/**
	 * Register the handler that turns a prompt-bearing clip into a generated asset.
	 *
	 * The SDK owns the pending, generating and failed states and writes the returned
	 * URL back to the clip; the host owns how generation happens and what a failure
	 * message says. Without a handler, no generate affordance is shown.
	 */
	public registerAssetGenerator(handler: AssetGeneratorHandler, options?: AssetGeneratorOptions): void {
		this.assetGenerator.register(handler, options);
		this.internalEvents.emit(InternalEvent.AssetGeneratorChanged);
	}

	/** @internal */
	public registerGenerationStatus(provider: GenerationStatusProvider): () => void {
		const unregister = this.assetGenerator.registerStatus(provider);
		this.lastGenerationConfigKey = null;
		this.emitGenerationConfig();
		return unregister;
	}

	/** @internal */
	public getGenerationStatus(clipId: string): GenerationStatus | undefined {
		return this.assetGenerator.getStatus(clipId);
	}

	/** @internal */
	public registerGenerationSettings(handler: GenerationSettingsHandler): () => void {
		const callback: GenerationSettingsHandler = request => handler(request);
		this.generationSettings = callback;
		this.internalEvents.emit(InternalEvent.AssetGeneratorChanged);
		return () => {
			if (this.generationSettings !== callback) return;
			this.generationSettings = undefined;
			this.internalEvents.emit(InternalEvent.AssetGeneratorChanged);
		};
	}

	/** @internal */
	public hasAssetGenerator(): boolean {
		return this.assetGenerator.hasHandler();
	}

	/** @internal */
	public getGenerationModels(type: GenerationAssetType): readonly GenerationModelDefinition[] | undefined {
		return this.assetGenerator.getModels(type)?.filter(model => this.generationSettings || !model.unsupported.some(option => option.required));
	}

	/**
	 * Generate the asset for a prompt-bearing clip and write the result to it.
	 *
	 * Rejects only when no generator is registered or the clip has nothing to generate from.
	 * A generation failure resolves and surfaces as a `clip:generationFailed` event. Removing
	 * the clip, reloading the edit or disposing it resolves writing nothing, and no completed
	 * or failed event follows the `clip:generationStarted` already emitted. A second call while
	 * one is in flight for the same clip is ignored.
	 */
	public generateClip(clipId: string): Promise<void> {
		return this.assetGenerator.generate(clipId);
	}

	private async applyGeneratedSrc(clipId: string, url: string): Promise<void> {
		const found = this.document.getClipById(clipId);
		if (!found) return;
		const initialConfig = structuredClone(found.clip) as ResolvedClip;
		const migration = migrateLegacyGeneratedAsset(initialConfig.asset, url);
		const finalConfig = {
			...initialConfig,
			asset: migration?.asset ?? { ...initialConfig.asset, src: url }
		} as ResolvedClip;
		const validated = safeParseClipTemplate(finalConfig, token => this.resolveMergeFields(token), ResolvedClipSchema);
		if (!validated.success) throw validated.error;
		const command = new SetUpdatedClipCommand(initialConfig, finalConfig, {
			trackIndex: found.trackIndex,
			clipIndex: found.clipIndex,
			bindingPathMoves: migration?.bindingPathMoves
		});
		const result = await this.executeCommand(command);
		if (result.status !== "success") throw new Error(result.message ?? "Could not apply the generated asset");
	}

	/** Counts html5 clips only: failed ones, and an on-play edit's before it plays, are left out of `pending` and `total`. */
	public getPendingCaptures(): PendingCaptures {
		return countPendingCaptures(this.clips);
	}

	/**
	 * A preparing html5 clip's bake progress, from 0 to 1, or null when the clip isn't preparing.
	 * @internal
	 */
	public getClipCaptureProgress(clipId: string): number | null {
		return captureProgressOf(this.getPlayerByClipId(clipId));
	}

	/**
	 * Whether a playing html5 clip is showing a held frame, a late still or nothing.
	 * @internal
	 */
	public isPlaybackBuffering(): boolean {
		return this.clips.some(player => player.isPlaybackBuffering());
	}

	/**
	 * Transient generation state for a clip, or undefined when idle. Not part of the
	 * edit: never saved, never undone, cleared on reload.
	 * @internal
	 */
	public getClipGenerationState(clipId: string): ClipGenerationState | undefined {
		return this.assetGenerator.getState(clipId);
	}

	/**
	 * Look up the (trackIndex, clipIndex) position of a clip by its stable ID.
	 */
	public getClipPositionById(clipId: string): { trackIndex: number; clipIndex: number } | null {
		const found = this.document.getClipById(clipId);
		if (!found) return null;
		return { trackIndex: found.trackIndex, clipIndex: found.clipIndex };
	}

	/**
	 * Patch fields on a clip identified by stable ID.
	 *
	 * Resolves with the command outcome: `success` when the clip was updated, or `noop`
	 * (with a `message`) when no clip matches `clipId`.
	 */
	public updateClipById(clipId: string, updates: Partial<Clip>): Promise<CommandResult> {
		const found = this.document.getClipById(clipId);
		if (!found) {
			console.warn(`updateClipById: no clip with id ${clipId}`);
			return Promise.resolve(CommandNoop(`No clip with id ${clipId}`));
		}
		return this.updateClip(found.trackIndex, found.clipIndex, updates);
	}

	/**
	 * Remove a clip identified by stable ID.
	 *
	 * Resolves with the command outcome: `success` when the clip was removed, or `noop`
	 * (with a `message`) when no clip matches `clipId` or the deletion was refused —
	 * the timeline always keeps at least one clip.
	 */
	public deleteClipById(clipId: string): Promise<CommandResult> {
		const found = this.document.getClipById(clipId);
		if (!found) {
			console.warn(`deleteClipById: no clip with id ${clipId}`);
			return Promise.resolve(CommandNoop(`No clip with id ${clipId}`));
		}
		return this.deleteClip(found.trackIndex, found.clipIndex);
	}

	/**
	 * Move a clip identified by stable ID to a different track and/or start time.
	 *
	 * Resolves with the command outcome: `success` when the clip was moved, or `noop`
	 * (with a `message`) when no clip matches `clipId`.
	 */
	public moveClipById(clipId: string, toTrackIndex: number, newStart?: Seconds): Promise<CommandResult> {
		const found = this.document.getClipById(clipId);
		if (!found) {
			console.warn(`moveClipById: no clip with id ${clipId}`);
			return Promise.resolve(CommandNoop(`No clip with id ${clipId}`));
		}
		const currentStart = found.clip.start;
		const start = newStart ?? (typeof currentStart === "number" ? (currentStart as Seconds) : null);
		if (start === null) {
			return Promise.reject(
				new Error(
					`moveClipById: clip ${clipId} has a smart-clip start ("${currentStart}"). Pass newStart explicitly or resolve start to a number first.`
				)
			);
		}
		const command = new MoveClipCommand(found.trackIndex, found.clipIndex, toTrackIndex, start);
		return this.executeCommand(command);
	}

	/**
	 * Validates an edit configuration.
	 * @internal
	 */
	public validateEdit(edit: unknown): { valid: boolean; errors: Array<{ path: string; message: string }> } {
		const result = safeParseEditTemplate(edit);
		if (result.success) return { valid: true, errors: [] };
		return {
			valid: false,
			errors: result.error.issues.map(issue => ({
				path: issue.path.join("."),
				message: issue.message
			}))
		};
	}

	/**
	 * @internal Get the resolved edit state.
	 */
	public getResolvedEdit(): ResolvedEdit {
		if (!this.lastResolved) {
			this.lastResolved = resolveDocument(this.document, {
				mergeFields: this.mergeFieldService,
				mediaDurations: this.timingManager.mediaDurations
			});
		}
		return this.lastResolved;
	}

	/** @internal */
	public getDuckLevels(): DuckLevelService {
		return this.duckLevels;
	}

	/**
	 * Get a specific clip from the resolved edit.
	 * @internal
	 */
	public getResolvedClip(trackIdx: number, clipIdx: number): ResolvedClip | null {
		const resolved = this.getResolvedEdit();
		return resolved?.timeline?.tracks?.[trackIdx]?.clips?.[clipIdx] ?? null;
	}

	/**
	 * Get a resolved clip by its stable ID.
	 * @internal
	 */
	public getResolvedClipById(clipId: string): ResolvedClip | null {
		const resolved = this.getResolvedEdit();
		for (const track of resolved.timeline.tracks) {
			for (const clip of track.clips) {
				if (clip.id === clipId) return clip;
			}
		}
		return null;
	}

	/**
	 * Get the stable clip ID for a clip at a given position.
	 * @internal
	 */
	public getClipId(trackIdx: number, clipIdx: number): string | null {
		return this.document?.getClipId(trackIdx, clipIdx) ?? null;
	}

	/**
	 * Get the raw document clip at a given position.
	 * @internal
	 */
	public getDocumentClip(trackIdx: number, clipIdx: number): Clip | null {
		return this.document?.getClip(trackIdx, clipIdx) ?? null;
	}

	/**
	 * Get the pure document layer.
	 * @internal
	 */
	public getDocument(): EditDocument | null {
		return this.document;
	}

	/** @internal Resolve the document to a ResolvedEdit and emit the Resolved event.
	 */
	public resolve(): ResolvedEdit {
		this.lastResolved = resolveDocument(this.document, {
			mergeFields: this.mergeFieldService,
			mediaDurations: this.timingManager.mediaDurations
		});

		// Emit event for components to react
		this.internalEvents.emit(InternalEvent.Resolved, { edit: this.lastResolved });

		return this.lastResolved;
	}

	/** @internal Resolve a single clip and update its player. */
	public resolveClip(clipId: string): boolean {
		const player = this.getPlayerByClipId(clipId);
		if (!player) {
			return false;
		}

		// Check if this clip has an alias that others might depend on
		// If so, fall back to full resolution to update all alias dependents
		const docClip = this.document.getClipById(clipId);
		if (docClip?.clip.alias) {
			this.resolve();
			return true;
		}

		// Check if this clip references an alias (in start or length)
		// Single-clip resolution doesn't have the resolved alias values map,
		// so we need to fall back to full resolution for alias references
		const clip = docClip?.clip;
		if (clip && (isAliasReference(clip.start) || isAliasReference(clip.length))) {
			this.resolve();
			return true;
		}

		const trackIndex = player.layer - 1;
		const track = this.tracks[trackIndex];
		const clipIndex = track ? track.indexOf(player) : -1;

		if (clipIndex < 0) {
			return false;
		}

		// Get previous clip's end time (for "auto" start resolution)
		const previousPlayer = clipIndex > 0 ? track[clipIndex - 1] : null;
		const previousClipEnd = previousPlayer ? previousPlayer.getEnd() : sec(0);

		// Build single-clip context
		const context: SingleClipContext = {
			mergeFields: this.mergeFieldService,
			mediaDurations: this.timingManager.mediaDurations,
			previousClipEnd,
			cachedTimelineEnd: this.timingManager.getTimelineEnd()
		};

		// Resolve just this one clip
		const result = resolveClipById(this.document, clipId, context);
		if (!result) {
			return false;
		}

		// Update lastResolved cache with the newly resolved clip (keeps cache in sync)
		if (this.lastResolved) {
			const cachedTrack = this.lastResolved.timeline.tracks[result.trackIndex];
			if (cachedTrack && cachedTrack.clips[result.clipIndex]) {
				cachedTrack.clips[result.clipIndex] = result.resolved;
			}
			// This path skips Resolved, but a resized bed still changes the windows its dips are measured over.
			this.duckLevels.refresh(this.lastResolved);
		}

		// Update the player via the reconciler's single-player update
		const previousEnd = player.getEnd();
		const updated = this.playerReconciler.updateSinglePlayer(player, result.resolved, result.trackIndex, result.clipIndex);
		if (player.getEnd() !== previousEnd && this.getSoundtrackPlayer()) this.updateTotalDuration();

		return updated !== false;
	}

	public async addClip(trackIdx: number, clip: Clip): Promise<CommandResult> {
		const validated = safeParseClipTemplate(clip, token => this.resolveMergeFields(token));
		if (!validated.success) throw validated.error;
		await this.preflightAssetUrls(extractClipUrls(clip));
		// Cast to ResolvedClip - the Player and timing resolver handle "auto"/"end" at runtime
		const command = new AddClipCommand(trackIdx, clip as unknown as ResolvedClip);
		return this.executeCommand(command);
	}

	public addSvgClip(svgMarkup: string, opts: { trackIndex?: number; start?: Seconds; length?: Seconds } = {}): Promise<void> {
		const sanitised = sanitiseSvg(svgMarkup);
		const { width, height } = parseSvgIntrinsicSize(sanitised);
		const preferredTrackIdx = opts.trackIndex ?? this.selectionManager.getSelectedClipInfo()?.trackIndex ?? 0;

		const clip: Clip = {
			asset: { type: "svg", src: sanitised },
			start: opts.start ?? (this.playbackTime as Seconds),
			length: opts.length ?? sec(5),
			fit: "contain",
			...(width !== undefined ? { width } : {}),
			...(height !== undefined ? { height } : {})
		};

		return insertClipWithOverlapPolicy(this, preferredTrackIdx, clip);
	}

	/** Add a clip to the timeline from a Clip object or JSON string. */
	public addClipFromJson(clipOrJson: Clip | string, opts: { trackIndex?: number; start?: Seconds; length?: Seconds } = {}): Promise<void> {
		const parsed = typeof clipOrJson === "string" ? tryParseClipJson(clipOrJson) : (structuredClone(clipOrJson) as Clip);
		if (!parsed) {
			return Promise.reject(new Error("addClipFromJson: invalid clip JSON or schema validation failed"));
		}

		remintPastedClipIdentity(parsed as { id?: string; alias?: string });
		pruneMissingDuckReferences(parsed, documentAliasNames(this.document));

		const asset = parsed.asset as { type?: string; src?: string } | undefined;
		if (asset?.type === "svg" && typeof asset.src === "string") {
			asset.src = sanitiseSvg(asset.src);
		}

		if (opts.start !== undefined) parsed.start = opts.start;
		if (opts.length !== undefined) parsed.length = opts.length;

		const preferredTrackIdx = opts.trackIndex ?? this.selectionManager.getSelectedClipInfo()?.trackIndex ?? 0;
		return insertClipWithOverlapPolicy(this, preferredTrackIdx, parsed);
	}

	/** Paste one or more Track JSONs onto the timeline as new top tracks. */
	public async addTracksFromJson(tracksOrJson: Track[] | Track | string, opts: { start?: Seconds } = {}): Promise<void> {
		let tracks: Track[];
		if (typeof tracksOrJson === "string") {
			const parsed = tryParseTracksJson(tracksOrJson);
			if (!parsed) throw new Error("addTracksFromJson: invalid tracks JSON or schema validation failed");
			tracks = parsed;
		} else if (Array.isArray(tracksOrJson)) {
			tracks = tracksOrJson;
		} else {
			tracks = [tracksOrJson];
		}

		if (tracks.length === 0) throw new Error("addTracksFromJson: no tracks to paste");

		let minStart = Infinity;
		for (const track of tracks) {
			this.validateTrack(track);
			for (const clip of track.clips) {
				const s = typeof clip.start === "number" ? clip.start : 0;
				if (s < minStart) minStart = s;
			}
		}
		if (!Number.isFinite(minStart)) minStart = 0;

		const anchor = (opts.start ?? this.playbackTime) as number;
		const offset = anchor - minStart;

		const knownAliases = documentAliasNames(this.document);
		const prepared: Track[] = tracks.map(track => ({
			...track,
			clips: track.clips.map(clip => {
				const cloned = structuredClone(clip) as Clip;
				remintPastedClipIdentity(cloned as { id?: string; alias?: string });
				pruneMissingDuckReferences(cloned, knownAliases);
				const asset = cloned.asset as { type?: string; src?: string } | undefined;
				if (asset?.type === "svg" && typeof asset.src === "string") {
					asset.src = sanitiseSvg(asset.src);
				}
				const original = typeof cloned.start === "number" ? cloned.start : 0;
				cloned.start = (original + offset) as Seconds;
				return cloned;
			})
		}));

		await this.executeCommand(new AddTracksCommand(0, prepared));
	}

	public getClip(trackIdx: number, clipIdx: number): Clip | null {
		// Return from Player array for position-based ordering (matches Player behavior)
		// Cast to Clip since clipConfiguration is ResolvedClip internally but compatible at runtime
		const track = this.tracks[trackIdx];
		if (!track || clipIdx < 0 || clipIdx >= track.length) return null;
		// Copy so callers can't mutate (or freeze) live player state through the return value
		return structuredClone(track[clipIdx].clipConfiguration) as unknown as Clip;
	}

	/**
	 * Get the error state for a clip that failed to load.
	 * @internal
	 */
	public getClipError(trackIdx: number, clipIdx: number): { error: string; assetType: string } | null {
		const player = this.getPlayerClip(trackIdx, clipIdx);
		if (player?.loadError) {
			return { error: player.loadError, assetType: (player.clipConfiguration.asset as { type?: string })?.type ?? "unknown" };
		}
		const updateError = player && this.updateErrors.get(player);
		if (updateError) {
			return { error: updateError, assetType: (player.clipConfiguration.asset as { type?: string })?.type ?? "unknown" };
		}
		const recorded = this.clipErrors.get(`${trackIdx}-${clipIdx}`);
		if (recorded) return recorded;
		const asset = this.getResolvedClip(trackIdx, clipIdx)?.asset;
		if (!asset || !("src" in asset) || typeof asset.src !== "string") return null;
		const url = toLoadUrl(asset.src);
		const clipId = this.getClipId(trackIdx, clipIdx);
		const key = asset.type === "video" && clipId ? `${clipId}:${url}` : url;
		const info = this.assetLoader.loadTracker.registry[key];
		return info?.status === "failed" ? { error: info.error ?? `Invalid source '${asset.src}'.`, assetType: asset.type } : null;
	}

	/**
	 * Clear the error for a deleted clip and shift indices for remaining errors.
	 */
	private clearClipErrorAndShift(trackIdx: number, clipIdx: number): void {
		// Remove the error for the deleted clip
		this.clipErrors.delete(`${trackIdx}-${clipIdx}`);

		// Shift errors for clips after the deleted one (their indices decrease by 1)
		const keysToUpdate: Array<{ oldKey: string; newKey: string; value: { error: string; assetType: string } }> = [];

		for (const [key, value] of this.clipErrors) {
			const [t, c] = key.split("-").map(Number);
			if (t === trackIdx && c > clipIdx) {
				keysToUpdate.push({ oldKey: key, newKey: `${t}-${c - 1}`, value });
			}
		}

		for (const { oldKey, newKey, value } of keysToUpdate) {
			this.clipErrors.delete(oldKey);
			this.clipErrors.set(newKey, value);
		}
	}

	/** @internal */
	public getPlayerClip(trackIdx: number, clipIdx: number): Player | null {
		const track = this.tracks[trackIdx];
		if (!track || clipIdx < 0 || clipIdx >= track.length) return null;
		return track[clipIdx];
	}

	/**
	 * Get a Player by its stable clip ID.
	 * @internal
	 */
	public getPlayerByClipId(clipId: string): Player | null {
		return this.playerByClipId.get(clipId) ?? null;
	}

	/**
	 * Get the document clip by its stable ID.
	 * @internal
	 */
	public getDocumentClipById(clipId: string): Clip | null {
		return this.document?.getClipById(clipId)?.clip ?? null;
	}

	/**
	 * Register a Player by its clip ID.
	 * @internal Used by PlayerReconciler
	 */
	public registerPlayerByClipId(clipId: string, player: Player): void {
		this.playerByClipId.set(clipId, player);
	}

	/**
	 * Unregister a Player by its clip ID.
	 * @internal Used by PlayerReconciler
	 */
	public unregisterPlayerByClipId(clipId: string): void {
		this.playerByClipId.delete(clipId);
	}

	/**
	 * Get the Player ID map for iteration.
	 * @internal Used by PlayerReconciler
	 */
	public getPlayerMap(): Map<string, Player> {
		return this.playerByClipId;
	}

	/**
	 * Add a Player to the tracks array at the specified index.
	 * @internal Used by PlayerReconciler
	 */
	public addPlayerToTracksArray(trackIndex: number, player: Player): void {
		while (this.tracks.length <= trackIndex) {
			this.tracks.push([]);
		}
		this.tracks[trackIndex].push(player);
	}

	/**
	 * Move a Player between tracks (both container and array).
	 * @internal Used by PlayerReconciler
	 */
	public movePlayerBetweenTracks(player: Player, fromTrackIndex: number, toTrackIndex: number): void {
		// Remove from old track array
		const fromTrack = this.tracks[fromTrackIndex];
		if (fromTrack) {
			const idx = fromTrack.indexOf(player);
			if (idx !== -1) {
				fromTrack.splice(idx, 1);
			}
		}

		// Add to new track array
		while (this.tracks.length <= toTrackIndex) {
			this.tracks.push([]);
		}
		this.tracks[toTrackIndex].push(player);

		// Move PIXI container
		this.movePlayerToTrackContainer(player, fromTrackIndex, toTrackIndex);
	}

	/**
	 * Queue a Player for disposal.
	 * @internal Used by PlayerReconciler
	 */
	public queuePlayerForDisposal(player: Player): void {
		this.queueDisposeClip(player);
		this.disposeClips();
	}

	/**
	 * Ensure a track exists at the given index.
	 * @internal Used by PlayerReconciler for track syncing
	 */
	public ensureTrackExists(trackIndex: number): void {
		while (this.tracks.length <= trackIndex) {
			this.tracks.push([]);
		}
	}

	/**
	 * Remove an empty track at the given index.
	 * @internal Used by PlayerReconciler for track syncing
	 */
	public removeEmptyTrack(trackIndex: number): void {
		if (trackIndex < 0 || trackIndex >= this.tracks.length) return;

		// Only remove if track is empty
		const track = this.tracks[trackIndex];
		if (track && track.length > 0) {
			console.warn(`Cannot remove non-empty track ${trackIndex}`);
			return;
		}

		// Remove from tracks array
		this.tracks.splice(trackIndex, 1);

		this.internalEvents.emit(InternalEvent.TrackContainerRemoved, { trackIndex });

		// Update layer numbers for all players in tracks above the removed one
		for (let i = trackIndex; i < this.tracks.length; i += 1) {
			for (const player of this.tracks[i]) {
				player.layer = i + 1;
			}
		}
	}

	/**
	 * Get the exportable asset for a clip, preserving merge field templates.
	 * @internal
	 */
	public getOriginalAsset(trackIndex: number, clipIndex: number): unknown | undefined {
		const player = this.getPlayerClip(trackIndex, clipIndex);
		if (!player) return undefined;

		const clip = player.getExportableClip();
		if (!clip) return undefined;

		// Restore merge field placeholders from document bindings
		const { clipId } = player;
		if (clipId && this.document) {
			const bindings = this.document.getClipBindings(clipId);
			if (bindings) {
				for (const [path, { placeholder }] of bindings) {
					// Only restore if path is within asset
					if (path.startsWith("asset.")) {
						const assetPath = path.slice(6); // Remove "asset." prefix
						setNestedValue(clip.asset as Record<string, unknown>, assetPath, placeholder);
					}
				}
			}
		}

		return clip.asset;
	}

	/**
	 * Whether the clip at `(trackIdx, clipIdx)` can be deleted.
	 */
	public canDeleteClip(trackIdx: number, clipIdx: number): boolean {
		if (this.document.getClipCount() <= 1) return false;
		return this.document.getClip(trackIdx, clipIdx) !== null;
	}

	/**
	 * Delete the clip at `(trackIdx, clipIdx)`, along with every luma matte attached to it.
	 *
	 * Resolves with the command outcome for the requested clip: `success` when it was
	 * removed, or `noop` (with a `message`) when there is no clip at that position or the
	 * deletion was refused — the timeline always keeps at least one clip.
	 */
	public async deleteClip(trackIdx: number, clipIdx: number): Promise<CommandResult> {
		const track = this.tracks[trackIdx];
		if (!track) return CommandNoop(`No track at index ${trackIdx}`);

		// Get the clip being deleted
		const clipToDelete = track[clipIdx];
		if (!clipToDelete) return CommandNoop(`No clip at track ${trackIdx}, index ${clipIdx}`);

		const lumas = this.getLumasForClip(clipToDelete);
		// Refuse atomically up front: once the lumas are gone the content deletion below
		// would hit the last-clip rule, and a refusal must not half-apply by deleting them
		if (lumas.length > 0 && this.document.getClipCount() <= lumas.length + 1) {
			return CommandNoop("Cannot delete the last clip");
		}

		// Each deletion shifts the clips after it, so every one looks its clip up
		for (const luma of lumas) {
			const at = this.findClipIndices(luma);
			if (at) await this.executeCommand(new DeleteClipCommand(at.trackIndex, at.clipIndex));
		}
		return this.executeCommand(new DeleteClipCommand(trackIdx, this.findClipIndices(clipToDelete)?.clipIndex ?? clipIdx));
	}

	/**
	 * Split the clip at `(trackIdx, clipIdx)` in two at `time`, in timeline seconds (the playhead by
	 * default). Each half keeps the luma mattes that play over it, and one undo reverses the whole split.
	 *
	 * Resolves with the command outcome: `success` when the clip was split, or `noop` (with a `message`
	 * saying why) when it can't be split there.
	 */
	public splitClip(trackIdx: number, clipIdx: number, time: number = this.playbackTime): Promise<CommandResult> {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		if (!clipId) return Promise.resolve(CommandNoop(`No clip at track ${trackIdx}, index ${clipIdx}`));
		return this.executeCommand(new SplitClipCommand(clipId, sec(time)));
	}

	/**
	 * Whether the clip at `(trackIdx, clipIdx)` can be split at `time` (the playhead by default).
	 */
	public canSplitClip(trackIdx: number, clipIdx: number, time: number = this.playbackTime): boolean {
		return this.getSplitRefusal(trackIdx, clipIdx, time) === null;
	}

	/**
	 * Why the clip can't be split at `time`, or null when it can.
	 * @internal
	 */
	public getSplitRefusal(trackIdx: number, clipIdx: number, time: number = this.playbackTime): string | null {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		const input = clipId ? readSplitInput(this.createCommandContext(), clipId, sec(time)) : null;
		if (!input) return `No clip at track ${trackIdx}, index ${clipIdx}`;
		const plan = planSplit(input);
		return "refused" in plan ? plan.refused : null;
	}

	/**
	 * @internal Trim the start or end of the clip at `(trackIdx, clipIdx)` to the playhead, along with its
	 * attached luma mattes, as one undo step.
	 *
	 * Resolves with the command outcome: `success` when the clip was trimmed, or `noop` (with a `message`
	 * saying why) when the playhead isn't inside the clip or its timing is linked to an alias or merge field.
	 * `time` is the timeline time to trim to, the playhead by default.
	 */
	public trimClipToPlayhead(trackIdx: number, clipIdx: number, edge: "start" | "end", time: number = this.playbackTime): Promise<CommandResult> {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		if (!clipId) return Promise.resolve(CommandNoop(`No clip at track ${trackIdx}, index ${clipIdx}`));

		const playhead = sec(time);
		// Planned when the operation reaches the front of the queue, so a repeated call sees the clip the first one left
		return this.commandQueue.enqueue(async () => {
			const plan = this.planTrimToPlayhead(clipId, edge, playhead);
			if ("refused" in plan) return CommandNoop(plan.refused);

			const result = await Promise.resolve(plan.command.execute(this.createCommandContext()));
			this.handleCommandResult(plan.command, result);
			return result;
		});
	}

	/**
	 * Why `trimClipToPlayhead` would refuse at `time` (the playhead by default), or null when it wouldn't.
	 * @internal
	 */
	public getTrimRefusal(trackIdx: number, clipIdx: number, edge: "start" | "end", time: number = this.playbackTime): string | null {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		if (!clipId) return `No clip at track ${trackIdx}, index ${clipIdx}`;
		const plan = this.planTrimToPlayhead(clipId, edge, sec(time));
		return "refused" in plan ? plan.refused : null;
	}

	private planTrimToPlayhead(clipId: string, edge: "start" | "end", playhead: Seconds): { command: EditCommand } | { refused: string } {
		const found = this.document.getClipById(clipId);
		const player = this.getPlayerByClipId(clipId);
		if (!found || !player) return { refused: `No clip with id ${clipId}` };

		const linked = [player, ...this.getLumasForClip(player)].some(clip => clip.clipId && this.hasLinkedTiming(clip.clipId));
		if (linked) return { refused: "This clip's timing is linked, so it can't be trimmed" };

		const start = player.getStart();
		if (!isInsideClip(start, player.getLength(), playhead, 1 / this.getOutputFps())) return { refused: "Move the playhead inside the clip" };

		if (edge === "end") return { command: new TrimClipEndCommand([clipId], sec(playhead - start)) };

		const target = { trackIndex: found.trackIndex, clipIndex: found.clipIndex, trim: player.getStartTrim(playhead - start)?.trim };
		return { command: new TrimClipStartCommand([target], playhead, sec(start + player.getLength() - playhead), clipId) };
	}

	private hasLinkedTiming(clipId: string): boolean {
		const clip = this.document.getClipById(clipId)?.clip;
		return (
			!clip || isAliasReference(clip.start) || isAliasReference(clip.length) || TIMING_PATHS.some(path => this.document.getClipBinding(clipId, path))
		);
	}

	/**
	 * Why the clip can't make `move`, or null when it can.
	 * @internal
	 */
	public getMoveRefusal(trackIdx: number, clipIdx: number, move: ClipMove): string | null {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		if (!clipId) return `No clip at track ${trackIdx}, index ${clipIdx}`;
		const plan = this.planClipMove(clipId, move);
		return "refused" in plan ? plan.refused : null;
	}

	/**
	 * @internal Move the clip at `(trackIdx, clipIdx)` one frame along its track or one track up or down, with its attached luma
	 * mattes, as one undo step. A matte moves with the clip it masks. What was selected stays selected.
	 *
	 * Resolves with the command outcome: `success` when the clip moved, or `noop` (with a `message` saying why) when it can't.
	 */
	public moveClipWithMatte(trackIdx: number, clipIdx: number, move: ClipMove): Promise<CommandResult> {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		if (!clipId) return Promise.resolve(CommandNoop(`No clip at track ${trackIdx}, index ${clipIdx}`));

		// Planned when the operation reaches the front of the queue, so a repeated call sees the clip the first one left
		return this.commandQueue.enqueue(async () => {
			const plan = this.planClipMove(clipId, move);
			if ("refused" in plan) return CommandNoop(plan.refused);

			const result = await Promise.resolve(plan.command.execute(this.createCommandContext()));
			this.handleCommandResult(plan.command, result);
			return result;
		});
	}

	private planClipMove(clipId: string, { kind, direction }: ClipMove): { command: EditCommand } | { refused: string } {
		const found = this.document.getClipById(clipId);
		const selected = this.getPlayerByClipId(clipId);
		if (!found || !selected) return { refused: `No clip with id ${clipId}` };

		// A matte moves with the clip it masks: moved alone, it would snap back to that clip on the next load
		const track = this.tracks[found.trackIndex];
		const relatedId = (lumaClipId: string) => this.getContentClipIdForLuma(lumaClipId);
		const masked = selected.playerType === PlayerType.Luma ? findContentForLuma(track, selected, relatedId) : null;
		const player = masked ?? selected;
		const lumas = this.getLumasForClip(player);
		// A nudge carries the auto starts behind the clip, so their mattes move by the same distance
		const isLuma = player.playerType === PlayerType.Luma;
		const sameKind = track.filter(other => (other.playerType === PlayerType.Luma) === isLuma);
		const followers: Player[] = [];
		if (kind === "nudge") {
			for (const next of sameKind.slice(sameKind.indexOf(player) + 1)) {
				if (!next.clipId || this.document.getClipById(next.clipId)?.clip.start !== "auto") break;
				followers.push(next);
			}
		}
		const mattes = [...lumas, ...followers.flatMap(follower => this.getLumasForClip(follower))];
		// A move rewrites start, so a start that is smart, an alias or bound to a merge field can't be kept
		const fixed = [player, ...mattes].some(clip => {
			const start = clip.clipId ? this.document.getClipById(clip.clipId)?.clip.start : undefined;
			return !clip.clipId || typeof start !== "number" || this.document.getClipBinding(clip.clipId, "start") !== undefined;
		});
		if (fixed) return { refused: "This clip's timing is linked, so it can't be moved" };

		const start = player.getStart();
		// The mattes move by the clip's distance, so the earliest of the starts is the one that reaches zero first
		const earliest = Math.min(start, ...lumas.map(luma => luma.getStart()));
		let toTrack = found.trackIndex;
		let newStart: number = start;
		if (kind === "nudge") {
			if (direction < 0 && earliest <= TIME_EPSILON) return { refused: "This clip is already at the start" };
			const fps = this.getOutputFps();
			const frames = Math.round(start * fps);
			// Stepping a frame length from a frame boundary would add its rounding error to every nudge
			const stepped = Math.abs(start - frames / fps) <= TIME_EPSILON ? (frames + direction) / fps : start + direction / fps;
			newStart = Math.round((direction < 0 ? Math.max(stepped, start - earliest) : stepped) * 1e6) / 1e6;
		} else {
			toTrack += direction;
			if (toTrack < 0) return { refused: "This clip is already on the top track" };
			if (toTrack >= this.tracks.length) return { refused: "This clip is already on the bottom track" };
		}

		// A matte overlaps its own clip by design, so only clips of the same kind get in the way. The followers move too, so the
		// moving block ends where the last of them will.
		const end = (followers.at(-1) ?? player).getEnd() + newStart - start;
		const crowded = this.tracks[toTrack].some(
			other =>
				other !== player &&
				!followers.includes(other) &&
				(other.playerType === PlayerType.Luma) === isLuma &&
				calculateOverlap(newStart, end, other.getStart(), other.getEnd()) > TIME_EPSILON
		);
		if (crowded) return { refused: "There's no room to move this clip" };

		return {
			command: new MoveClipWithMatteCommand(
				new MoveClipCommand(found.trackIndex, track.indexOf(player), toTrack, sec(newStart)),
				player.clipId ?? clipId,
				mattes.flatMap(matte => matte.clipId ?? []),
				clipId
			)
		};
	}

	/**
	 * @internal Copy the clip at `(trackIdx, clipIdx)` to straight after its end, leaving the clipboard alone. Its luma matte isn't copied.
	 */
	public duplicateClip(trackIdx: number, clipIdx: number): Promise<void> {
		const clip = this.getTemplateClip(trackIdx, clipIdx);
		if (!clip) return Promise.resolve();

		return pasteClipAt(this, trackIdx, clip, sec(clip.start + clip.length));
	}

	private validateTrack(track: Track): void {
		const result = safeParseTemplate(
			TrackSchema,
			track,
			token => this.resolveMergeFields(token),
			path => path.startsWith("clips.")
		);
		if (!result.success) throw result.error;
	}

	public async addTrack(trackIdx: number, track: Track): Promise<CommandResult> {
		this.validateTrack(track);
		await this.preflightAssetUrls(extractTrackUrls(track));

		// Single atomic command — track + all its clips in one undo step.
		const result = await this.executeCommand(new AddTrackCommand(trackIdx, track));

		// Auto-link caption clips with unresolved alias sources
		await this.autoLinkCaptionSources(trackIdx, track.clips);

		return result;
	}

	/**
	 * Add a font to the timeline.
	 */
	public async addFont(src: string): Promise<void> {
		await this.preflightAssetUrls([src]);
		await this.loadFont(src);
		await this.commandQueue.enqueue(() => {
			this.document.addFont(src);
			this.emitEditChanged("addFont");
		});
	}

	/**
	 * Replace timeline fonts wholesale.
	 */
	public async setFonts(fonts: Array<{ src: string }>): Promise<void> {
		await this.preflightAssetUrls(fonts.map(f => f.src));
		await Promise.all(fonts.map(font => this.loadFont(font.src)));
		await this.commandQueue.enqueue(() => {
			this.document.setFonts(fonts);
			this.emitEditChanged("setFonts");
		});
	}

	/**
	 * Auto-link rich-caption clips to the first eligible source clip.
	 * If an alias reference in the caption's src can't be resolved, link it automatically.
	 */
	private async autoLinkCaptionSources(trackIdx: number, clips: Clip[]): Promise<void> {
		for (let c = 0; c < clips.length; c += 1) {
			const clip = clips[c];
			const asset = clip.asset as { type?: string; src?: string };
			if (asset.type === "rich-caption" && isAliasReference(asset.src)) {
				const eligible = findEligibleSourceClips(this);
				if (eligible.length > 0) {
					const target = eligible[0];
					const alias = await ensureClipAlias(this, target.trackIndex, target.clipIndex);
					await this.updateClip(trackIdx, c, { asset: { src: `alias://${alias}` } } as Record<string, unknown>);
				}
			}
		}
	}

	public getTrack(trackIdx: number): Track | null {
		// Return from Player array for position-based ordering (matches Player behavior)
		const trackClips = this.clips.filter((clip: Player) => clip.layer === trackIdx + 1);
		if (trackClips.length === 0) return null;

		return {
			// Copy so callers can't mutate (or freeze) live player state through the return value
			clips: trackClips.map((clip: Player) => structuredClone(clip.clipConfiguration) as unknown as Clip)
		};
	}

	/**
	 * Delete the track at `trackIdx` and all of its clips.
	 *
	 * Resolves with the command outcome: `success` when the track was removed, or `noop`
	 * (with a `message`) when the deletion was refused — the timeline always keeps at
	 * least one track.
	 */
	public deleteTrack(trackIdx: number): Promise<CommandResult> {
		const command = new DeleteTrackCommand(trackIdx);
		return this.executeCommand(command);
	}

	/**
	 * Undo the most recent command.
	 *
	 * Resolves with the outcome: `success` when a command was undone, or `noop` (with a
	 * `message`) when the history is empty or the command cannot be undone.
	 */
	public undo(): Promise<CommandResult> {
		return this.commandQueue.enqueue(async () => {
			if (this.commandIndex < 0) return CommandNoop("Nothing to undo");
			const command = this.commandHistory[this.commandIndex];
			if (!command.undo) return CommandNoop("Command cannot be undone");

			const context = this.createCommandContext();
			// Always await - harmless on sync results, works across realms
			const result = await Promise.resolve(command.undo(context));
			// Only decrement after successful completion
			this.commandIndex -= 1;

			this.internalEvents.emit(EditEvent.EditUndo, { command: command.name });
			this.emitEditChanged(`undo:${command.name}`);
			return result;
		});
	}

	/**
	 * Re-apply the most recently undone command.
	 *
	 * Resolves with the outcome: `success` when a command was re-applied, or `noop` (with
	 * a `message`) when there is nothing to redo.
	 */
	public redo(): Promise<CommandResult> {
		return this.commandQueue.enqueue(async () => {
			if (this.commandIndex >= this.commandHistory.length - 1) return CommandNoop("Nothing to redo");
			const nextIndex = this.commandIndex + 1;
			const command = this.commandHistory[nextIndex];
			const context = this.createCommandContext();
			// Always await - harmless on sync results, works across realms
			const result = await Promise.resolve(command.execute(context));
			// Only increment after successful completion
			this.commandIndex = nextIndex;

			this.internalEvents.emit(EditEvent.EditRedo, { command: command.name });
			this.emitEditChanged(`redo:${command.name}`);
			return result;
		});
	}
	/** True when there is a command to undo (the history pointer is not before the first command). */
	public get canUndo(): boolean {
		return this.commandIndex >= 0;
	}

	/** True when there is a command ahead to redo (the history pointer is not at the latest command). */
	public get canRedo(): boolean {
		return this.commandIndex < this.commandHistory.length - 1;
	}

	/** @internal */
	public setUpdatedClip(clip: Player, initialClipConfig: ResolvedClip | null = null, finalClipConfig: ResolvedClip | null = null): void {
		// Find track and clip indices
		const trackIdx = clip.layer - 1;
		const track = this.tracks[trackIdx];
		const clipIdx = track ? track.indexOf(clip) : -1;

		const command = new SetUpdatedClipCommand(initialClipConfig, finalClipConfig, {
			trackIndex: trackIdx,
			clipIndex: clipIdx
		});
		this.executeCommand(command);
	}

	// ─── Live Update API (No Undo) ────────────────────────────────────────────────

	/**
	 * Update clip in document only, without resolving.
	 * @internal
	 */
	public updateClipInDocument(clipId: string, updates: Partial<ResolvedClip>): void {
		const location = this.document.getClipById(clipId);
		if (!location) return;

		this.document.updateClip(location.trackIndex, location.clipIndex, updates);
	}

	/**
	 * Commit a live update session to the undo history.
	 * @param clipId - The clip ID to commit changes for
	 * @param initialConfig - The clip state before the drag/change began
	 * @param finalConfig - Explicit final state (must match what was already applied to document)
	 * @internal
	 */
	public commitClipUpdate(clipId: string, initialConfig: ResolvedClip, finalConfig: ResolvedClip): void {
		const location = this.document.getClipById(clipId);
		if (!location) {
			console.warn(`commitClipUpdate: clip ${clipId} not found in document`);
			return;
		}

		// Validate the final state before committing to history.
		// Live updates (updateClipInDocument) skip validation for performance,
		// so this is the gate that catches corrupt data from drag/slider interactions.
		// Skip invalid commits (e.g. media asset with empty src) instead of throwing —
		// resize/fit gestures must not surface unhandled ZodErrors to the host app.
		const parsed = safeParseClipTemplate(finalConfig, token => this.resolveMergeFields(token), ResolvedClipSchema);
		if (!parsed.success) {
			console.warn(`commitClipUpdate: skipping invalid clip ${clipId}`, parsed.error);
			return;
		}

		const command = new SetUpdatedClipCommand(initialConfig, structuredClone(finalConfig), {
			trackIndex: location.trackIndex,
			clipIndex: location.clipIndex
		});

		// Add to history without executing
		command.reconcileBindings(this.document, clipId);
		this.addCommandToHistory(command);
	}

	/**
	 * Manage command history: dispose redo stack, add command, prune old entries.
	 * @internal
	 */
	private pushCommandToHistory(command: EditCommand): void {
		// Dispose any commands we're about to overwrite (redo history)
		const discarded = this.commandHistory.slice(this.commandIndex + 1);
		for (const cmd of discarded) {
			cmd.dispose?.();
		}

		// Truncate redo history and add new command
		this.commandHistory = this.commandHistory.slice(0, this.commandIndex + 1);
		this.commandHistory.push(command);
		this.commandIndex += 1;

		// Prune old commands
		while (this.commandHistory.length > Edit.MAX_HISTORY_SIZE) {
			const pruned = this.commandHistory.shift();
			pruned?.dispose?.();
			this.commandIndex -= 1;
		}
	}

	/**
	 * Add a command to history without executing it.
	 */
	private addCommandToHistory(command: EditCommand): void {
		this.pushCommandToHistory(command);
		this.emitEditChanged(`commit:${command.name}`);
	}

	/**
	 * Merge `updates` into the clip at `(trackIdx, clipIdx)`.
	 *
	 * Resolves with the command outcome: `success` when the clip was updated, or `noop`
	 * (with a `message`) when there is no clip at that position.
	 */
	public updateClip(trackIdx: number, clipIdx: number, updates: Partial<Clip>): Promise<CommandResult> {
		const clip = this.getPlayerClip(trackIdx, clipIdx);
		if (!clip) {
			console.warn(`Clip not found at track ${trackIdx}, index ${clipIdx}`);
			return Promise.resolve(CommandNoop(`No clip at track ${trackIdx}, index ${clipIdx}`));
		}

		const documentClip = this.document?.getClip(trackIdx, clipIdx);
		const initialConfig = structuredClone(documentClip ?? clip.clipConfiguration) as ResolvedClip;
		const currentConfig = structuredClone(documentClip ?? clip.clipConfiguration);
		// Cast to ResolvedClip - the timing resolver handles "auto"/"end" at runtime
		const mergedConfig = deepMerge(currentConfig, updates as unknown as Partial<ResolvedClip>) as ResolvedClip;

		// Validate the merged clip before applying
		const validated = safeParseClipTemplate(mergedConfig, token => this.resolveMergeFields(token), ResolvedClipSchema);
		if (!validated.success) throw validated.error;

		const command = new SetUpdatedClipCommand(initialConfig, mergedConfig, {
			trackIndex: trackIdx,
			clipIndex: clipIdx
		});
		return this.executeCommand(command);
	}

	/**
	 * Update clip timing mode and/or values.
	 * @internal Use updateClip() for public API access
	 */
	public updateClipTiming(trackIdx: number, clipIdx: number, params: TimingUpdateParams): void {
		const clip = this.getPlayerClip(trackIdx, clipIdx);
		if (!clip) {
			console.warn(`Clip not found at track ${trackIdx}, index ${clipIdx}`);
			return;
		}

		const command = new UpdateClipTimingCommand(trackIdx, clipIdx, params);
		this.executeCommand(command);
	}

	/** @internal */
	public updateTextContent(clip: Player, newText: string, _initialConfig: ResolvedClip): void {
		const trackIndex = clip.layer - 1;
		const clipIndex = this.tracks[trackIndex]?.indexOf(clip) ?? -1;
		if (clipIndex < 0) {
			console.warn("UpdateTextContent: clip not found in track");
			return;
		}
		const command = new UpdateTextContentCommand(trackIndex, clipIndex, newText);
		this.executeCommand(command);
	}

	/** @internal */
	public executeEditCommand(command: EditCommand): Promise<CommandResult> {
		return this.executeCommand(command);
	}

	/** Load a font file and record the names, weight and slant it holds. */
	private async loadFont(src: string): Promise<void> {
		const fontFace = await this.assetLoader.load<LoadedFontFace>(src, { src, parser: FontLoadParser.Name });
		if (!fontFace?.family) return;

		// TTF might report "Lato Light" or "Lato". CSS FontFace.family wraps multi-word names in quotes.
		const { baseFontFamily, fontWeight } = parseFontFamily(fontFace.family.replace(/^["']|["']$/g, ""));
		// A weight in the name wins. Browsers may report 700 as "bold".
		const fileWeight = fontFace.weight === "bold" ? 700 : Number(fontFace.weight) || 400;
		this.fontMetadata.set(src, {
			baseFamilyName: baseFontFamily,
			weight: fontWeight === 400 ? fileWeight : fontWeight,
			italic: fontFace.style === "italic",
			...(fontFace.postscriptName && { postscriptName: fontFace.postscriptName })
		});
	}

	/**
	 * HEAD-check every external http(s) URL in a payload
	 */
	private async preflightAssetUrls(urls: string[]): Promise<void> {
		if (typeof document === "undefined" || urls.length === 0) return;

		const results = await Promise.all(
			urls.map(async url => {
				try {
					const resp = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(4_000), redirect: "follow" });
					return { url, status: resp.status };
				} catch {
					return { url, status: 0 };
				}
			})
		);
		for (const { url, status } of results) {
			if (status >= 400 && status < 500) {
				throw new InvalidAssetUrlError(url, status, `HTTP ${status}`);
			}
		}
	}

	/** @internal */
	protected executeCommand(command: EditCommand): Promise<CommandResult> {
		return this.commandQueue.enqueue(async () => {
			const context = this.createCommandContext();
			// Always await - harmless on sync results, works across realms
			const result = await Promise.resolve(command.execute(context));
			this.handleCommandResult(command, result);
			return result;
		});
	}

	/**
	 * Handle command result - only add to history if successful.
	 */
	private handleCommandResult(command: EditCommand, result: CommandResult): void {
		if (result.status === "success") {
			this.pushCommandToHistory(command);
			this.emitEditChanged(command.name);
		}
		// 'noop' - don't add to history, don't emit
	}

	/**
	 * Emits a unified `edit:changed` event after any state mutation.
	 * @internal
	 */
	protected emitEditChanged(source: string): void {
		if (this.isBatchingEvents) return;
		this.internalEvents.emit(EditEvent.EditChanged, { source, timestamp: Date.now() });
	}

	/**
	 * Detects merge field placeholders in the raw edit before substitution.
	 */
	private detectMergeFieldBindings(mergeFields: SerializedMergeField[]): Map<string, Map<string, MergeFieldBinding>> {
		const result = new Map<string, Map<string, MergeFieldBinding>>();

		if (!mergeFields.length) return result;

		// Build lookup map: FIELD_NAME -> replacement value
		const fieldValues = new Map<string, string>();
		for (const { find, replace } of mergeFields) {
			// Convert unknown replace value to string for placeholder matching
			const replaceStr = typeof replace === "string" ? replace : JSON.stringify(replace);
			fieldValues.set(find.toUpperCase(), replaceStr);
		}

		// Walk each clip and detect placeholder strings
		for (let t = 0; t < this.document.getTrackCount(); t += 1) {
			const clips = this.document.getClipsInTrack(t);
			for (let c = 0; c < clips.length; c += 1) {
				const clipId = this.document.getClipId(t, c);
				if (clipId) {
					const bindings = this.detectBindingsInObject(clips[c], "", fieldValues);
					if (bindings.size > 0) {
						result.set(clipId, bindings);
					}
				}
			}
		}

		return result;
	}

	/**
	 * Recursively walks an object to find merge field placeholders.
	 */
	private detectBindingsInObject(obj: unknown, basePath: string, fieldValues: Map<string, string>): Map<string, MergeFieldBinding> {
		const bindings = new Map<string, MergeFieldBinding>();

		if (typeof obj === "string") {
			// Check if this string contains a merge field placeholder
			const regex = /\{\{\s*([A-Z_0-9]+)\s*\}\}/gi;
			const hasMatch = regex.test(obj);
			if (hasMatch) {
				// Compute the fully resolved text by replacing all merge fields
				const resolvedText = obj.replace(
					/\{\{\s*([A-Z_0-9]+)\s*\}\}/gi,
					(match, fieldName: string) => fieldValues.get(fieldName.toUpperCase()) ?? match
				);
				bindings.set(basePath, {
					placeholder: obj,
					resolvedValue: resolvedText
				});
			}
			return bindings;
		}

		if (Array.isArray(obj)) {
			for (let i = 0; i < obj.length; i += 1) {
				const path = basePath ? `${basePath}.${i}` : String(i);
				const childBindings = this.detectBindingsInObject(obj[i], path, fieldValues);
				for (const [p, b] of childBindings) {
					bindings.set(p, b);
				}
			}
			return bindings;
		}

		if (obj !== null && typeof obj === "object") {
			for (const [key, value] of Object.entries(obj)) {
				const path = basePath ? `${basePath}.${key}` : key;
				const childBindings = this.detectBindingsInObject(value, path, fieldValues);
				for (const [p, b] of childBindings) {
					bindings.set(p, b);
				}
			}
		}

		return bindings;
	}

	/**
	 * Checks if edit has structural changes requiring full reload.
	 *
	 * TODO: Expand granular path to handle more cases:
	 * - Clip add/remove: Use existing addClip()/deleteClip() commands
	 * - Soundtrack changes: Add/remove AudioPlayer via commands
	 * - Font changes: Load new fonts incrementally
	 * - Merge field changes: Re-resolve affected clips
	 */
	private hasStructuralChanges(newEdit: EditConfig): boolean {
		if (!this.document) return true;

		const currentTracks = this.document.getTracks();
		const newTracks = newEdit.timeline.tracks;

		// Different track count = structural
		if (currentTracks.length !== newTracks.length) return true;

		// Check each track
		for (let t = 0; t < currentTracks.length; t += 1) {
			// Different clip count = structural
			if (currentTracks[t].clips.length !== newTracks[t].clips.length) return true;

			// Asset TYPE change = structural (ImagePlayer vs VideoPlayer)
			for (let c = 0; c < currentTracks[t].clips.length; c += 1) {
				const currentType = (currentTracks[t].clips[c]?.asset as { type?: string })?.type;
				const newType = (newTracks[t].clips[c]?.asset as { type?: string })?.type;
				if (currentType !== newType) return true;
			}
		}

		// Merge fields changed = structural (affects asset resolution)
		const newMerge = (newEdit.merge ?? []).map(field => toSerialized(fromSerialized(field)));
		if (JSON.stringify(this.mergeFieldService.toSerializedArray()) !== JSON.stringify(newMerge)) {
			return true;
		}

		// Fonts changed = structural (requires re-loading fonts)
		if (JSON.stringify(this.document.getFonts()) !== JSON.stringify(newEdit.timeline.fonts ?? [])) {
			return true;
		}

		// Soundtrack changed = structural (requires creating/destroying AudioPlayer)
		if (JSON.stringify(this.document.getSoundtrack()) !== JSON.stringify(newEdit.timeline.soundtrack)) {
			return true;
		}

		return false;
	}

	/**
	 * Transfers existing clip IDs from the current document to the new edit configuration.
	 */
	private preserveClipIdsForGranularUpdate(newEdit: EditConfig): void {
		if (!this.document) return;

		const existingTracks = this.document.getTracks();

		for (let trackIdx = 0; trackIdx < newEdit.timeline.tracks.length; trackIdx += 1) {
			const existingTrack = existingTracks[trackIdx];
			const newTrack = newEdit.timeline.tracks[trackIdx];

			if (existingTrack && newTrack) {
				for (let clipIdx = 0; clipIdx < newTrack.clips.length; clipIdx += 1) {
					const existingId = this.document.getClipId(trackIdx, clipIdx);
					if (existingId) {
						// Add the ID to the new clip so EditDocument.hydrateIds() preserves it
						(newTrack.clips[clipIdx] as ClipWithId).id = existingId;
					}
				}
			}
		}
	}

	/**
	 * Applies granular changes without full reload.
	 * @param newEdit - The new edit configuration
	 * @param oldTracks - The old tracks (captured before document update)
	 * @param oldOutput - The old output settings (captured before document update)
	 */
	private async applyGranularChanges(newEdit: EditConfig, oldTracks: Track[], oldOutput: EditConfig["output"]): Promise<void> {
		const newOutput = newEdit.output;

		// 1. Apply output changes
		if (newOutput?.size && (oldOutput?.size?.width !== newOutput.size.width || oldOutput?.size?.height !== newOutput.size.height)) {
			const width = newOutput.size.width ?? this.size.width;
			const height = newOutput.size.height ?? this.size.height;
			await this.setOutputSize(width, height);
		}

		if (newOutput?.fps !== undefined && oldOutput?.fps !== newOutput.fps) {
			await this.setOutputFps(newOutput.fps);
		}

		if (newOutput?.format !== undefined && oldOutput?.format !== newOutput.format) {
			await this.setOutputFormat(newOutput.format);
		}

		if (newOutput?.destinations && JSON.stringify(oldOutput?.destinations) !== JSON.stringify(newOutput.destinations)) {
			await this.setOutputDestinations(newOutput.destinations);
		}

		if (newOutput?.resolution !== undefined && oldOutput?.resolution !== newOutput.resolution) {
			await this.setOutputResolution(newOutput.resolution);
		}

		if (newOutput?.aspectRatio !== undefined && oldOutput?.aspectRatio !== newOutput.aspectRatio) {
			await this.setOutputAspectRatio(newOutput.aspectRatio);
		}

		const newBg = newEdit.timeline?.background;
		if (newBg && this.backgroundColor !== newBg) {
			await this.setTimelineBackground(newBg);
		}

		// 2. Diff and update each clip
		const newTracks = newEdit.timeline.tracks;

		for (let trackIdx = 0; trackIdx < newTracks.length; trackIdx += 1) {
			const oldClips = oldTracks[trackIdx].clips;
			const newClips = newTracks[trackIdx].clips;

			for (let clipIdx = 0; clipIdx < newClips.length; clipIdx += 1) {
				const oldClip = oldClips[clipIdx];
				const newClip = newClips[clipIdx];

				// Only update if clip changed
				if (JSON.stringify(oldClip) !== JSON.stringify(newClip)) {
					// Cast since newClip may have "auto"/"end" strings; updateClip handles resolution
					// eslint-disable-next-line no-await-in-loop
					await this.updateClip(trackIdx, clipIdx, newClip as unknown as Partial<ResolvedClip>);
				}
			}
		}
	}

	/** @internal */
	protected createCommandContext(): CommandContext {
		return {
			getClips: () => this.clips,
			getTracks: () => this.tracks,
			getTrack: trackIndex => {
				if (trackIndex >= 0 && trackIndex < this.tracks.length) {
					return this.tracks[trackIndex];
				}
				return null;
			},
			getContainer: () => this.getViewportContainer(),
			addPlayer: (trackIdx, player) => this.addPlayer(trackIdx, player),
			addPlayerToContainer: (trackIdx, player) => {
				this.addPlayerToContainer(trackIdx, player);
			},
			createPlayerFromAssetType: clipConfiguration => this.createPlayerFromAssetType(clipConfiguration),
			queueDisposeClip: player => this.queueDisposeClip(player),
			disposeClips: () => this.disposeClips(),
			clearClipError: (trackIdx, clipIdx) => this.clearClipErrorAndShift(trackIdx, clipIdx),
			undeleteClip: (trackIdx, clip) => {
				let insertIdx = 0;
				if (trackIdx >= 0 && trackIdx < this.tracks.length) {
					const track = this.tracks[trackIdx];
					insertIdx = track.length;
					for (let i = 0; i < track.length; i += 1) {
						if (track[i].getStart() > clip.getStart()) {
							insertIdx = i;
							break;
						}
					}
					track.splice(insertIdx, 0, clip);
				}

				// Sync with document layer - restore clip at the same position
				if (this.document) {
					const exportableClip = clip.getExportableClip();
					this.document.addClip(trackIdx, exportableClip, insertIdx);

					// Update Player's clipId to match new document ID and re-register
					const newClipId = this.document.getClipId(trackIdx, insertIdx);
					if (newClipId) {
						// eslint-disable-next-line no-param-reassign
						clip.clipId = newClipId;
						this.playerByClipId.set(newClipId, clip);
					}
				}

				this.addPlayerToContainer(trackIdx, clip);

				clip
					.load()
					.then(() => {
						if (!clip.loadError) return;
						const indices = this.findClipIndices(clip);
						if (!indices) return;
						const assetType = (clip.clipConfiguration?.asset as { type?: string })?.type ?? "unknown";
						this.internalEvents.emit(EditEvent.ClipLoadFailed, { ...indices, error: clip.loadError, assetType });
					})
					.catch(error => {
						// Capture load errors for restored clips (same pattern as initial load)
						const assetType = (clip.clipConfiguration?.asset as { type?: string })?.type ?? "unknown";
						const errorMessage = error instanceof Error ? error.message : String(error);
						this.clipErrors.set(`${trackIdx}-${insertIdx}`, { error: errorMessage, assetType });
						this.internalEvents.emit(EditEvent.ClipLoadFailed, {
							trackIndex: trackIdx,
							clipIndex: insertIdx,
							error: errorMessage,
							assetType
						});
					});

				this.updateTotalDuration();
			},
			setUpdatedClip: () => {
				// No-op: kept for interface compatibility
			},
			restoreClipConfiguration: (clip, previousConfig) => {
				const cloned = structuredClone(previousConfig);
				const config = clip.clipConfiguration as Record<string, unknown>;
				for (const key of Object.keys(config)) {
					delete config[key];
				}
				Object.assign(config, cloned);
				clip.reconfigureAfterRestore();

				// Sync with document layer - update clip configuration
				if (this.document) {
					const indices = this.findClipIndices(clip);
					if (indices) {
						const exportableClip = clip.getExportableClip();
						this.document.replaceClip(indices.trackIndex, indices.clipIndex, exportableClip);
					}
				}
			},
			updateDuration: () => this.updateTotalDuration(),
			emitEvent: (name, ...args) => (this.internalEvents.emit as EventEmitter<EditEventMap>["emit"])(name, ...args),
			findClipIndices: player => this.selectionManager.findClipIndices(player),
			getClipAt: (trackIndex, clipIndex) => this.getClipAt(trackIndex, clipIndex),
			getSelectedClip: () => this.selectionManager.getSelectedClip(),
			setSelectedClip: clip => {
				this.selectionManager.setSelectedClip(clip);
			},
			movePlayerToTrackContainer: (player, fromTrackIdx, toTrackIdx) => this.movePlayerToTrackContainer(player, fromTrackIdx, toTrackIdx),
			getEditState: () => this.getResolvedEdit(),
			propagateTimingChanges: (trackIndex, startFromClipIndex) => this.propagateTimingChanges(trackIndex, startFromClipIndex),
			resolveClipAutoLength: clip => this.resolveClipAutoLength(clip),
			getMergeFields: () => this.mergeFieldService,
			getOutputSize: () => this.outputSettings.getSize(),
			setOutputSize: (width, height) => this.outputSettings.setSize(width, height),
			getOutputFps: () => this.outputSettings.getFps(),
			setOutputFps: fps => this.outputSettings.setFps(fps),
			getOutputFormat: () => this.outputSettings.getFormat(),
			setOutputFormat: format => this.outputSettings.setFormat(format),
			getOutputResolution: () => this.outputSettings.getResolution(),
			setOutputResolution: resolution => this.outputSettings.setResolution(resolution),
			getOutputAspectRatio: () => this.outputSettings.getAspectRatio(),
			setOutputAspectRatio: aspectRatio => this.outputSettings.setAspectRatio(aspectRatio),
			getOutputDestinations: () => this.outputSettings.getDestinations(),
			setOutputDestinations: destinations => this.outputSettings.setDestinations(destinations),
			getTimelineBackground: () => this.getTimelineBackground(),
			setTimelineBackground: color => this.setTimelineBackgroundInternal(color),
			getDocument: () => this.document,
			getDocumentTrack: trackIdx => this.document?.getTrack(trackIdx) ?? null,
			getDocumentClip: (trackIdx, clipIdx) => this.document?.getClip(trackIdx, clipIdx) ?? null,
			documentUpdateClip: (trackIdx, clipIdx, updates) => {
				if (!this.document) {
					throw new Error("Document not initialized - cannot update clip");
				}
				this.document.updateClip(trackIdx, clipIdx, updates);
			},
			documentAddClip: (trackIdx, clip, clipIdx) => {
				if (!this.document) {
					throw new Error("Document not initialized - cannot add clip");
				}
				// Ensure document has enough tracks before adding clip
				while (this.document.getTrackCount() <= trackIdx) {
					this.document.addTrack(this.document.getTrackCount());
				}
				return this.document.addClip(trackIdx, clip, clipIdx);
			},
			documentRemoveClip: (trackIdx, clipIdx) => {
				if (!this.document) {
					throw new Error("Document not initialized - cannot remove clip");
				}
				return this.document.removeClip(trackIdx, clipIdx);
			},
			derivePlayerFromDocument: (trackIdx, clipIdx) => {
				const clip = this.document?.getClip(trackIdx, clipIdx);
				if (!clip) {
					throw new Error(`derivePlayerFromDocument: No document clip at ${trackIdx}/${clipIdx} - state desync`);
				}

				const player = this.getClipAt(trackIdx, clipIdx);
				if (!player) {
					throw new Error(`derivePlayerFromDocument: No player at ${trackIdx}/${clipIdx} - state desync`);
				}

				// Only copy timing-related fields from document to player
				// Do NOT copy asset - it contains unresolved merge field placeholders
				// (e.g., "{{ FONT_COLOR }}") that would fail validation.
				// The player's asset already has resolved values from load time.
				const { asset, ...timingFields } = clip;
				Object.assign(player.clipConfiguration, timingFields);
				player.reconfigureAfterRestore();
			},
			buildResolutionContext: (trackIdx, clipIdx): ResolutionContext => {
				// 1. Previous clip end (for start: "auto")
				let previousClipEnd: Seconds = sec(0);
				if (clipIdx > 0) {
					const track = this.tracks[trackIdx];
					if (track && track[clipIdx - 1]) {
						previousClipEnd = track[clipIdx - 1].getEnd();
					}
				}

				// 2. Timeline end excluding "end" clips (for length: "end")
				const timelineEnd = calculateTimelineEnd(this.tracks, this.getSoundtrackPlayer());

				// 3. Intrinsic duration if available (for length: "auto")
				// Note: This may be null if asset metadata hasn't loaded yet
				let intrinsicDuration: Seconds | null = null;
				const player = this.getClipAt(trackIdx, clipIdx);
				if (player) {
					const intent = player.getTimingIntent();
					// Only lookup intrinsic duration if the clip uses "auto" length
					if (intent.length === "auto") {
						// The player's resolved length IS the intrinsic duration after async load
						intrinsicDuration = player.getLength();
					}
				}

				return {
					previousClipEnd,
					timelineEnd,
					intrinsicDuration
				};
			},
			resolve: () => this.resolve(),
			resolveClip: clipId => this.resolveClip(clipId),
			getPlayerByClipId: clipId => this.playerByClipId.get(clipId) ?? null,
			registerPlayerByClipId: (clipId, player) => {
				this.playerByClipId.set(clipId, player);
			},
			unregisterPlayerByClipId: clipId => {
				this.playerByClipId.delete(clipId);
			},
			setClipBinding: (clipId, path, binding) => {
				this.document?.setClipBinding(clipId, path, binding);
			},
			getClipBinding: (clipId, path) => this.document?.getClipBinding(clipId, path),
			removeClipBinding: (clipId, path) => {
				this.document?.removeClipBinding(clipId, path);
			},
			getClipBindings: clipId => this.document?.getClipBindings(clipId),
			getEditSession: () => this
		};
	}

	private queueDisposeClip(clipToDispose: Player): void {
		this.clipsToDispose.add(clipToDispose);
	}

	/** @internal */
	protected disposeClips(): void {
		if (this.clipsToDispose.size === 0) {
			return;
		}

		// Clean up luma masks for any luma players being deleted
		for (const clip of this.clipsToDispose) {
			if (clip.playerType === PlayerType.Luma) {
				this.lumaMaskController.cleanupForPlayer(clip);
				// Remove the luma→content relationship when disposing
				if (clip.clipId) {
					this.lumaContentRelations.delete(clip.clipId);
				}
			}
		}

		// Remove from ID→Player map
		for (const clip of this.clipsToDispose) {
			if (clip.clipId) {
				this.playerByClipId.delete(clip.clipId);
			}
		}

		for (const clip of this.clipsToDispose) {
			this.disposeClip(clip);
		}

		// Remove from tracks (clips are derived from tracks.flat())
		for (const clip of this.clipsToDispose) {
			const trackIdx = clip.layer - 1;
			if (trackIdx >= 0 && trackIdx < this.tracks.length) {
				const clipIdx = this.tracks[trackIdx].indexOf(clip);
				if (clipIdx !== -1) {
					this.tracks[trackIdx].splice(clipIdx, 1);
					// NOTE: Document sync is NOT done here - commands handle document mutations directly.
					// This avoids double-removal when commands already called documentRemoveClip().
				}
			}
		}

		this.clipsToDispose.clear();
		this.updateTotalDuration();

		// Clean up fonts that are no longer used by any clip
		this.cleanupUnusedFonts();
	}

	/**
	 * Remove fonts from timeline.fonts that are no longer referenced by any clip.
	 */
	private cleanupUnusedFonts(): void {
		if (!this.document) return;

		const fonts = this.document.getFonts();
		if (fonts.length === 0) return;

		// Collect all font filenames currently used by RichText clips
		const usedFilenames = new Set<string>();
		for (const clip of this.clips) {
			const { asset } = clip.clipConfiguration;
			if (asset && (asset.type === "rich-text" || asset.type === "rich-caption") && asset.font?.family) {
				usedFilenames.add(asset.font.family);
			}
		}

		// Check each font URL and remove if its filename is not used
		// Only prune Google fonts - preserve custom fonts for template integrity
		for (const font of fonts) {
			const isGoogleFont = font.src.includes("fonts.gstatic.com");
			if (isGoogleFont) {
				const filename = this.extractFilenameFromUrl(font.src);
				if (filename && !usedFilenames.has(filename)) {
					this.document.removeFont(font.src);
				}
			}
		}
	}

	/**
	 * Extract the filename (without extension) from a font URL.
	 */
	private extractFilenameFromUrl(url: string): string | null {
		try {
			const { pathname } = new URL(url);
			const filename = pathname.split("/").pop();
			if (!filename) return null;
			// Remove extension (.ttf, .woff2, etc.)
			return filename.replace(/\.[^.]+$/, "");
		} catch {
			return null;
		}
	}

	private disposeClip(clip: Player): void {
		try {
			const viewportContainer = this.canvas?.getViewportContainer();
			if (viewportContainer) {
				for (const child of viewportContainer.children) {
					if (child instanceof pixi.Container && child.label?.toString().startsWith("shotstack-track-")) {
						if (child.children.includes(clip.getContainer())) {
							child.removeChild(clip.getContainer());
							break;
						}
					}
				}
			}
		} catch (error) {
			console.warn(`Attempting to unmount an unmounted clip: ${error}`);
		}

		this.unloadClipAssets(clip);

		// Invalidate cache since timeline end may have changed
		this.timingManager.invalidateTimelineEndCache();

		clip.dispose();
	}

	private unloadClipAssets(clip: Player): void {
		const { asset } = clip.clipConfiguration;
		if (asset && "src" in asset && typeof asset.src === "string") {
			// Visual players load under the cache-busted URL; other assets under the raw src
			const key = ["image", "video", "image-to-video"].includes(asset.type) ? toLoadUrl(asset.src) : asset.src;
			const safeToUnload = this.assetLoader.decrementRef(key);
			if (safeToUnload && pixi.Assets.cache.has(key)) {
				pixi.Assets.unload(key);
			}
		}
	}

	/** @internal */
	protected clearClips(): void {
		for (const clip of this.clips) {
			this.disposeClip(clip);
		}

		this.tracks = [];
		this.soundtrackId = null;
		this.playerByClipId.clear();
		this.clipsToDispose.clear();
		this.clipErrors.clear();
		this.lumaContentRelations.clear();

		this.updateTotalDuration();
	}

	/** @internal */
	public updateTotalDuration(): void {
		const soundtrack = this.getSoundtrackPlayer();
		let duration = sec(0);

		for (const track of this.tracks) {
			for (const clip of track) {
				if (clip !== soundtrack) duration = sec(Math.max(duration, clip.getEnd()));
			}
		}

		if (soundtrack && soundtrack.getLength() !== duration) {
			soundtrack.setResolvedTiming({ start: sec(0), length: duration });
			soundtrack.reconfigureAfterRestore();
		}

		const previousDuration = this.totalDuration;
		this.totalDuration = duration;

		// Emit event if duration changed
		if (previousDuration !== this.totalDuration) {
			this.internalEvents.emit(EditEvent.DurationChanged, { duration: this.totalDuration });
		}
	}

	/** @internal */
	public propagateTimingChanges(trackIndex: number, startFromClipIndex: number): void {
		this.timingManager.propagateTimingChanges(trackIndex, startFromClipIndex);
	}

	/** @internal */
	public async resolveClipAutoLength(clip: Player): Promise<void> {
		const intent = clip.getTimingIntent();
		if (intent.length !== "auto") return;

		// Find clip indices first (needed if start is also auto)
		const indices = this.findClipIndices(clip);

		// Resolve auto start if needed, otherwise use current start
		let resolvedStart = clip.getStart();
		if (intent.start === "auto" && indices) {
			resolvedStart = resolveAutoStart(indices.trackIndex, indices.clipIndex, this.tracks);
		}

		const newLength = await this.timingManager.measureAutoLength(clip.clipConfiguration.asset);
		clip.setResolvedTiming({
			start: resolvedStart,
			length: newLength
		});
		clip.reconfigureAfterRestore();

		if (indices) {
			this.propagateTimingChanges(indices.trackIndex, indices.clipIndex);
		}
	}

	/**
	 * Add a Player to the appropriate PIXI track container.
	 * @internal Used by PlayerReconciler and commands
	 */
	public addPlayerToContainer(trackIndex: number, player: Player): void {
		// Emit event for Canvas to add player to track container
		this.internalEvents.emit(InternalEvent.PlayerAddedToTrack, { player, trackIndex });
	}

	// Move a player's container to the appropriate track container
	private movePlayerToTrackContainer(player: Player, fromTrackIdx: number, toTrackIdx: number): void {
		this.internalEvents.emit(InternalEvent.PlayerMovedBetweenTracks, {
			player,
			fromTrackIndex: fromTrackIdx,
			toTrackIndex: toTrackIdx
		});
	}
	/**
	 * Create a Player from a clip configuration based on asset type.
	 * @internal Used by PlayerReconciler and commands
	 */
	public createPlayerFromAssetType(clipConfiguration: ResolvedClip): Player {
		const player = PlayerFactory.create(this, clipConfiguration);
		const load = player.load.bind(player);
		player.load = () =>
			load().catch(error => {
				if (this.findClipIndices(player)) throw error;
			});
		return player;
	}

	private async addPlayer(trackIdx: number, clipToAdd: Player): Promise<void> {
		while (this.tracks.length <= trackIdx) {
			this.tracks.push([]);
		}

		this.tracks[trackIdx].push(clipToAdd);

		// Document sync is handled by AddClipCommand - don't duplicate here

		this.internalEvents.emit(InternalEvent.PlayerAddedToTrack, { player: clipToAdd, trackIndex: trackIdx });

		await clipToAdd.load();

		this.updateTotalDuration();
	}

	/** @internal */
	public selectClip(trackIndex: number, clipIndex: number): void {
		this.selectionManager.selectClip(trackIndex, clipIndex);
	}

	/** @internal – Visual focus without selection change or public event. */
	public focusClip(trackIndex: number, clipIndex: number): void {
		this.internalEvents.emit(InternalEvent.ClipFocused, { trackIndex, clipIndex });
	}

	/** @internal – Clear visual focus. */
	public blurClip(): void {
		this.internalEvents.emit(InternalEvent.ClipBlurred);
	}

	/** @internal */
	public clearSelection(): void {
		this.selectionManager.clearSelection();
	}

	/** @internal */
	public isClipSelected(trackIndex: number, clipIndex: number): boolean {
		return this.selectionManager.isClipSelected(trackIndex, clipIndex);
	}

	/** @internal */
	public getSelectedClipInfo(): { trackIndex: number; clipIndex: number; player: Player } | null {
		return this.selectionManager.getSelectedClipInfo();
	}

	/**
	 * Copy a clip to the internal clipboard.
	 * @internal
	 */
	public copyClip(trackIdx: number, clipIdx: number): void {
		this.selectionManager.copyClip(trackIdx, clipIdx);
	}

	/**
	 * Paste the copied clip at `start`, the playhead by default.
	 * @internal
	 */
	public pasteClip(start = this.playbackTime as Seconds): Promise<void> {
		return this.selectionManager.pasteClip(start);
	}

	/**
	 * Check if there is a clip in the clipboard.
	 * @internal
	 */
	public hasCopiedClip(): boolean {
		return this.selectionManager.hasCopiedClip();
	}

	/** @internal */
	public findClipIndices(player: Player): { trackIndex: number; clipIndex: number } | null {
		return this.selectionManager.findClipIndices(player);
	}

	/** @internal */
	public getClipAt(trackIndex: number, clipIndex: number): Player | null {
		if (trackIndex >= 0 && trackIndex < this.tracks.length && clipIndex >= 0 && clipIndex < this.tracks[trackIndex].length) {
			return this.tracks[trackIndex][clipIndex];
		}
		return null;
	}

	/** @internal */
	public selectPlayer(player: Player): void {
		this.selectionManager.selectPlayer(player);
	}

	/** @internal */
	public isPlayerSelected(player: Player): boolean {
		return this.selectionManager.isPlayerSelected(player);
	}

	/** @internal The selected player even when its track is gone, which `getSelectedClipInfo` reports as no selection. */
	public getSelectedPlayer(): Player | null {
		return this.selectionManager.getSelectedClip();
	}

	/** @internal Get all active players except the specified one. */
	public getActivePlayersExcept(excludePlayer: Player): Player[] {
		const active: Player[] = [];
		for (const track of this.tracks) {
			for (const player of track) {
				if (player !== excludePlayer && player.isActive()) {
					active.push(player);
				}
			}
		}
		return active;
	}

	/** @internal Show an alignment guide line. */
	public showAlignmentGuide(type: "canvas" | "clip", axis: "x" | "y", position: number, bounds?: { start: number; end: number }): void {
		this.canvas?.showAlignmentGuide(type, axis, position, bounds);
	}

	/** @internal Clear all alignment guides. */
	public clearAlignmentGuides(): void {
		this.canvas?.clearAlignmentGuides();
	}

	/** @internal Move the selected clip by a pixel delta. */
	public moveSelectedClip(deltaX: number, deltaY: number): void {
		const info = this.getSelectedClipInfo();
		if (!info) return;

		const { player, trackIndex, clipIndex } = info;

		const resolvedClip = this.getResolvedClip(trackIndex, clipIndex);
		if (!resolvedClip) return;
		if (Array.isArray(resolvedClip.offset?.x) || Array.isArray(resolvedClip.offset?.y)) return;

		const initialConfig = structuredClone(this.getDocumentClip(trackIndex, clipIndex) ?? resolvedClip) as ResolvedClip;

		const newOffset = player.calculateMoveOffset(deltaX, deltaY);

		const finalConfig = structuredClone(initialConfig);
		finalConfig.offset = newOffset;

		this.setUpdatedClip(player, initialConfig, finalConfig);
	}

	/** @internal */
	public setExportMode(exporting: boolean): void {
		this.isExporting = exporting;
	}
	/** @internal */
	public isInExportMode(): boolean {
		return this.isExporting;
	}

	/** @internal */
	public setCanvas(canvas: Canvas): void {
		this.canvas = canvas;
	}

	/** @internal */
	public getCanvas(): Canvas | null {
		return this.canvas;
	}

	/** @internal */
	public getCanvasZoom(): number {
		return this.canvas?.getZoom() ?? 1;
	}

	/**
	 * The clip's on-screen rectangle in CSS pixels, relative to the top-left
	 * of the canvas element. Returns null when the clip is not visible at the
	 * current playhead (its container isn't drawn then) — seek to the clip's
	 * start first. Lets an external overlay anchor UI (e.g. a coach-mark) to a
	 * clip; the caller adds `getCanvasElement().getBoundingClientRect()` to
	 * convert to viewport coordinates. Clips animate and move with zoom, so
	 * recompute per animation frame.
	 * @internal
	 */
	public getClipViewportRect(trackIndex: number, clipIndex: number): { left: number; top: number; width: number; height: number } | null {
		const player = this.getPlayerClip(trackIndex, clipIndex);
		if (!player || !player.isActive() || !this.canvas) return null;
		const bounds = player.getContainer().getBounds();
		const resolution = this.canvas.application.renderer?.resolution ?? 1;
		return {
			left: bounds.x / resolution,
			top: bounds.y / resolution,
			width: bounds.width / resolution,
			height: bounds.height / resolution
		};
	}

	/**
	 * The backing `<canvas>` DOM element, or null before the canvas is
	 * attached. Pairs with {@link getClipViewportRect} to place an overlay.
	 * @internal
	 */
	public getCanvasElement(): HTMLCanvasElement | null {
		return this.canvas?.application.canvas ?? null;
	}

	/**
	 * Get the viewport container for coordinate transforms.
	 * @internal
	 */
	public getViewportContainer(): pixi.Container {
		if (!this.canvas) {
			throw new Error("Canvas not attached. Viewport container requires Canvas.");
		}
		return this.canvas.getViewportContainer();
	}

	// ─── Output Settings (delegated to OutputSettingsManager) ────────────────────

	public setOutputSize(width: number, height: number): Promise<CommandResult> {
		const command = new SetOutputSizeCommand(width, height);
		return this.executeCommand(command);
	}

	public setOutputFps(fps: number): Promise<CommandResult> {
		const command = new SetOutputFpsCommand(fps);
		return this.executeCommand(command);
	}

	/** @internal */
	public getHtml5Prerender(): NonNullable<EditOptions["html5Prerender"]> {
		return this.html5Prerender;
	}

	public getOutputFps(): number {
		return this.outputSettings.getFps();
	}

	public setOutputFormat(format: string): Promise<CommandResult> {
		const command = new SetOutputFormatCommand(format);
		return this.executeCommand(command);
	}

	public getOutputFormat(): string {
		return this.outputSettings.getFormat();
	}

	public setOutputDestinations(destinations: Destination[]): Promise<CommandResult> {
		const command = new SetOutputDestinationsCommand(destinations);
		return this.executeCommand(command);
	}

	public getOutputDestinations(): Destination[] {
		return this.outputSettings.getDestinations();
	}

	public setOutputResolution(resolution: string): Promise<CommandResult> {
		const command = new SetOutputResolutionCommand(resolution);
		return this.executeCommand(command);
	}

	public getOutputResolution(): string | undefined {
		return this.outputSettings.getResolution();
	}

	public setOutputAspectRatio(aspectRatio: string): Promise<CommandResult> {
		const command = new SetOutputAspectRatioCommand(aspectRatio);
		return this.executeCommand(command);
	}

	/**
	 * Resolve once all in-flight asset loads have finished, including any that
	 * begin after the initial `load()`. Await before driving playback or
	 * capturing a frame so the canvas shows fully-loaded content rather than a
	 * partially-loaded first frame.
	 * @internal
	 */
	public whenSettled(): Promise<void> {
		return this.playerReconciler.whenSettled();
	}

	/** @internal */
	public getLoadingClipIds(): string[] {
		return this.playerReconciler.getLoadingClipIds();
	}

	/**
	 * Capture the rendered output frame as a base64 data URL.
	 *
	 * Full-bleed at the edit's output resolution, independent of the editor's zoom and pan. Pass
	 * `time` to capture a specific playhead position. Use {@link captureViewport} for the
	 * on-screen editor view.
	 */
	public async captureFrame(
		options: {
			time?: number;
			format?: "png" | "jpeg" | "webp";
			quality?: number;
		} = {}
	): Promise<string> {
		return this.captureStatic(options, opts => this.canvas!.captureFrame(opts));
	}

	/**
	 * Capture the on-screen editor viewport as a base64 data URL.
	 *
	 * Reflects the editor's current zoom, pan, and surrounding canvas. Pass `time` to capture a
	 * specific playhead position. Use {@link captureFrame} for the full-bleed output frame.
	 */
	public async captureViewport(
		options: {
			time?: number;
			format?: "png" | "jpeg" | "webp";
			quality?: number;
		} = {}
	): Promise<string> {
		return this.captureStatic(options, opts => this.canvas!.captureViewport(opts));
	}

	/**
	 * Seek (when `time` is given), project html5 video frames into the scene, run `capture`, then
	 * release the static-render state. Shared by {@link captureFrame} and {@link captureViewport}.
	 */
	private async captureStatic(
		options: { time?: number; format?: "png" | "jpeg" | "webp"; quality?: number },
		capture: (opts: { format?: "png" | "jpeg" | "webp"; quality?: number }) => Promise<string>
	): Promise<string> {
		if (!this.canvas) {
			throw new Error("captureFrame: no Canvas is attached — Edit must be mounted to a viewport.");
		}
		if (options.time !== undefined) {
			this.seek(options.time);
			// Yield a frame so players reflect the new playhead before capture reads it.
			await nextFrame();
		}
		// Asset loads (rich-text/caption text engines, etc.) are started fire-and-forget by the
		// reconciler, so wait for them before capturing — otherwise a snapshot taken right after
		// loadEdit() can read an unloaded or stale frame.
		await this.playerReconciler.whenSettled();
		// Project html5 frames + drive text/caption renders into the scene for the off-playback capture.
		const activePlayers: Player[] = [];
		for (const track of this.tracks) {
			for (const player of track) {
				if (player.isActive()) activePlayers.push(player);
			}
		}
		try {
			await Promise.all(activePlayers.map(player => player.prepareStaticRender()));
			// Apply playhead-driven transforms + wipe mask explicitly: the per-frame tick may not run
			// during a static capture (e.g. a hidden document), which would leave them stale.
			for (const player of activePlayers) player.applyPlayheadState();
			this.drawBackdrops();
			return await capture({ format: options.format, quality: options.quality });
		} finally {
			for (const player of activePlayers) player.endStaticRender();
		}
	}

	/**
	 * Atomically apply multiple output settings.
	 */
	public async setOutput(options: {
		size?: { width: number; height: number };
		resolution?: string;
		format?: string;
		fps?: number;
		aspectRatio?: string;
	}): Promise<void> {
		if (options.size && options.resolution !== undefined) {
			throw new Error(
				"setOutput: `size` and `resolution` are mutually exclusive — pick one. Use `size` for custom dimensions or `resolution` for a preset (preview, mobile, sd, hd, 1080, 4k)."
			);
		}
		if (options.size) await this.setOutputSize(options.size.width, options.size.height);
		if (options.resolution !== undefined) await this.setOutputResolution(options.resolution);
		if (options.format !== undefined) await this.setOutputFormat(options.format);
		if (options.fps !== undefined) await this.setOutputFps(options.fps);
		if (options.aspectRatio !== undefined) await this.setOutputAspectRatio(options.aspectRatio);
	}

	public getOutputAspectRatio(): string | undefined {
		return this.outputSettings.getAspectRatio();
	}

	/** @internal */
	public getTimelineFonts(): Array<{ src: string }> {
		return this.document.getFonts();
	}

	/**
	 * Get the font metadata map (URL → parsed binary name and weight).
	 * Used by the font picker to display correct custom font names.
	 * @internal
	 */
	public getFontMetadata(): ReadonlyMap<string, { baseFamilyName: string; weight: number; postscriptName?: string }> {
		return this.fontMetadata;
	}

	/**
	 * Look up a font URL by family name and weight: upright files first, then the nearest weight.
	 * @internal
	 */
	public getFontUrlByFamilyAndWeight(familyName: string, weight: number): string | null {
		// Extract base family name (e.g., "Lato Light" → "Lato")
		const { baseFontFamily } = parseFontFamily(familyName);
		const lowerBase = baseFontFamily.toLowerCase();

		const [closest] = [...this.fontMetadata]
			.filter(([, meta]) => meta.baseFamilyName.toLowerCase() === lowerBase)
			.sort(
				([, a], [, b]) => Number(a.italic) - Number(b.italic) || Math.abs(a.weight - weight) - Math.abs(b.weight - weight) || a.weight - b.weight
			);

		return closest?.[0] ?? null;
	}

	/**
	 * Look up a timeline font by filename or PostScript name, with the matcher exported renders use.
	 * @internal
	 */
	public getFontUrlByName(name: string, style: string = "normal"): string | null {
		const metadata = [...this.fontMetadata];
		const styles = new Map(metadata.map(([src, { italic }]) => [src, italic ? "italic" : "normal"] as const));
		const postscriptNames = new Map(metadata.map(([src, { postscriptName }]) => [src, postscriptName ?? ""]));
		return matchTimelineFont(this.getTimelineFonts(), name, undefined, style, styles, postscriptNames)?.src ?? null;
	}

	/** @internal */
	public pruneUnusedFonts(): void {
		this.cleanupUnusedFonts();
	}

	public setTimelineBackground(color: string): Promise<CommandResult> {
		const command = new SetTimelineBackgroundCommand(color);
		return this.executeCommand(command);
	}

	private setTimelineBackgroundInternal(color: string): void {
		HexColorSchema.parse(color);

		this.backgroundColor = color;

		// Sync with document layer
		this.document.setBackground(color);

		this.internalEvents.emit(InternalEvent.ViewportSizeChanged, {
			width: this.size.width,
			height: this.size.height,
			backgroundColor: this.backgroundColor
		});

		this.internalEvents.emit(EditEvent.TimelineBackgroundChanged, { color });
		// Note: emitEditChanged is handled by executeCommand
	}

	public getTimelineBackground(): string {
		return this.backgroundColor;
	}

	/**
	 * Resolve merge field placeholders in a string.
	 * @internal
	 */
	public resolveMergeFields(input: string): string {
		return this.mergeFieldService.resolve(input);
	}

	/**
	 * Re-detect merge field placeholders across the document and re-resolve the canvas.
	 * Use after registering or updating fields directly on the merge field service (rather
	 * than through a clip-level command): clips that already contain `{{ FIELD }}`
	 * placeholders pick up their resolved values immediately, without a reload.
	 */
	public refreshMergeFields(): void {
		const bindingsPerClip = this.detectMergeFieldBindings(this.mergeFieldService.toSerializedArray());
		for (const [clipId, bindings] of bindingsPerClip) {
			if (bindings.size > 0) {
				this.document.setClipBindingsForClip(clipId, bindings);
			}
		}
		// resolve() recomputes the resolved edit and emits Resolved — the player
		// reconciler and timeline react to that event and repaint with the new values.
		this.resolve();
	}

	// ─── Template Edit Access (via document bindings) ──────────────────────────

	/** @internal Preserve template values, using resolved timing for paste placement. */
	public getTemplateClip(trackIndex: number, clipIndex: number): ResolvedClip | null {
		const resolved = this.getResolvedClip(trackIndex, clipIndex);
		if (!resolved) return null;
		const clip = this.getTemplateClipById(resolved.id);
		return clip ? { ...clip, start: resolved.start, length: resolved.length } : null;
	}

	protected getTemplateClipById(clipId: string): ResolvedClip | null {
		const clip = structuredClone(this.getDocumentClipById(clipId)) as ResolvedClip | null;
		if (!clip) return null;

		// Inline text editors can store resolved content alongside a binding.
		const bindings = this.document.getClipBindings(clipId);
		if (bindings) {
			for (const [path, { placeholder }] of bindings) setNestedValue(clip, path, placeholder);
		}
		return clip;
	}

	/**
	 * Get the text content from the template clip (with merge field placeholders).
	 * @internal
	 */
	public getTemplateClipText(trackIdx: number, clipIdx: number): string | null {
		const templateClip = this.getTemplateClip(trackIdx, clipIdx);
		if (!templateClip) return null;
		const asset = templateClip.asset as { text?: string } | undefined;
		return asset?.text ?? null;
	}

	// ─── Luma Mask API ──────────────────────────────────────────────────────────

	/**
	 * @internal Every luma that masks the clip, in track order.
	 */
	public getLumasForClip(clip: Player): Player[] {
		const at = this.findClipIndices(clip);
		return at ? findLumasForContent(this.tracks[at.trackIndex], clip, lumaClipId => this.getContentClipIdForLuma(lumaClipId)) : [];
	}

	/**
	 * Get the content clip ID for a luma clip.
	 * @internal
	 */
	public getContentClipIdForLuma(lumaClipId: string): string | null {
		return this.lumaContentRelations.get(lumaClipId) ?? null;
	}

	/**
	 * Set a luma→content relationship.
	 * @internal Used by commands for managing luma attachments
	 */
	public setLumaContentRelationship(lumaClipId: string, contentClipId: string): void {
		this.lumaContentRelations.set(lumaClipId, contentClipId);
	}

	/**
	 * Clear a luma→content relationship.
	 * @internal Used by commands for managing luma attachments
	 */
	public clearLumaContentRelationship(lumaClipId: string): void {
		this.lumaContentRelations.delete(lumaClipId);
	}

	/**
	 * Get the luma→content relationship for a luma clip.
	 * @internal Used by commands for managing luma attachments
	 */
	public getLumaContentRelationship(lumaClipId: string): string | undefined {
		return this.lumaContentRelations.get(lumaClipId);
	}

	/**
	 * Normalize luma attachments after loading.
	 * @internal
	 */
	public normalizeLumaAttachments(): void {
		const frame = 1 / this.getOutputFps() - TIME_EPSILON;
		const unmeasured = (clip: Player): boolean => {
			const { asset } = clip.clipConfiguration;
			const src = mediaSrc(asset);
			return (
				clip.getTimingIntent().length === "auto" &&
				src !== undefined &&
				(asset.type !== "luma" || inferAssetTypeFromUrl(src) === "video") &&
				!this.timingManager.mediaDurations.has(src)
			);
		};
		let needsResolve = false;

		for (let trackIdx = 0; trackIdx < this.tracks.length; trackIdx += 1) {
			const track = this.tracks[trackIdx];

			for (const player of track) {
				if (player.playerType === PlayerType.Luma) {
					// Find best content match (by overlap, not exact timing)
					const contentPlayer = this.findBestContentMatch(trackIdx, player);
					if (contentPlayer) {
						// Establish luma→content relationship using clip IDs
						if (player.clipId && contentPlayer.clipId) {
							this.lumaContentRelations.set(player.clipId, contentPlayer.clipId);
						}

						// The timeline pairs by exact timing, so rounding is snapped away; a luma that covers part of its clip keeps its times
						const coversClip =
							Math.abs(player.getStart() - contentPlayer.getStart()) < frame && Math.abs(player.getEnd() - contentPlayer.getEnd()) < frame;
						if (coversClip && !unmeasured(player) && !unmeasured(contentPlayer)) {
							const lumaIdx = track.indexOf(player);
							this.document.updateClip(trackIdx, lumaIdx, {
								start: contentPlayer.getStart(),
								length: contentPlayer.getLength()
							});
							needsResolve = true;
						}
					}
				}
			}
		}

		// Single resolve at end → Reconciler syncs all players
		if (needsResolve) {
			this.resolve();
		}
	}

	/**
	 * Find the content clip that best matches a luma (by temporal overlap).
	 */
	private findBestContentMatch(trackIdx: number, lumaPlayer: Player): Player | null {
		const track = this.tracks[trackIdx];
		const lumaStart = lumaPlayer.getStart();
		const lumaEnd = lumaStart + lumaPlayer.getLength();

		let bestMatch: Player | null = null;
		let bestOverlap = 0;

		for (const player of track) {
			if (player.playerType !== PlayerType.Luma) {
				const contentStart = player.getStart();
				const contentEnd = contentStart + player.getLength();
				const overlap = calculateOverlap(lumaStart, lumaEnd, contentStart, contentEnd);

				if (overlap > bestOverlap) {
					bestOverlap = overlap;
					bestMatch = player;
				}
			}
		}

		return bestMatch;
	}

	private lastClipClick: { player: Player; at: number } | null = null;
	private static readonly DoubleClickThresholdMs = 500;

	// ─── Event Listeners ─────────────────────────────────────────────────────────

	private static readonly GenerationConfigTriggers = [
		EditEvent.ClipSelected,
		EditEvent.SelectionCleared,
		EditEvent.EditChanged,
		EditEvent.MergeFieldChanged,
		EditEvent.TimelineUpdated
	] as const;

	private setupGenerationListeners(): void {
		this.internalEvents.on(InternalEvent.Resolved, this.onResolvedForGeneration);
		for (const name of Edit.GenerationConfigTriggers) this.internalEvents.on(name, this.emitGenerationConfig);
	}

	private setupIntentListeners(): void {
		this.internalEvents.on(InternalEvent.CanvasClipClicked, data => {
			const wasSelected = this.getSelectedClipInfo()?.player === data.player;

			if (!wasSelected) {
				this.selectPlayer(data.player);
				this.lastClipClick = null;
				return;
			}

			const now = performance.now();
			const within = this.lastClipClick && now - this.lastClipClick.at <= Edit.DoubleClickThresholdMs;
			if (this.lastClipClick?.player === data.player && within) {
				this.internalEvents.emit(InternalEvent.CanvasClipDoubleClicked, { player: data.player });
				this.lastClipClick = null;
			} else {
				this.lastClipClick = { player: data.player, at: now };
			}
		});

		this.internalEvents.on(InternalEvent.CanvasBackgroundClicked, () => {
			this.clearSelection();
			this.lastClipClick = null;
		});
	}

	// ─── Protected Accessors for Subclasses ─────────────────────────────────────

	/** @internal Get the tracks array for subclass and reconciler access */
	public getTracks(): Player[][] {
		return this.tracks;
	}
}
