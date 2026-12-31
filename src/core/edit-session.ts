import { TIME_EPSILON } from "@animations/keyframe-builder";
import { AdjustmentPlayer } from "@canvas/players/adjustment-player";
import { type Player, PlayerType } from "@canvas/players/player";
import { PlayerFactory } from "@canvas/players/player-factory";
import type { RichTextPlayer } from "@canvas/players/rich-text-player";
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
import { CompositeCommand } from "@core/commands/composite-command";
import { CreateTrackAndMoveClipCommand } from "@core/commands/create-track-and-move-clip-command";
import { DeleteClipCommand } from "@core/commands/delete-clip-command";
import { FitClipsCommand } from "@core/commands/fit-clips-command";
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
import { drawOrder } from "@core/draw-order";
import type { ClipLookupResult, MergeFieldBinding } from "@core/edit-document";
import { EditFiles } from "@core/editing/files";
import { isSeen } from "@core/editing/picture";
import { hear, type Heard } from "@core/editing/sound";
import { isInsideClip, planSplit } from "@core/editing/split-plan";
import { EditEvent, InternalEvent, type EditEventMap, type InternalEventMap } from "@core/events/edit-events";
import { EventEmitter, type ReadonlyEventEmitter } from "@core/events/event-emitter";
import { type Fit, type Fits, type When, fitsOf, startsDue, updatesDue, volumeDue } from "@core/fits";
import { parseFontFamily, resolveGoogleFontUrl } from "@core/fonts/font-config";
import type { GenerationConfig, GenerationStatus, GenerationStatusProvider } from "@core/generation/generation-status";
import { LumaMaskController } from "@core/luma-mask-controller";
import { findContentForLuma, findLumasForContent } from "@core/luma-pairing";
import { checkMerged, keepPlaceholders, MERGE_FIELD_TEST_PATTERN, MergeFieldService } from "@core/merge";
import { calculateSizeFromPreset, OutputSettingsManager } from "@core/output-settings-manager";
import { captureProgressOf, countPendingCaptures, type PendingCaptures } from "@core/pending-captures";
import { SelectionManager } from "@core/selection-manager";
import { GENERATION_TYPE, isAiAsset, promptProperty } from "@core/shared/ai-asset-utils";
import { inferAssetTypeFromUrl } from "@core/shared/asset-utils";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { findCaptionSource, ensureClipAlias } from "@core/shared/source-clip-finder";
import { deepMerge, generateUuid, getNestedValue, isObject, nextFrame, setNestedValue, toLoadUrl } from "@core/shared/utils";
import { calculateTimelineEnd, mediaSrc, resolveAutoStart } from "@core/timing/resolver";
import { type Milliseconds, type Seconds, sec, isAliasReference } from "@core/timing/types";
import { TimingManager } from "@core/timing-manager";
import type { Size, Vector } from "@layouts/geometry";
import { AssetLoader } from "@loaders/asset-loader";
import { FontLoadParser, type LoadedFontFace } from "@loaders/font-load-parser";
import {
	ClipSchema,
	EditSchema,
	EmptyableEditSchema,
	HexColorSchema,
	OutputChangeSchema,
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
import type { RulerFormat } from "@timeline/components/ruler/ruler-component";
import { calculateOverlap } from "@timeline/interaction/interaction-calculations";
import * as pixi from "pixi.js";
import { z } from "zod";

import { type Action, Actions, NOTHING_CHANGED, reasonOf } from "./actions";
import { type EditKeyframes, addKeyframeActions } from "./animations/keyframe-actions";
import { ChangeGroup } from "./change-group";
import type { DropTarget } from "./clip-drag";
import { CommandQueue } from "./commands/command-queue";
import { type LumaTiming, PairLumasCommand } from "./commands/pair-lumas-command";
import { SetFontsCommand } from "./commands/set-fonts-command";
import { SetMergeFieldCommand } from "./commands/set-merge-field-command";
import { SetMergeValueCommand } from "./commands/set-merge-value-command";
import { CommandNoop, CommandSuccess, type EditCommand, type CommandContext, type CommandResult, withoutSelects } from "./commands/types";
import { addEditActions, changeAt } from "./edit-actions";
import { EditDocument, holdsBinding } from "./edit-document";
import { type ClipChanges, type ClipRules, schemaRefusal } from "./editing/clip-changes";
import { type EditorState, EditorStateStore } from "./editor-state";
import { AssetGenerator, type ClipGenerationState } from "./generation/asset-generator";
import { migrateLegacyGeneratedAsset } from "./generation/legacy-asset-migration";
import type { GenerationAssetType, GenerationModelDefinition } from "./generation/model-catalogue";
import { PlayerReconciler } from "./player-reconciler";
import {
	type ClipFrame,
	type PluginCanvasOverlay,
	type PluginCanvasTool,
	type PluginClipDecoration,
	type PluginClipRenderer,
	type PluginGenerator,
	PluginHost,
	type PluginTrackDecoration,
	type PluginTrackHeader,
	type PluginTrackRows,
	type StudioPlugin
} from "./plugins";
import { Registry } from "./registry";
import {
	isDrawable,
	resolve as resolveDocument,
	resolveClip as resolveClipById,
	resolveMergeFieldsIn,
	type SingleClipContext,
	typedMergeValue
} from "./resolver";
import {
	type ClipState,
	type ClipUpdate,
	type EditState,
	type InstalledHooks,
	appendsOf,
	changeSince,
	readState,
	same,
	vetoOf
} from "./transactions";
import { InvalidAssetUrlError, extractClipUrls, extractTrackUrls } from "./url-validation";

/** Internal type for clips with hydrated IDs during edit updates */
type ClipWithId = Clip & { id?: string };

/** What `output.set` changes */
export type OutputChange = Parameters<Edit["setOutput"]>[0] & { destinations?: Destination[] };

export interface Transaction {
	/** Applies the updates as a preview. False when a plugin refuses them, leaving the clip as it was. */
	update(clipId: string, updates: Partial<Clip>): boolean;
	/** @internal Why the last update was refused */
	refusal(): string | undefined;
	/** Settles every update as one history entry, or snaps back when a plugin or the schema refuses it. */
	commit(): Promise<CommandResult>;
	cancel(): void;
}

/** @internal */
export type TimelineZoom = "in" | "out" | "fit" | number;

/** @internal What a loaded timeline does for the UI. Run with a zoom, it zooms. */
export interface TimelineTarget extends Action<TimelineZoom> {
	/** The clip whose block `hit` is in, or null outside this timeline's tracks */
	clipAt(hit: Element): string | null;
	/** The time under a client `x`, or null where `hit` is outside this timeline's ruler and tracks */
	timeAt(hit: Element, x: number): number | null;
}

export interface EditOptions {
	html5Prerender?: "on-load" | "on-play";
	/** Lets the edit have no clips while it is open. A render needs one. */
	allowEmpty?: boolean;
}

/** Why a change to an edit that has gone comes to nothing */
const OVERTAKEN = "Another edit was loaded";
const NOT_IN_GROUP = "Undo and redo can't be one of several actions";
const PROMPT_GONE = "The clip has no prompt any more";

// Strict, so a misspelt option fails like an invalid template instead of being ignored.
const EditOptionsSchema: z.ZodType<EditOptions> = z.strictObject({
	html5Prerender: z.enum(["on-load", "on-play"]).optional(),
	allowEmpty: z.boolean().optional()
});

/** @internal */
export interface Additions {
	updates: readonly ClipUpdate[];
	/** What adds clips or tracks */
	adds: readonly EditCommand[];
}

/** @internal Which way a clip goes among those that show at the same time: past the next track of them, or past all */
export type Layer = "forward" | "backward" | "front" | "back";

/**
 * A clip move: one frame earlier or later along its track, one track up (towards the top) or down, to a start on a track, or over or
 * under the clips that show with it, and still over the track at `above`.
 * @internal
 */
export type ClipMove =
	| { kind: "nudge"; direction: -1 | 1 }
	| { kind: "track"; direction: -1 | 1 }
	| { kind: "place"; start: number; trackIndex: number }
	| { kind: "layer"; to: Layer; above?: number };

/** What a gesture shows on its clips before it commits */
interface Gesture {
	writes(clipId: string): boolean;
	/** Takes the previews off */
	lift(): void;
	/** Puts them back over what the clips have by then. Says whether one is gone, as the edit can't have it any more. */
	putBack(): boolean;
}

/** The value as it is, with what a preview changed since `start` */
const previewOver = (current: unknown, start: unknown, preview: unknown): unknown => {
	if (same(start, preview)) return current;
	const [now = {}, was = {}] = [current, start];
	if (!isObject(now) || !isObject(was) || !isObject(preview)) return preview;
	const values = Object.keys({ ...now, ...was, ...preview }).map(key => [key, previewOver(now[key], was[key], preview[key])]);
	return Object.fromEntries(values.filter(([, value]) => value !== undefined));
};

/** A merge field's value as the schema reads it, which finds a number in text but not an on or off */
const schemaValue = (value: string, path: string): string | boolean => {
	const typed = typedMergeValue(value, path.split(".").at(-1));
	return typeof typed === "boolean" ? typed : value;
};

/** The clip with the updates merged in at every depth. Where an asset of another type can't hold what the old one left, it's the asset as given. */
const withUpdates = (edit: Edit, clip: ResolvedClip, updates: Partial<Clip>): ResolvedClip => {
	// Cast to ResolvedClip - the timing resolver handles "auto"/"end" at runtime
	const merged = deepMerge(structuredClone(clip), updates as unknown as Partial<ResolvedClip>) as ResolvedClip;
	const retyped = merged.asset?.type !== clip.asset?.type;
	return retyped && !edit.check(ResolvedClipSchema, merged).success ? ({ ...merged, asset: updates.asset } as ResolvedClip) : merged;
};

// ─── Edit Session Class ───────────────────────────────────────────────────────

export class Edit {
	// ─── Constants ────────────────────────────────────────────────────────────
	private static readonly MAX_HISTORY_SIZE = 100;
	private static readonly MAX_APPEND_ROUNDS = 8;
	/** @internal */
	public static readonly SEEK_ELAPSED_MARKER = 101 as Milliseconds;

	// ─── Core Configuration ───────────────────────────────────────────────────
	private document: EditDocument;
	private readonly html5Prerender: NonNullable<EditOptions["html5Prerender"]>;
	/** @internal */
	public readonly allowEmpty: boolean;
	/** @internal */
	public size: Size;
	private backgroundColor: string;

	// ─── Primary State ────────────────────────────────────────────────────────
	private tracks: Player[][];
	/** Plays under every track, to the edit's end. No track holds it, so an index never finds it. */
	private soundtrack: Player | null = null;
	public totalDuration: number;
	public isPlaying: boolean;
	/** The part that plays: where it ends, and where the playhead goes back to */
	private range: { to: number; back: number } | null = null;
	private playWallAnchorMs = 0;
	private playTimeAnchorSeconds = 0;
	/** @internal The time the players draw while a thumbnail draws */
	public thumbnailTime: number | null = null;
	private captures: Promise<unknown> = Promise.resolve();

	// ─── Derived State ────────────────────────────────────────────────────────
	private get clips(): Player[] {
		return this.soundtrack ? [...this.tracks.flat(), this.soundtrack] : this.tracks.flat();
	}
	private get schema() {
		return this.allowEmpty ? EmptyableEditSchema : EditSchema;
	}
	/** @internal */
	public get isEmpty(): boolean {
		return this.document.getClipCount() === 0;
	}

	// ─── Services ─────────────────────────────────────────────────────────────
	/** @internal */
	public assetLoader: AssetLoader;
	private internalEvents: EventEmitter<EditEventMap & InternalEventMap>;
	public events: ReadonlyEventEmitter<EditEventMap>;
	private canvas: Canvas | null = null;

	// ─── Subsystems ──────────────────────────────────────────────────────────-
	/** @internal */
	public timingManager!: TimingManager;
	/** @internal */
	public readonly files: EditFiles;
	private lumaMaskController: LumaMaskController;
	private playerReconciler: PlayerReconciler;
	private assetGenerator: AssetGenerator;
	/** The registered generator's plugin, and whether its results keep the prompt */
	private generator?: { plugin: string; keepPrompt: boolean };
	private duckLevels: DuckLevelService;
	/** @internal */
	public generationSettings?: PluginGenerator["onSettings"];
	/** @internal */
	public readonly actions = new Actions();
	/** @internal */
	public readonly editorState = new EditorStateStore();

	public get playbackTime(): number {
		return this.editorState.get().playhead;
	}

	public set playbackTime(seconds: number) {
		this.editorState.set({ playhead: seconds });
	}
	/** @internal */
	public readonly plugins = new PluginHost(this);
	/** @internal */
	public readonly keyframes: EditKeyframes;
	/** @internal */
	public readonly liveAction: ClipChanges["live"];
	/** @internal The ones added last are in use */
	public readonly clipRules = new Registry<ClipRules>();
	/** @internal */
	public readonly canvasOverlays = new Registry<PluginCanvasOverlay>();
	/** @internal */
	public readonly canvasTools = new Registry<Required<PluginCanvasTool>>();
	/** @internal */
	public readonly clipRenderers = new Registry<Required<PluginClipRenderer> & { type: string }>();
	/** @internal */
	public readonly clipDecorations = new Registry<Required<PluginClipDecoration>>();
	/** @internal */
	public readonly trackDecorations = new Registry<Required<PluginTrackDecoration>>();
	/** @internal */
	public readonly trackHeaders = new Registry<Required<PluginTrackHeader>>();
	/** @internal */
	public readonly dropTargets = new Registry<DropTarget>();
	/** @internal A ruler takes the one added last, or the one before where that gives undefined */
	public readonly rulerFormats = new Registry<RulerFormat>();
	/** @internal */
	public readonly trackRows = new Registry<PluginTrackRows>();
	/** @internal Each loaded timeline's zoom and clip blocks. `timeline.zoom` runs the one loaded last. */
	public readonly zoomTargets = new Registry<TimelineTarget>();
	private heldEvents: Array<() => void> | null = null;
	/** The group that has its turn */
	private group: ChangeGroup | null = null;
	/** @internal The group whose step makes the call under way. `within` sets it. */
	public entered: ChangeGroup | null = null;
	private inTransactionHook = false;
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
	/** @internal Aborted by dispose(), for the loads and pastes under way. The next load has one of its own. */
	public life = new AbortController();
	/** What the last load to bring players of its own began with */
	private latestLoad: EditDocument | null = null;
	/** The edit asked for last, which one that waited for a group gives way to */
	private newestLoad?: EditDocument;
	/** The last load begun that hasn't failed */
	private begunLoad: Promise<void> | null = null;
	private lastResolved: ResolvedEdit | null = null;
	/** The gestures with previews on their clips, each on top of those before it, and the edit each one last wrote to */
	private readonly gestures = new Map<Gesture, EditDocument>();
	/** Those that are committed and wait their turn, in the order they land */
	private readonly landing = new Map<Gesture, ChangeGroup | null>();
	/** How the clips were when what goes by them was made to fit: in the edit as it was loaded, and after each command that an undo can go back to */
	private fits = new WeakMap<EditDocument | EditCommand, Fits>();
	/** @internal How each clip sounded when it last did, for those that are muted */
	public heard = new Map<string, Heard>();
	private previewsLifted = false;
	/** Where clips start for as long as a gesture shows a change, as its commit will write it */
	private shownStarts: ReadonlyMap<string, number> = new Map();

	/**
	 * Clip removal reaches the generator the way it reaches the reconciler: from resolved state,
	 * once the mutation is committed. While events are held a removal can still be refused, so it
	 * waits with them. Nothing is emitted in this call: the generator tells its listeners in a microtask.
	 */
	private readonly onResolvedForGeneration = (): void => {
		if (this.heldEvents) {
			this.heldEvents.push(this.onResolvedForGeneration);
			return;
		}
		const live = new Set<string>();
		for (const track of this.getResolvedEdit().timeline.tracks) for (const clip of track.clips) live.add(clip.id);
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
		const { html5Prerender = "on-load", allowEmpty = false } = EditOptionsSchema.parse(options);
		this.html5Prerender = html5Prerender;
		this.allowEmpty = allowEmpty;
		// Validate template eagerly so invalid configs fail at construction time
		this.parse(this.schema, template, template?.merge ?? []);

		this.tracks = [];
		this.playbackTime = sec(0);
		this.totalDuration = sec(0);
		this.isPlaying = false;

		this.document = new EditDocument(template);
		this.mergeFieldService = new MergeFieldService({
			get: () => this.document.getMergeFields(),
			set: fields => this.document.setMergeFields(fields)
		});
		({ size: this.size, backgroundColor: this.backgroundColor } = this.frame);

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
		this.duckLevels = new DuckLevelService(this.internalEvents);
		this.internalEvents.on(InternalEvent.Resolved, this.onResolvedForDucking);
		this.outputSettings = new OutputSettingsManager(this);
		this.selectionManager = new SelectionManager(this);
		this.timingManager = new TimingManager(this);
		this.files = new EditFiles(this.timingManager);
		this.clipRules.on(() => this.fitByRules());

		this.setupIntentListeners();
		this.setupGenerationListeners();
		this.liveAction = addEditActions(this);
		this.keyframes = addKeyframeActions(this);
	}

	/**
	 * Load the edit session.
	 */
	public async load(): Promise<void> {
		const { signal } = this.life;
		this.range = null;
		this.blurClip();
		await this.beginLoad(this.initializeFromDocument("load", signal));
	}

	/** @internal Loads, unless a load has begun, which it waits for */
	public ensureLoaded(): Promise<void> {
		return this.begunLoad ?? this.load();
	}

	private beginLoad(load: Promise<void>): Promise<void> {
		const before = this.begunLoad;
		this.begunLoad = load;
		load.catch(() => {
			if (this.begunLoad === load) this.begunLoad = before;
		});
		return load;
	}

	/**
	 * Initialize runtime from the document. `signal` is of the life the load began in: what it has told of by here can end one.
	 */
	private async initializeFromDocument(source: string, signal: AbortSignal): Promise<void> {
		const { document } = this;
		this.latestLoad = document;
		const isCurrent = () => this.latestLoad === document && !signal.aborted;
		const rawEdit = document.toJSON();

		// 1. Invalidate resolved cache
		this.lastResolved = null;

		// 2. Parse raw edit
		this.parse(this.schema, rawEdit);

		// 3. Load fonts
		await Promise.all((rawEdit.timeline.fonts ?? []).map(font => this.loadFont(this.resolveMergeFields(font.src))));
		if (!isCurrent()) return;

		// 4. Resolve the document
		const resolvedEdit = this.getResolvedEdit();

		// 5. Initialize luma mask controller
		this.lumaMaskController.initialize();

		// 6. Create players
		this.timingManager.loading = true;
		const checks = this.assetLoader.deferredCorsChecks?.slice() ?? [];
		this.assetLoader.deferredCorsChecks = checks;
		try {
			await this.playerReconciler.reconcileInitial(resolvedEdit);
			if (!isCurrent()) return;

			// 7. Resolve async timing (auto-length for videos, etc.)
			await this.timingManager.resolveAllTiming();
		} finally {
			if (isCurrent()) this.timingManager.loading = false;
			if (this.assetLoader.deferredCorsChecks === checks) {
				this.assetLoader.deferredCorsChecks = null;
				for (const check of checks) check();
			}
		}
		if (!isCurrent()) return;

		// 8. Pair each luma with its content once lengths are measured, since pairing goes by time overlap
		await this.normalizeLumaAttachments();
		this.resolve();

		// 9. Update total duration
		this.updateTotalDuration();

		// Players built their dips at step 6, before timing resolved, and a Custom or unmeasurable dip never gets a level to rebuild on.
		this.internalEvents.emit(InternalEvent.DuckLevelsChanged, {});

		// 10. Load soundtrack if present. A load that has taken over brings its own, unless it only changes clips.
		if (isCurrent()) await this.loadSoundtrack();
		if (!isCurrent()) return;

		this.timingManager.noteUnread();
		this.internalEvents.emit(EditEvent.TimelineUpdated, { current: this.getEdit() });
		this.emitEditChanged(source, false);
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
			if (this.range && this.playbackTime >= Math.min(this.range.to, this.totalDuration)) this.seek(this.range.back);
			else if (this.playbackTime === this.totalDuration) this.pause();
		}
	}

	public use<Api>(plugin: StudioPlugin<Api>): Api {
		return this.plugins.use(plugin);
	}

	public removePlugin(name: string): void {
		this.plugins.remove(name);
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

	/** Call it last: disposing the UI can still save text the user has just typed. */
	public dispose(): void {
		this.life.abort();
		this.life = new AbortController();
		this.group?.end("The edit has closed");
		this.group = null;
		this.range = null;
		// Before a plugin's generator goes, which would fail the generations under way
		this.assetGenerator.abortAll();
		this.plugins.dispose();
		this.clearClips();
		this.internalEvents.off(InternalEvent.Resolved, this.onResolvedForGeneration);
		this.internalEvents.off(InternalEvent.Resolved, this.onResolvedForDucking);
		for (const name of Edit.GenerationConfigTriggers) this.internalEvents.off(name, this.emitGenerationConfig);
		this.duckLevels.dispose();
		this.lumaMaskController.dispose();
		this.playerReconciler.dispose();
		this.timingManager.dispose();
		this.files.dispose();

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
		if (this.isEmpty) return;
		this.isPlaying = true;
		this.playWallAnchorMs = performance.now();
		this.playTimeAnchorSeconds = this.playbackTime;
		this.internalEvents.emit(EditEvent.PlaybackPlay);
	}

	/** @internal Plays from `from` to `to`, then puts the playhead back. A pause or a seek ends it there. */
	public playRange(from: number, to: number): void {
		const back = this.range?.back ?? this.playbackTime;
		this.seek(from);
		this.range = { to, back };
		this.play();
	}

	public pause(): void {
		this.isPlaying = false;
		this.range = null;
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
		this.parse(this.schema, edit, edit?.merge ?? []);
		// The schema passes an alias no clip has, which the resolver refuses
		const incoming = new EditDocument(edit);
		resolveDocument(incoming, {
			mergeFields: new MergeFieldService({ get: () => incoming.getMergeFields(), set: () => {} })
		});

		const { signal } = this.life;
		this.newestLoad = incoming;
		if (this.group) await this.endGroups();
		if (signal.aborted || this.newestLoad !== incoming) return;
		// Stop playback before mutating — prevents audio bleed from old players
		this.pause();
		this.blurClip();
		// Either can lead a listener to dispose the edit, and load another
		if (signal.aborted) return;

		const prevDocument = this.document;
		const prevSize = this.size;
		const prevBackgroundColor = this.backgroundColor;
		const prevHistory = this.commandHistory;
		const prevIndex = this.commandIndex;
		const prevLoad = this.latestLoad;
		const prevSoundtrack = this.soundtrack;
		const prevMattes = new Map(this.lumaContentRelations);
		let keepsClips = false;

		try {
			this.lastResolved = null;

			// A load still applying its changes leaves the players part-way to its edit, so this one builds its own
			keepsClips = this.tracks.length > 0 && !this.isBatchingEvents && !this.timingManager.loading && !this.hasStructuralChanges(edit);
			if (keepsClips) {
				// Clone so preserveClipIdsForGranularUpdate doesn't mutate the caller's object
				const cloned = structuredClone(edit);
				this.preserveClipIdsForGranularUpdate(cloned);

				this.document = new EditDocument(cloned);
				this.isBatchingEvents = true;
				await this.applyGranularChanges(cloned, prevDocument.getTracks(), prevDocument.getOutput());
				this.updateTotalDuration();
				this.isBatchingEvents = false;
				this.timingManager.noteUnread();
				this.emitEditChanged("loadEdit:granular", false);
				return;
			}

			this.document = incoming;
			this.commandHistory = [];
			this.commandIndex = -1;
			this.isBatchingEvents = false;

			({ size: this.size, backgroundColor: this.backgroundColor } = this.frame);

			this.updateCanvasForSize();
			this.clearClips();
			this.assetGenerator.abortAll();

			await this.beginLoad(this.initializeFromDocument("loadEdit", signal));
			for (const cmd of prevHistory) cmd.dispose?.();
		} catch (error) {
			await this.endGroups();
			if (signal.aborted) throw error;
			// Restored so the session remains usable for a retry
			this.document = prevDocument;
			this.size = prevSize;
			this.backgroundColor = prevBackgroundColor;
			// A change made under a load that keeps the clips has disposed of what was to redo
			this.commandHistory = keepsClips && this.commandHistory !== prevHistory ? prevHistory.slice(0, prevIndex + 1) : prevHistory;
			this.commandIndex = prevIndex;
			this.latestLoad = prevLoad;
			this.timingManager.loading = false;
			this.lumaContentRelations = prevMattes;
			this.updateCanvasForSize();
			this.resolve();
			// It goes with the clips, and a load under way that found this one begun has left its own to it. The refusal doesn't wait for it to download.
			if (this.soundtrack !== prevSoundtrack || !this.soundtrack)
				this.loadSoundtrack().catch(err => console.warn("The soundtrack couldn't be loaded again:", err));
			this.selectionManager.followEdit();
			this.internalEvents.emit(EditEvent.TimelineUpdated, { current: this.getEdit() });
			throw error;
		} finally {
			this.isBatchingEvents = false;
		}
	}

	/** Takes back what a group has done so far, before the edit it did it to goes */
	private async endGroups(): Promise<void> {
		// The next in the queue begins as one ends
		while (this.group) {
			this.group.end(OVERTAKEN);
			await Promise.allSettled([this.group.turn]);
		}
	}

	/** Puts the document's soundtrack in place of the one that plays */
	private async loadSoundtrack(): Promise<void> {
		if (this.soundtrack) this.disposeClip(this.soundtrack);
		this.soundtrack = null;

		const soundtrack = resolveMergeFieldsIn(this.document.getSoundtrack(), this.mergeFieldService);
		if (!soundtrack?.src) return;

		this.soundtrack = this.createPlayerFromAssetType({
			id: generateUuid(),
			asset: {
				type: "audio",
				src: soundtrack.src,
				effect: soundtrack.effect,
				volume: soundtrack.volume ?? 1
			},
			fit: "crop",
			start: sec(0),
			length: sec(this.totalDuration)
		});
		await this.soundtrack.load();
	}

	/**
	 * Serialise the current edit to plain JSON.
	 */
	public getEdit(options?: { includeIds?: boolean }): EditConfig {
		return this.document.toJSON(options);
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

	/** @internal */
	public registerPluginGenerator(plugin: string, { generate, catalogue, status, onSettings, keepPrompt = false }: PluginGenerator): () => void {
		if (this.generator) throw new Error(`Plugin "${plugin}" cannot register a generator: plugin "${this.generator.plugin}" has one`);
		this.generator = { plugin, keepPrompt };
		this.assetGenerator.register(generate, { catalogue });
		this.generationSettings = onSettings;
		const unregisterStatus = status && this.registerGenerationStatus(status);
		this.internalEvents.emit(InternalEvent.AssetGeneratorChanged);
		return () => {
			unregisterStatus?.();
			this.generationSettings = undefined;
			this.generator = undefined;
			this.assetGenerator.unregister("Generation was cancelled");
			this.internalEvents.emit(InternalEvent.AssetGeneratorChanged);
		};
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
	 * Rejects only when no generator is registered, the clip has nothing to generate from, or
	 * an action that is part of a group calls it.
	 * A generation failure resolves and surfaces as a `clip:generationFailed` event. Removing
	 * the clip, reloading the edit or disposing it resolves writing nothing, and no completed
	 * or failed event follows the `clip:generationStarted` already emitted. Clearing the prompt
	 * writes nothing either, but the event still follows. A second call while one is in flight
	 * for the same clip is ignored.
	 */
	public generateClip(clipId: string): Promise<void> {
		// It can take minutes, which would hold up every other change
		if (this.entered) return Promise.reject(new Error("Generating can't be one of several actions"));
		return this.assetGenerator.generate(clipId);
	}

	private async applyGeneratedSrc(clipId: string, url: string, keep = this.generator?.keepPrompt): Promise<void> {
		if (!this.document.getClipById(clipId)) return;
		const result = await this.changeClip(clipId, ({ clip, trackIndex, clipIndex }) => {
			if (!isAiAsset(clip.asset)) return PROMPT_GONE;
			const initialConfig = structuredClone(clip) as ResolvedClip;
			const migration = migrateLegacyGeneratedAsset(initialConfig.asset, url);
			const asset = migration?.asset ?? { ...initialConfig.asset, src: url };
			// Rendering generates a prompt again, with Shotstack's models only, so the result of another provider drops what generated it
			const { prompt, model, options, ...file } = asset as Record<string, unknown>;
			const finalConfig = { ...initialConfig, asset: keep ? asset : file } as ResolvedClip;
			this.parse(ResolvedClipSchema, finalConfig);
			return new SetUpdatedClipCommand(initialConfig, finalConfig, {
				trackIndex,
				clipIndex,
				bindingPathMoves: keep ? migration?.bindingPathMoves : undefined
			});
		});
		if (result.status === "success" || result.message === PROMPT_GONE) return;
		// A load that keeps the clip keeps its generation going, and one that doesn't has ended it
		if (result.message === OVERTAKEN && this.assetGenerator.getState(clipId)) await this.applyGeneratedSrc(clipId, url, keep);
		else throw new Error(result.message ?? "Could not apply the generated asset");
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
	 * Transient generation state for a clip, or undefined when idle or without a prompt.
	 * Not part of the edit: never saved, never undone, cleared on reload.
	 * @internal
	 */
	public getClipGenerationState(clipId: string): ClipGenerationState | undefined {
		return isAiAsset(this.getResolvedClipById(clipId)?.asset) ? this.assetGenerator.getState(clipId) : undefined;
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
		return this.applyClipUpdate(clipId, updates);
	}

	/**
	 * Remove a clip identified by stable ID.
	 *
	 * Resolves with the command outcome: `success` when the clip was removed, or `noop`
	 * (with a `message`) when no clip matches `clipId` or the deletion was refused —
	 * the timeline keeps at least one clip unless the edit has `allowEmpty`.
	 */
	public deleteClipById(clipId: string): Promise<CommandResult> {
		this.assertWritable();
		return this.enqueue(() => {
			const found = this.document.getClipById(clipId);
			return found ? this.deleteWithMatte(found.trackIndex, found.clipIndex) : this.noClip(`No clip with id ${clipId}`);
		});
	}

	/**
	 * Move a clip identified by stable ID to a different track and/or start time.
	 *
	 * Resolves with the command outcome: `success` when the clip was moved, or `noop`
	 * (with a `message`) when no clip matches `clipId`.
	 */
	public moveClipById(clipId: string, toTrackIndex: number, newStart?: Seconds): Promise<CommandResult> {
		this.assertWritable();
		// Async, so that a start refused at the call rejects too
		const move = async (): Promise<CommandResult> =>
			this.changeClip(clipId, ({ clip, trackIndex, clipIndex }) => {
				const start = newStart ?? clip.start;
				if (typeof start !== "number") {
					throw new Error(
						`moveClipById: clip ${clipId} has a smart-clip start ("${start}"). Pass newStart explicitly or resolve start to a number first.`
					);
				}
				return new MoveClipCommand(trackIndex, clipIndex, toTrackIndex, start as Seconds);
			});
		return move();
	}

	/** @internal Checks a value with those of the `merge` fields in it, which are this edit's unless given */
	public check<T extends z.ZodType>(schema: T, given: unknown, merge: unknown = this.document.getMergeFields()) {
		return checkMerged(schema, given, merge);
	}

	/** @internal Throws what `check` finds */
	public parse(schema: z.ZodType, given: unknown, merge?: unknown): void {
		const { error } = this.check(schema, given, merge);
		if (error) throw error;
	}

	/**
	 * Validates an edit configuration.
	 * @internal
	 */
	public validateEdit(edit: unknown): { valid: boolean; errors: Array<{ path: string; message: string }> } {
		const result = this.check(this.schema, edit, getNestedValue(edit, "merge") ?? []);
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
		this.lastResolved ??= this.computeResolved();
		return this.lastResolved;
	}

	private computeResolved(): ResolvedEdit {
		const isShowing = !this.previewsLifted && !this.isBatchingEvents && [...this.gestures.values()].includes(this.document);
		const { starts, resolved } = startsDue(this, isShowing ? (this.fits.get(this.lastStep) ?? new Map()) : null, "change");
		this.shownStarts = starts;
		resolved.timeline.tracks.forEach(({ clips }) => clips.forEach(clip => this.showFades(clip)));
		return resolved;
	}

	/** @internal The edit worked out with these starts in place of the document's */
	public resolvedWith(
		starts: ReadonlyMap<string, number>,
		mediaDurations: ReadonlyMap<string, number> = this.timingManager.mediaDurations
	): ResolvedEdit {
		return resolveDocument(this.document, { mergeFields: this.mergeFieldService, mediaDurations, starts });
	}

	private get lastStep(): EditDocument | EditCommand {
		return this.group?.made.at(-1) ?? this.commandHistory[this.commandIndex] ?? this.document;
	}

	/** Previews change lengths without a step in the history, so what `settle` writes with the next one shows before that. */
	private showFades(clip: ResolvedClip): void {
		// A loaded edit keeps the volumes it comes with
		const was = this.isBatchingEvents ? undefined : this.fits.get(this.lastStep)?.get(clip.id!);
		const volume = volumeDue(this, clip.id!, clip.length, was);
		if (volume) Object.assign(clip.asset, { volume });
	}

	/** @internal Whether a merge field, an alias or a word says when the clip starts */
	public isStartHeld(clipId: string): boolean {
		return typeof this.document.getTemplateClip(clipId)?.start !== "number";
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
		this.lastResolved = this.computeResolved();
		this.followFrame();
		// Every deletion comes through here, an undone add included
		const { focusedClip } = this.editorState.get();
		if (focusedClip && !this.document.getClipById(focusedClip)) this.blurClip();

		// Emit event for components to react
		this.internalEvents.emit(InternalEvent.Resolved, { edit: this.lastResolved });

		return this.lastResolved;
	}

	/** The size and the background, with merge fields filled in */
	private get frame(): { size: Size; backgroundColor: string } {
		const filled = <T>(value: T): T => resolveMergeFieldsIn(value, this.mergeFieldService);
		const { resolution, aspectRatio } = filled(this.document.getOutput());
		const size = resolution ? calculateSizeFromPreset(resolution, aspectRatio) : filled(this.document.getSize());
		return {
			size: isDrawable(size) ? size : { width: 1280, height: 720 },
			backgroundColor: this.resolveMergeFields(this.document.getBackground() ?? "") || "#000000"
		};
	}

	/** Shows a merge field's new value in the size or the background */
	private followFrame(): void {
		const { size, backgroundColor } = this.frame;
		if (backgroundColor !== this.backgroundColor) {
			this.backgroundColor = backgroundColor;
			this.internalEvents.emit(InternalEvent.ViewportSizeChanged, { ...this.size, backgroundColor });
			this.internalEvents.emit(EditEvent.TimelineBackgroundChanged, { color: backgroundColor });
		}
		if (same(size, this.size)) return;
		this.size = size;
		this.updateCanvasForSize();
		this.internalEvents.emit(EditEvent.OutputResized, size);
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

		// Build single-clip context
		const context: SingleClipContext = {
			mergeFields: this.mergeFieldService,
			mediaDurations: this.timingManager.mediaDurations,
			starts: this.shownStarts,
			previousClipEnd: resolveAutoStart(trackIndex, clipIndex, this.tracks),
			timelineEnd: () => calculateTimelineEnd(this.tracks)
		};

		// Resolve just this one clip
		const result = resolveClipById(this.document, clipId, context);
		if (!result) {
			return false;
		}
		this.showFades(result.resolved);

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
		const end = player.getEnd();
		const updated = this.playerReconciler.updateSinglePlayer(player, result.resolved, result.trackIndex, result.clipIndex);

		// Two kinds of clip go by where this one ends: the next with an "auto" start, and any with an "end" length
		const next = track[clipIndex + 1];
		const nextMoves = next?.getTimingIntent().start === "auto" && next.getStart() !== resolveAutoStart(trackIndex, clipIndex + 1, this.tracks);
		const endMoves = player.getEnd() !== end && this.tracks.flat().some(other => other.getTimingIntent().length === "end");
		// A new player is last on its track until a resolve puts it in its place
		if (updated === "recreate" || nextMoves || endMoves) this.resolve();

		return updated !== false;
	}

	public addClip(trackIdx: number, clip: Clip): Promise<CommandResult> {
		return this.addClipAs(undefined, trackIdx, clip);
	}

	/** @internal `newId` is the clip's own, picked by a caller */
	public async addClipAs(newId: string | undefined, trackIdx: number, clip: Clip): Promise<CommandResult> {
		this.parse(ClipSchema, clip);
		const { document } = this;
		const resume = this.resuming();
		await this.preflightAssetUrls(extractClipUrls(clip));
		// Cast to ResolvedClip - the Player and timing resolver handle "auto"/"end" at runtime
		const command = new AddClipCommand(trackIdx, clip as unknown as ResolvedClip);
		return resume(() => this.executeCommand(command, document, newId));
	}

	public addSvgClip(svgMarkup: string, opts: { trackIndex?: number; start?: Seconds; length?: Seconds } = {}): Promise<CommandResult> {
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
	public addClipFromJson(clipOrJson: Clip | string, opts: { trackIndex?: number; start?: Seconds; length?: Seconds } = {}): Promise<CommandResult> {
		return this.addClipFromJsonAs(undefined, clipOrJson, opts);
	}

	/** @internal */
	public addClipFromJsonAs(newId: string | undefined, ...[clipOrJson, opts = {}]: Parameters<Edit["addClipFromJson"]>): Promise<CommandResult> {
		const given = typeof clipOrJson === "string" ? tryParseClipJson(clipOrJson, this.document.getMergeFields()) : clipOrJson;
		if (!given) {
			return Promise.reject(new Error("addClipFromJson: invalid clip JSON or schema validation failed"));
		}
		const parsed = this.asNewClip(given);

		if (opts.start !== undefined) parsed.start = opts.start;
		if (opts.length !== undefined) parsed.length = opts.length;

		const preferredTrackIdx = opts.trackIndex ?? this.selectionManager.getSelectedClipInfo()?.trackIndex ?? 0;
		return insertClipWithOverlapPolicy(this, preferredTrackIdx, parsed, newId);
	}

	/** @internal A copy with a name of its own, that names only clips of this edit */
	public asNewClip(clip: Clip): Clip {
		const made = structuredClone(clip);
		remintPastedClipIdentity(made as { id?: string; alias?: string });
		pruneMissingDuckReferences(made, documentAliasNames(this.document));

		const asset = made.asset as { type?: string; src?: string } | undefined;
		if (asset?.type === "svg" && typeof asset.src === "string") {
			asset.src = sanitiseSvg(asset.src);
		}
		return made;
	}

	/** Paste one or more Track JSONs onto the timeline as new top tracks. */
	public async addTracksFromJson(tracksOrJson: Track[] | Track | string, opts: { start?: Seconds } = {}): Promise<CommandResult> {
		let tracks: Track[];
		if (typeof tracksOrJson === "string") {
			const parsed = tryParseTracksJson(tracksOrJson, this.document.getMergeFields());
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

		return this.executeCommand(new AddTracksCommand(0, prepared));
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
	 * Whether the clip at `(trackIdx, clipIdx)` can be deleted.
	 */
	public canDeleteClip(trackIdx: number, clipIdx: number): boolean {
		if (this.document.getClipCount() <= 1 && !this.allowEmpty) return false;
		return this.document.getClip(trackIdx, clipIdx) !== null;
	}

	/**
	 * Delete the clip at `(trackIdx, clipIdx)`, along with every luma matte attached to it.
	 *
	 * Resolves with the command outcome for the requested clip: `success` when it was
	 * removed, or `noop` (with a `message`) when there is no clip at that position or the
	 * deletion was refused — the timeline keeps at least one clip unless the edit has `allowEmpty`.
	 */
	public async deleteClip(trackIdx: number, clipIdx: number): Promise<CommandResult> {
		this.assertWritable();
		return this.enqueue(() => this.deleteWithMatte(trackIdx, clipIdx));
	}

	private deleteWithMatte(trackIdx: number, clipIdx: number): CommandResult | Promise<CommandResult> {
		const track = this.tracks[trackIdx];
		if (!track) return CommandNoop(`No track at index ${trackIdx}`);

		const clipToDelete = track[clipIdx];
		if (!clipToDelete) return CommandNoop(`No clip at track ${trackIdx}, index ${clipIdx}`);

		const lumas = this.getLumasForClip(clipToDelete);
		if (lumas.length === 0) return this.runCommand(new DeleteClipCommand(trackIdx, clipIdx));

		// With its lumas gone the content would be the last clip, and a refused step doesn't stop a composite
		if (this.document.getClipCount() <= lumas.length + 1 && !this.allowEmpty) return CommandNoop("Cannot delete the last clip");

		// The lumas go first, the last of them before the others, so only the content's index shifts
		const lumaIndices = lumas.map(luma => track.indexOf(luma)).sort((a, b) => b - a);
		const contentIdx = clipIdx - lumaIndices.filter(index => index < clipIdx).length;
		return this.runCommand(new CompositeCommand([...lumaIndices, contentIdx].map(index => new DeleteClipCommand(trackIdx, index))));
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
		return this.enqueue(() => this.runPlan(this.planTrimToPlayhead(clipId, edge, playhead)));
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

	private async runPlan(plan: { command: EditCommand } | { refused: string }): Promise<CommandResult> {
		return "refused" in plan ? CommandNoop(plan.refused) : this.runCommand(plan.command);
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
	 * @internal Move the clip at `(trackIdx, clipIdx)` a frame along its track, a track up or down, or to a start on a track, with
	 * its attached luma mattes, as one undo step. A matte moves with the clip it masks. What was selected stays selected.
	 *
	 * Resolves with the command outcome: `success` when the clip moved, or `noop` (with a `message` saying why) when it can't.
	 */
	public moveClipWithMatte(trackIdx: number, clipIdx: number, move: ClipMove): Promise<CommandResult> {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		if (!clipId) return Promise.resolve(CommandNoop(`No clip at track ${trackIdx}, index ${clipIdx}`));

		// Planned when the operation reaches the front of the queue, so a repeated call sees the clip the first one left
		return this.enqueue(() => this.runPlan(this.planClipMove(clipId, move)));
	}

	private planClipMove(clipId: string, move: ClipMove): { command: EditCommand } | { refused: string } {
		const found = this.document.getClipById(clipId);
		const selected = this.getPlayerByClipId(clipId);
		if (!found || !selected) return { refused: `No clip with id ${clipId}` };

		// A matte moves with the clip it masks: moved alone, it would snap back to that clip on the next load
		const track = this.tracks[found.trackIndex];
		const relatedId = (lumaClipId: string) => this.getContentClipIdForLuma(lumaClipId);
		const masked = selected.playerType === PlayerType.Luma ? findContentForLuma(track, selected, relatedId) : null;
		const player = masked ?? selected;
		const lumas = this.getLumasForClip(player);
		// A nudge carries the auto starts behind the clip
		const isLuma = player.playerType === PlayerType.Luma;
		const sameKind = track.filter(other => (other.playerType === PlayerType.Luma) === isLuma);
		const followers: Player[] = [];
		if (move.kind === "nudge") {
			for (const next of sameKind.slice(sameKind.indexOf(player) + 1)) {
				if (!next.clipId || this.document.getClipById(next.clipId)?.clip.start !== "auto") break;
				followers.push(next);
			}
		}
		// A move rewrites start, so a start that is smart, an alias or bound to a merge field can't be kept
		if (!player.clipId || this.isStartHeld(player.clipId)) return { refused: "This clip's timing is linked, so it can't be moved" };

		const overlaps = (other: Player, from: number, to: number) => calculateOverlap(from, to, other.getStart(), other.getEnd()) > TIME_EPSILON;
		// A matte overlaps its own clip by design, so only clips of the same kind get in the way
		const inTheWay = (other: Player, from: number, to: number) =>
			other !== player && !followers.includes(other) && (other.playerType === PlayerType.Luma) === isLuma && overlaps(other, from, to);

		const start = player.getStart();
		// The mattes move by the clip's distance, so the earliest of the starts is the one that reaches zero first
		const moving = lumas.filter(luma => luma.clipId && !this.isStartHeld(luma.clipId));
		const earliest = Math.min(start, ...moving.map(luma => luma.getStart()));
		let toTrack = found.trackIndex;
		let addsTrack = false;
		let newStart: number = start;
		if (move.kind === "nudge") {
			const { direction } = move;
			if (direction < 0 && earliest <= TIME_EPSILON) return { refused: "This clip is already at the start" };
			const fps = this.getOutputFps();
			const frames = Math.round(start * fps);
			// Stepping a frame length from a frame boundary would add its rounding error to every nudge
			const stepped = Math.abs(start - frames / fps) <= TIME_EPSILON ? (frames + direction) / fps : start + direction / fps;
			newStart = Math.round((direction < 0 ? Math.max(stepped, start - earliest) : stepped) * 1e6) / 1e6;
		} else if (move.kind === "track") {
			toTrack += move.direction;
			if (toTrack < 0) return { refused: "This clip is already on the top track" };
			if (toTrack >= this.tracks.length) return { refused: "This clip is already on the bottom track" };
		} else if (move.kind === "layer") {
			if (!isSeen(player.clipConfiguration)) return { refused: "Only what shows has a layer" };
			const next = sameKind[sameKind.indexOf(player) + 1];
			if (next?.clipId && this.document.getClipById(next.clipId)?.clip.start === "auto") {
				return { refused: "The next clip starts when this one ends, so it can't change track" };
			}
			const { above = this.tracks.length } = move;
			if (move.above !== undefined && !this.tracks[above]) return { refused: `No track at index ${above}` };
			if (found.trackIndex >= above) return { refused: `This clip isn't over the track at index ${above}` };
			const up = move.to === "forward" || move.to === "front";
			const downwards = this.tracks.flatMap((others, trackIndex) =>
				drawOrder(others)
					.reverse()
					.map(other => ({ other, trackIndex }))
			);
			const onward = up ? downwards.reverse() : downwards;
			const passable = onward
				.slice(onward.findIndex(({ other }) => other === player) + 1)
				.filter(({ other, trackIndex }) => trackIndex < above && isSeen(other.clipConfiguration) && overlaps(other, start, player.getEnd()));
			const past = passable.at(move.to === "front" || move.to === "back" ? -1 : 0)?.trackIndex;
			if (past === undefined) return { refused: `This clip is already at the ${up ? "front" : "back"}` };
			toTrack = up ? past - 1 : past + 1;
			addsTrack = toTrack < 0 || toTrack === above || this.tracks[toTrack].some(other => inTheWay(other, start, player.getEnd()));
			// A new track goes in above the one at its index
			if (addsTrack && up) toTrack = past;
		} else {
			if (!this.tracks[move.trackIndex]) return { refused: `No track at index ${move.trackIndex}` };
			if (!Number.isFinite(move.start)) return { refused: "Not a start" };
			if (move.start - start + earliest < -TIME_EPSILON) return { refused: "This clip can't start before 0" };
			toTrack = move.trackIndex;
			newStart = move.start;
		}

		// The followers move too, so the moving block ends where the last of them will
		const end = (followers.at(-1) ?? player).getEnd() + newStart - start;
		if (!addsTrack && this.tracks[toTrack].some(other => inTheWay(other, newStart, end))) return { refused: "There's no room to move this clip" };

		const from = [found.trackIndex, track.indexOf(player)] as const;
		return {
			command: new MoveClipWithMatteCommand(
				addsTrack ? new CreateTrackAndMoveClipCommand(toTrack, ...from, sec(newStart)) : new MoveClipCommand(...from, toTrack, sec(newStart)),
				player.clipId ?? clipId,
				lumas.flatMap(luma => luma.clipId ?? []),
				clipId
			)
		};
	}

	/**
	 * @internal Copy the clip at `(trackIdx, clipIdx)` to straight after its end, leaving the clipboard alone. Its luma matte isn't copied.
	 */
	public duplicateClip(trackIdx: number, clipIdx: number, newId?: string): Promise<CommandResult | void> {
		const clip = this.getResolvedClip(trackIdx, clipIdx);
		if (!clip) return Promise.resolve();

		return pasteClipAt(this, trackIdx, clip, sec(clip.start + clip.length), newId);
	}

	public async addTrack(trackIdx: number, track: Track): Promise<CommandResult> {
		return this.byAction("track.add", { track, trackIndex: trackIdx }, () => this.parse(TrackSchema, track));
	}

	/** @internal */
	public async insertTrack(trackIdx: number, track: Track): Promise<CommandResult> {
		this.parse(TrackSchema, track);
		const { document } = this;
		const resume = this.resuming();
		await this.preflightAssetUrls(extractTrackUrls(track));

		// Single atomic command — track + all its clips in one undo step.
		const command = new AddTrackCommand(trackIdx, track);
		const result = await resume(() => this.executeCommand(command, document));

		// Auto-link caption clips with unresolved alias sources
		if (result.status === "success") await resume(() => this.autoLinkCaptionSources(command.trackIdx, track.clips));

		return result;
	}

	/** @internal Makes the `updates`, then runs `adds`, as one undo step. A plan can give why there is nothing to do instead. */
	public addWith(plan: () => Additions | string): Promise<CommandResult> {
		this.assertWritable();
		return this.enqueue(() => {
			const planned = plan();
			if (typeof planned === "string") return CommandNoop(planned);
			// They go first: what is added can name what they give, and it moves other clips and tracks along
			const steps = [
				...planned.updates.map(({ id, updates }) => {
					const { clip, trackIndex, clipIndex } = this.document.getClipById(id)!;
					const was = structuredClone(clip) as ResolvedClip;
					return new SetUpdatedClipCommand(was, withUpdates(this, was, updates), { trackIndex, clipIndex });
				}),
				...planned.adds
			];
			return this.runCommand(new CompositeCommand(steps));
		});
	}

	/**
	 * Add a font to the timeline.
	 */
	public async addFont(src: string): Promise<void> {
		await this.byAction("font.add", { src });
	}

	/** @internal */
	public async insertFont(src: string): Promise<CommandResult> {
		const { document } = this;
		// A picker writes the family straight after, so a listed font, or one the edit has, waits on no check
		const known = resolveGoogleFontUrl(this.extractFilenameFromUrl(src) ?? "") === src || document.getFonts().some(font => font.src === src);
		const resume = this.resuming();
		if (!known) await this.preflightAssetUrls([src]);
		const loading = this.loadFont(src);
		const write = async (): Promise<CommandResult> => {
			const fonts = this.document.getFonts();
			if (!fonts.some(font => font.src === src)) return this.writeFonts([...fonts, { src }], "addFont");
			this.emitEditChanged("addFont");
			return CommandSuccess();
		};
		const [, written] = await Promise.all([loading, resume(() => this.enqueue(write, document))]);
		return written;
	}

	/**
	 * Replace timeline fonts wholesale.
	 */
	public async setFonts(fonts: Array<{ src: string }>): Promise<void> {
		const { document } = this;
		const resume = this.resuming();
		await this.preflightAssetUrls(fonts.map(f => f.src));
		await Promise.all(fonts.map(font => this.loadFont(font.src)));
		await resume(() => this.enqueue(() => this.writeFonts(fonts, "setFonts"), document));
	}

	/** A font on its own changes nothing on screen, so it gets no undo step. */
	private async writeFonts(fonts: Array<{ src: string }>, source: string): Promise<CommandResult> {
		const result = await this.runCommand(new SetFontsCommand(this.document.getTimeline().fonts, fonts), { history: false });
		if (result.status === "success") this.emitEditChanged(source);
		return result;
	}

	/**
	 * Auto-link rich-caption clips to the first eligible source clip.
	 * If an alias reference in the caption's src can't be resolved, link it automatically.
	 */
	private async autoLinkCaptionSources(trackIdx: number, clips: Clip[]): Promise<void> {
		const resume = this.resuming();
		for (let c = 0; c < clips.length; c += 1) {
			const clip = clips[c];
			const asset = clip.asset as { type?: string; src?: string };
			if (asset.type === "rich-caption" && isAliasReference(asset.src)) {
				const source = findCaptionSource(this);
				if (source) {
					const alias = await resume(() => ensureClipAlias(this, source.trackIndex, source.clipIndex));
					await resume(() => this.updateClip(trackIdx, c, { asset: { src: `alias://${alias}` } } as Record<string, unknown>));
				}
			}
		}
	}

	public getTrack(trackIdx: number): Track | null {
		// Return from Player array for position-based ordering (matches Player behavior)
		const trackClips = this.tracks.flat().filter((clip: Player) => clip.layer === trackIdx + 1);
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
	 * (with a `message`) when no track is there or the deletion was refused — the timeline
	 * keeps at least one track unless the edit has `allowEmpty`.
	 */
	public deleteTrack(trackIdx: number): Promise<CommandResult> {
		this.assertWritable();
		return this.byAction("track.delete", { trackIndex: trackIdx });
	}

	/**
	 * Undo the most recent command.
	 *
	 * Resolves with the outcome: `success` when a command was undone, or `noop` (with a
	 * `message`) when the history is empty or the command cannot be undone.
	 */
	public undo(): Promise<CommandResult> {
		this.assertWritable();
		if (this.entered) return Promise.resolve(CommandNoop(NOT_IN_GROUP));
		return this.enqueue(async () => {
			if (this.commandIndex < 0) return CommandNoop("Nothing to undo");
			const command = this.commandHistory[this.commandIndex];
			if (!command.undo) return CommandNoop("Command cannot be undone");

			const context = this.createCommandContext();
			const result = await this.inThisEdit(
				() => command.undo!(context),
				() => {
					this.mergeFieldService.refreshBindings(this.document);
					this.backTo(this.commandIndex - 1);

					this.internalEvents.emit(EditEvent.EditUndo, { command: command.name });
					this.emitEditChanged(`undo:${command.name}`);
				}
			);
			return result ?? CommandNoop(OVERTAKEN);
		});
	}

	/**
	 * Re-apply the most recently undone command.
	 *
	 * Resolves with the outcome: `success` when a command was re-applied, or `noop` (with
	 * a `message`) when there is nothing to redo.
	 */
	public redo(): Promise<CommandResult> {
		this.assertWritable();
		if (this.entered) return Promise.resolve(CommandNoop(NOT_IN_GROUP));
		return this.enqueue(async () => {
			if (this.commandIndex >= this.commandHistory.length - 1) return CommandNoop("Nothing to redo");
			const nextIndex = this.commandIndex + 1;
			const command = this.commandHistory[nextIndex];
			const context = this.createCommandContext();
			const result = await this.inThisEdit(
				() => command.execute(context),
				() => {
					this.mergeFieldService.refreshBindings(this.document);
					this.backTo(nextIndex);

					this.internalEvents.emit(EditEvent.EditRedo, { command: command.name });
					this.emitEditChanged(`redo:${command.name}`);
				}
			);
			return result ?? CommandNoop(OVERTAKEN);
		});
	}

	private backTo(index: number): void {
		this.commandIndex = index;
		this.resolve();
		// The length of a file can have come since the step
		this.fitAgain();
	}

	/** True when there is a command to undo (the history pointer is not before the first command). */
	public get canUndo(): boolean {
		return this.commandIndex >= 0;
	}

	/** True when there is a command ahead to redo (the history pointer is not at the latest command). */
	public get canRedo(): boolean {
		return this.commandIndex < this.commandHistory.length - 1;
	}

	/** @internal Moves a clip on the canvas by a distance in pixels */
	public moveOnCanvas(clipId: string, by: (player: Player) => Vector | string): Promise<CommandResult> {
		// A load has its clips before it has their players
		if (!this.getPlayerByClipId(clipId)) return Promise.resolve(this.noClip(`No clip with id ${clipId}`));
		return this.changeClip(clipId, ({ trackIndex, clipIndex }) => {
			const player = this.getPlayerByClipId(clipId)!;
			const delta = by(player);
			if (typeof delta === "string") return delta;
			const clip = structuredClone(this.getResolvedClipById(clipId)!);
			const offset = player.calculateMoveOffset(delta.x, delta.y);
			return new SetUpdatedClipCommand(clip, { ...clip, offset }, { trackIndex, clipIndex });
		});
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
			if (pruned) this.fits.set(this.document, this.fits.get(pruned) ?? new Map());
			this.commandIndex -= 1;
		}
	}

	/**
	 * Merge `updates` into the clip at `(trackIdx, clipIdx)`.
	 *
	 * Resolves with the command outcome: `success` when the clip was updated, or `noop`
	 * (with a `message`) when there is no clip at that position.
	 */
	public updateClip(trackIdx: number, clipIdx: number, updates: Partial<Clip>): Promise<CommandResult> {
		return this.applyClipUpdate(this.document.getClipId(trackIdx, clipIdx), updates, `No clip at track ${trackIdx}, index ${clipIdx}`);
	}

	/**
	 * @internal Writes text typed into a clip as one undo step: the canvas shows its merge fields' values, and the export keeps their placeholders.
	 */
	public updateClipTemplate(trackIdx: number, clipIdx: number, path: string, template: string): Promise<CommandResult> {
		const clipId = this.document.getClipId(trackIdx, clipIdx);
		const written = () => {
			const value = this.resolveMergeFields(template);
			const binding = this.mergeFieldService.isMergeFieldTemplate(template) ? { placeholder: template, resolvedValue: value } : null;
			return { updates: changeAt(this, clipId ?? "", path, value), bindings: { [path]: binding } };
		};
		return this.changeClip(clipId, found => this.planUpdate(found, written()), `No clip at track ${trackIdx}, index ${clipIdx}`);
	}

	/** @internal Sets one property of a clip to what `read` gives when its turn comes, and keeps what the changes ahead wrote beside it */
	public updateClipAt(clipId: string, path: string, read: () => unknown): Promise<CommandResult> {
		return this.changeClip(clipId, found => this.planUpdate(found, { updates: changeAt(this, clipId, path, read()) }));
	}

	private applyClipUpdate(clipId: string | null, given: Partial<Clip>, missing?: string): Promise<CommandResult> {
		// Thrown at the call, as a transaction hook awaits nothing
		this.assertWritable();
		const update = async () => {
			// The caller can go on to change its object
			const updates = structuredClone(deepMerge({}, given as Record<string, unknown>)) as Partial<Clip>;
			return this.changeClip(clipId, found => this.planUpdate(found, { updates }), missing);
		};
		return update();
	}

	/** `written` is for a clip whose updates are in the document but not in its player */
	private planUpdate(
		{ clip, trackIndex, clipIndex }: ClipLookupResult,
		{ updates, bindings, written }: { updates: Partial<Clip>; bindings?: Record<string, MergeFieldBinding | null>; written?: boolean }
	): EditCommand | string {
		const initialConfig = structuredClone(clip) as ResolvedClip;
		const mergedConfig = withUpdates(this, initialConfig, updates);
		if (!bindings && !written && same(initialConfig, mergedConfig)) return NOTHING_CHANGED;

		// Validate the merged clip before applying
		this.parse(ResolvedClipSchema, mergedConfig);
		return new SetUpdatedClipCommand(initialConfig, mergedConfig, { trackIndex, clipIndex, bindings });
	}

	/**
	 * Update clip timing mode and/or values.
	 * @internal Use updateClip() for public API access
	 */
	public updateClipTiming(trackIdx: number, clipIdx: number, params: TimingUpdateParams): Promise<CommandResult> {
		return this.changeClip(
			this.document.getClipId(trackIdx, clipIdx),
			({ trackIndex, clipIndex }) => new UpdateClipTimingCommand(trackIndex, clipIndex, params),
			`No clip at track ${trackIdx}, index ${clipIdx}`
		);
	}

	/** @internal */
	public updateTextContent(clip: Player, newText: string, _initialConfig: ResolvedClip): void {
		this.changeClip(clip.clipId, ({ trackIndex, clipIndex }) => new UpdateTextContentCommand(trackIndex, clipIndex, newText));
	}

	/** @internal */
	public executeEditCommand(command: EditCommand, newId?: string): Promise<CommandResult> {
		return this.executeCommand(command, this.document, newId);
	}

	/** @internal Why a new clip can't have the id its caller picked */
	public getNewIdRefusal(id: unknown): string | undefined {
		if (id === undefined) return undefined;
		// An alias can be made from it, which takes no more than these
		if (typeof id !== "string" || !/^[\w-]+$/.test(id)) return "A clip's id takes letters, digits, - and _";
		return this.document.getClipById(id) ? `Another clip has the id ${id}` : undefined;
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
	 * @internal HEAD-check every external http(s) URL in a payload
	 */
	public async preflightAssetUrls(urls: string[]): Promise<void> {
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
	protected executeCommand(command: EditCommand, document = this.document, newId?: string): Promise<CommandResult> {
		this.assertWritable();
		return this.enqueue(() => {
			// Another clip can have taken it since the call
			const refused = this.getNewIdRefusal(newId);
			return refused === undefined ? this.runCommand(command) : CommandNoop(refused);
		}, document);
	}

	/** @internal Runs the action behind a method, so that what refuses the action refuses the method too. `check` throws for a value that the action refuses in words. */
	public async byAction(name: string, payload: unknown, check?: () => unknown): Promise<CommandResult> {
		check?.();
		const reason = await this.actions.run(name, payload);
		return reason === undefined ? CommandSuccess() : CommandNoop(reason);
	}

	/** @internal Resolves once every change queued so far has landed and told its listeners */
	public changesMade(): Promise<void> {
		return (this.entered?.queue ?? this.commandQueue).enqueue(() => {});
	}

	/** Runs a change when its turn comes, unless the edit it was made for has gone by then, or the group it's in */
	private enqueue(change: () => CommandResult | Promise<CommandResult>, document = this.document, own?: Gesture): Promise<CommandResult> {
		const { entered } = this;
		return (entered?.queue ?? this.commandQueue).enqueue(() => {
			if (this.document !== document) return CommandNoop(OVERTAKEN);
			if (entered?.refused !== undefined) return CommandNoop(entered.refused);
			// Who hears of the change isn't the step that makes it
			return this.within(null, () => this.withoutPreviews(change, { own }));
		});
	}

	/** @internal Makes a call as a step of the group. One that is over, and stayed, takes no more. */
	public within<T>(group: ChangeGroup | null, call: () => T): T {
		const { entered } = this;
		this.entered = group?.over && group.refused === undefined ? null : group;
		try {
			return call();
		} finally {
			this.entered = entered;
		}
	}

	/** @internal For what a step calls once it has waited, which would pass for a change from elsewhere */
	public resuming(): <T>(call: () => T) => T {
		const { entered } = this;
		return call => this.within(entered, call);
	}

	/** @internal Runs each action in turn as one undo step. Resolves to why nothing changed. */
	public async runGroup(steps: readonly { action: string; payload?: unknown }[]): Promise<string | undefined> {
		this.assertWritable();
		let current = "";
		let changed = false;
		const outer = this.entered;
		const group = outer ?? new ChangeGroup(() => `${current} took too long, so nothing changed`);
		const run = async (): Promise<string | undefined> => {
			const resume = this.resuming();
			for (const { action, payload } of steps) {
				if (group.refused !== undefined) return group.refused;
				current = action;
				if (!outer) group.goesOn();
				const reason = await resume(() => this.withoutPreviews(() => this.actions.run(action, payload)));
				if (reason !== undefined && reason !== NOTHING_CHANGED) return `${action}: ${reason}`;
				changed ||= reason === undefined;
				// A run can leave what it changes for later
				await resume(() => this.changesMade());
			}
			return undefined;
		};
		if (!outer) group.turn = this.enqueue(() => this.asOne(group, run));
		const refused = reasonOf(await (outer ? outer.part(run) : group.turn));
		return refused ?? (changed ? undefined : NOTHING_CHANGED);
	}

	/** Runs the group from inside the command queue, as `runCommand` does a command. Its steps are changes that `runCommand` has made by then. */
	private async asOne(group: ChangeGroup, run: () => Promise<string | undefined>): Promise<CommandResult> {
		const hooks = this.plugins.transactionHooks.items();
		const before = hooks.length > 0 ? readState(this.document) : null;
		const kept = this.document.clone();
		const mattes = new Map(this.lumaContentRelations);
		const heard = new Map(this.heard);
		const held = this.editorState.get();
		const appended: EditCommand[] = [];
		const events: Array<() => void> = [];
		const { signal } = this.life;
		const takeBack = async (): Promise<void> => {
			// Out of the group, as fades follow the lengths at the `lastStep`. A load waits for the group until they are undone.
			const steps = group.made.splice(0);
			try {
				await this.rollBack(new CompositeCommand(steps, "group"), appended, mattes, kept, held, group.picked ? undefined : held);
			} finally {
				this.group = null;
			}
			this.heard = heard;
			// They were on screen
			if (steps.length > 0 && !signal.aborted) this.emitEditChanged("rollback:group");
		};
		this.group = group;
		let refusal: string | null | undefined;
		try {
			refusal = await this.holdingEvents(events, async () => {
				const refused = await group.run(() => this.within(group, run));
				if (refused !== undefined || signal.aborted || group.made.length === 0) return refused;
				return this.settle(hooks, before, appended, new Map(this.fits.get(this.lastStep)));
			});
		} catch (error) {
			if (!signal.aborted) await takeBack();
			throw error;
		}
		if (signal.aborted) return CommandNoop(group.refused);
		if (typeof refusal === "string") {
			await takeBack();
			return CommandNoop(refusal);
		}
		this.group = null;
		const changed = group.made.length > 0;
		if (changed) this.pushCommandToHistory(new CompositeCommand([...group.made, ...appended], "group"));
		events.forEach(emit => emit());
		if (changed) this.emitEditChanged("group");
		return CommandSuccess();
	}

	/**
	 * @internal Runs a change on the clips as they are without what gestures preview, so that its undo steps hold none of it.
	 * What the change does after waiting needs this again. `own` is the gesture that the change commits.
	 * A change that will be queued itself is worked out `afterLanding`: on the clips as those that are committed leave them.
	 */
	public withoutPreviews<T>(change: () => T, { own, afterLanding = false }: { own?: Gesture; afterLanding?: boolean } = {}): T {
		const inThisEdit = (): Gesture[] => [...this.gestures.keys()].filter(gesture => this.gestures.get(gesture) === this.document);
		const lifted = inThisEdit();
		if (this.previewsLifted || lifted.every(gesture => gesture === own)) return change();
		const { lastResolved } = this;
		this.previewsLifted = true;
		// The newer one began on top of the older one's preview
		[...lifted].reverse().forEach(gesture => gesture.lift());
		if (this.shownStarts.size > 0) this.resolve();
		const gone: Gesture[] = [];
		const putBack = (gestures: Gesture[]): void => {
			gone.push(...gestures.filter(gesture => gesture.putBack()));
		};
		try {
			if (afterLanding) putBack([...this.landing.keys()].filter(gesture => this.landing.get(gesture) === this.entered));
			return change();
		} finally {
			// What lands first goes under what lands later, and what is open on top
			const all = inThisEdit();
			const layers = [...[...this.landing.keys()].filter(gesture => all.includes(gesture)), ...all.filter(gesture => !this.landing.has(gesture))];
			layers.forEach(gesture => {
				this.gestures.delete(gesture);
				this.gestures.set(gesture, this.document);
			});
			putBack(layers);
			this.previewsLifted = false;
			// A gesture that changes no timing leaves the edit as it was resolved
			if (this.lastResolved !== lastResolved && inThisEdit().length > 0) this.resolve();
			this.updateTotalDuration();
			if (gone.length) this.onceKept(() => this.emitEditChanged("rollback:setUpdatedClip"));
		}
	}

	/**
	 * Plans a change to a clip when its turn comes, as the ones ahead of it can change the clip, move it or delete it.
	 * It's planned at the call too, where a value the clip can't take fails. A plan can give why there is nothing to do instead.
	 */
	private changeClip(
		clipId: string | null,
		plan: (found: ClipLookupResult) => EditCommand | string,
		missing = `No clip with id ${clipId}`
	): Promise<CommandResult> {
		this.assertWritable();
		const find = () => (clipId === null ? null : this.document.getClipById(clipId));
		this.withoutPreviews(() => {
			const found = find();
			if (found) plan(found);
		});
		return this.enqueue(() => {
			const current = find();
			if (!current) return this.noClip(missing);
			const command = plan(current);
			return typeof command === "string" ? CommandNoop(command) : this.runCommand(command);
		});
	}

	private noClip(message: string): CommandResult {
		console.warn(message);
		return CommandNoop(message);
	}

	/**
	 * @internal Sets a merge field's value. It lands at once, outside history, even while a command awaits in the queue.
	 * Plugins can refuse it but not extend it: an appended clip update can wait on media.
	 */
	public updateMergeFieldValueLive(fieldName: string, newValue: string): CommandResult {
		if (!this.mergeFieldService.get(fieldName)) return CommandNoop(`No merge field "${fieldName}"`);
		const command = new SetMergeValueCommand(fieldName, newValue);
		const context = this.createCommandContext();
		const hooks = this.plugins.transactionHooks.items();
		const before = hooks.length > 0 ? readState(this.document) : null;
		const events: Array<() => void> = [];
		const outer = this.heldEvents;
		let result: CommandResult | undefined;
		const refuse = (reason: string): CommandResult => {
			if (result) {
				command.undo(context);
				events.length = 0;
			}
			return CommandNoop(reason);
		};
		// Held apart from the events of a command the queue is part way through
		this.heldEvents = events;
		try {
			this.assertWritable();
			result = command.execute(context);
			const refusal = before && this.inHook(() => vetoOf(hooks, changeSince(before, readState(this.document), "commit")));
			return refusal ? refuse(refusal) : result;
		} catch (error) {
			// Inputs call this as the user types, so a plugin that fails refuses the value rather than throwing into them
			console.warn("Kept the previous merge value after a plugin failed:", error);
			return refuse(error instanceof Error ? error.message : String(error));
		} finally {
			this.heldEvents = outer;
			events.forEach(emit => {
				try {
					emit();
				} catch (error) {
					console.warn("A listener failed on a merge value set live:", error);
				}
			});
			if (result) this.fitLate();
		}
	}

	/**
	 * Clip updates previewed as they arrive and settled as one change, for gestures and sliders.
	 * @internal
	 */
	public beginTransaction(): Transaction {
		const initial = new Map<string, ClipState>();
		const shown = new Map<string, ResolvedClip | null>();
		const written = new Map<string, Set<string>>();
		/** Why the last step wasn't taken */
		let refusal: string | null = null;
		let open = true;
		/** The clips without the previews and with them, while they are off */
		let lifted: [starts: ReadonlyMap<string, ClipState>, previews: ReadonlyMap<string, ClipState>] | null = null;
		const now = () => readState(this.document, new Set(initial.keys())).clips;
		// Other clips follow this one's timing, and a start that is a word can close a circle with them
		const show = (clipId: string): void => {
			const keys = written.get(clipId);
			const retimed = keys?.has("start") || keys?.has("length") || (keys?.has("asset") && this.document.getClipById(clipId)?.clip.length === "auto");
			// A load makes the players itself, and waits for them
			if (retimed && this.getPlayerByClipId(clipId)) this.resolve();
			else this.resolveClip(clipId);
		};
		/** Writes the clip, and says whether the edit resolves with it */
		const restore = (state: ClipState, clipId: string): boolean => {
			const found = this.document.getClipById(clipId);
			if (!found) return true;
			// The clip binds its own placeholders again, and none that a preview wrote
			this.document.clearClipBindings(clipId);
			this.document.replaceClipProperties(found.trackIndex, found.clipIndex, structuredClone(state.clip));
			try {
				show(clipId);
				return true;
			} catch {
				return false;
			}
		};
		// A generation can land on a clip mid-gesture, so cancel and undo put back only the keys the gesture wrote
		const startStates = (): Map<string, ClipState> => {
			const states = new Map<string, ClipState>();
			initial.forEach((start, clipId) => {
				const found = this.document.getClipById(clipId);
				if (!found) return;
				const clip: Record<string, unknown> = stripInternalProperties(this.document.templateOf(found.clip));
				const was: Record<string, unknown> = start.clip;
				written.get(clipId)?.forEach(key => {
					if (key in was) clip[key] = structuredClone(was[key]);
					else delete clip[key];
				});
				states.set(clipId, { track: start.track, clip: clip as Clip });
			});
			return states;
		};
		const gesture: Gesture = {
			writes: clipId => written.has(clipId),
			lift: () => {
				lifted = [startStates(), now()];
				lifted[0].forEach(restore);
			},
			putBack: () => {
				const [starts, previews] = lifted ?? [];
				lifted = null;
				if (!starts || !previews) return false;
				let gone = false;
				now().forEach((state, clipId) => {
					initial.set(clipId, state);
					const [start, preview] = [starts.get(clipId), previews.get(clipId)];
					if (!start || !preview) return;
					const over = { ...state, clip: previewOver(state.clip, start.clip, preview.clip) as Clip };
					// The change can take away a clip that the preview follows by alias, and the preview goes with it.
					// An edit that fails without the preview too is for the change to put back.
					if (restore(over, clipId)) return;
					if (restore(state, clipId)) gone = true;
					else restore(over, clipId);
				});
				return gone;
			}
		};

		return {
			update: (clipId, updates) => {
				this.assertWritable();
				// Plugins hear a group once it is done
				const hooks = this.entered ? [] : this.plugins.transactionHooks.items();
				const current = this.document.getClipById(clipId)?.clip;
				if (!open || !current) return false;
				const shared = !this.previewsLifted && [...this.gestures.keys()].some(other => other !== gesture && other.writes(clipId));
				// A caller builds on the clip it sees, and what others preview in it isn't this change's to write
				const seen: Record<string, unknown> | null = shared ? this.document.templateOf(current) : null;
				const given = seen ? keepPlaceholders(updates, this.getResolvedClipById(clipId), seen) : updates;
				const step = (): boolean => {
					// A load since the last step has brought clips of its own
					if (this.gestures.get(gesture) !== this.document) [initial, shown, written].forEach(of => of.clear());
					this.gestures.set(gesture, this.document);
					// A listener can call this while a change has the previews off, and they go off again for the rest of it
					gesture.putBack();
					const previous = readState(this.document, new Set([clipId])).clips.get(clipId)!;
					if (!initial.has(clipId)) {
						initial.set(clipId, previous);
						shown.set(clipId, this.getResolvedClipById(clipId));
					}
					const kept: Record<string, unknown> = keepPlaceholders(given, shown.get(clipId), initial.get(clipId)?.clip);
					const own: Record<string, unknown> = previous.clip;
					Object.keys(kept).forEach(key => {
						if (seen && !same(seen[key], own[key])) kept[key] = previewOver(own[key], seen[key], kept[key]);
					});
					const keys = written.get(clipId) ?? new Set<string>();
					written.set(clipId, keys);
					Object.keys(updates).forEach(key => keys.add(key));
					const found = this.document.getClipById(clipId);
					if (found) this.document.updateClip(found.trackIndex, found.clipIndex, kept);
					refusal = null;
					try {
						show(clipId);
						if (hooks.length > 0) {
							const state = readState(this.document, new Set(initial.keys()));
							refusal = this.inHook(() => vetoOf(hooks, changeSince({ ...state, clips: startStates() }, state, "preview")));
						}
					} catch (error) {
						refusal = error instanceof Error ? error.message : String(error);
						// UI input handlers call this, so what the edit can't resolve or a plugin throws refuses the preview and goes no further
						console.warn("Snapped back a change the edit refused:", error);
					}
					const taken = refusal === null;
					if (!taken) restore(previous, clipId);
					if (this.previewsLifted) gesture.lift();
					return taken;
				};
				return shared ? this.withoutPreviews(step, { afterLanding: true }) : step();
			},
			refusal: () => refusal ?? undefined,
			commit: () => {
				this.assertWritable();
				if (!open) return Promise.resolve(CommandNoop("The transaction has ended"));
				open = false;
				// Dragged back to where it began, a value is its placeholder again, and the field can have changed meanwhile
				this.mergeFieldService.refreshBindings(this.document);
				const document = this.gestures.get(gesture) ?? this.document;
				// Views showed the previews, and no other event tells them the clips went back
				const snappedBack = (): void => {
					if (this.document === document) this.emitEditChanged("rollback:setUpdatedClip");
				};
				this.landing.set(gesture, this.entered);
				const turn = async (): Promise<CommandResult> => {
					this.gestures.delete(gesture);
					if (this.shownStarts.size > 0) this.resolve();
					const gone = gesture.putBack();
					const states = startStates();
					const finals = now();
					const steps = [...states].flatMap(([clipId, was]) => {
						const final = finals.get(clipId)?.clip;
						const found = this.document.getClipById(clipId);
						if (!final || !found || same(was.clip, final)) return [];
						const { trackIndex, clipIndex } = found;
						return [new SetUpdatedClipCommand(was.clip as ResolvedClip, final as ResolvedClip, { trackIndex, clipIndex })];
					});
					if (steps.length === 0) {
						this.playerReconciler.redrawResized();
						if (gone) {
							// The previews of the others are back by then
							await Promise.resolve();
							snappedBack();
						}
						return CommandNoop(refusal ?? NOTHING_CHANGED);
					}
					const result = await this.runCommand(steps.length === 1 ? steps[0] : new CompositeCommand([steps[0], ...steps.slice(1)]), {
						applied: states
					});
					if (result.status !== "success") snappedBack();
					return result;
				};
				const committed = this.enqueue(turn, document, gesture).catch((error: unknown) => {
					console.warn("Snapped back a change the edit refused:", error);
					snappedBack();
					return CommandNoop(error instanceof Error ? error.message : String(error));
				});
				// Its turn never comes in an edit that has gone
				committed.finally(() => {
					this.landing.delete(gesture);
					this.gestures.delete(gesture);
				});
				return committed;
			},
			cancel: () => {
				if (!open) return;
				open = false;
				this.withoutPreviews(() => this.gestures.delete(gesture));
				this.playerReconciler.redrawResized();
			}
		};
	}

	/**
	 * Runs a command as one transaction, from inside the command queue. Plugins may refuse it or append
	 * to it, and every clip a gesture or plugin wrote must pass the API's clip schema. While plugins watch
	 * transactions, its events wait for the commit, and those of a command in several steps for the last step.
	 * Otherwise they go out as the command emits them, which callers that don't await rely on.
	 * `applied` holds the clips' states before a transaction whose updates are already in the document.
	 * Without `history`, undo leaves the change alone and the caller sends any edit:changed.
	 */
	private async runCommand(
		command: EditCommand,
		{ applied, history = true }: { applied?: ReadonlyMap<string, ClipState>; history?: boolean } = {}
	): Promise<CommandResult> {
		const { group } = this;
		const hooks = group ? [] : this.plugins.transactionHooks.items();
		let before: EditState | null = null;
		if (hooks.length > 0) {
			const now = readState(this.document);
			before = applied ? { ...now, clips: new Map([...now.clips, ...applied]) } : now;
		}
		const events: Array<() => void> | null = before || command.stepped ? [] : null;
		const execute = () => command.execute(this.createCommandContext());
		const { document } = this;
		const overtaken = (): boolean => this.document !== document;
		const kept = document.clone();
		const mattes = new Map(this.lumaContentRelations);
		const held = this.editorState.get();
		let result = CommandSuccess();
		try {
			if (!applied) result = await (events ? this.holdingEvents(events, execute) : execute());
		} catch (error) {
			if (overtaken()) return CommandNoop(OVERTAKEN);
			this.restore(kept, held, mattes);
			throw error;
		}
		// The change was to an edit that is gone, and its hooks, events and history would land in the one loaded over it
		if (overtaken()) return CommandNoop(OVERTAKEN);
		if (result.status !== "success") {
			events?.forEach(emit => this.onceKept(emit));
			return result;
		}

		// Read once the command has run, as a file the edit came with can drop them meanwhile
		const was = history && !this.isBatchingEvents ? new Map(this.fits.get(this.lastStep)) : null;
		const appended: EditCommand[] = [];
		let refusal: string | null = null;
		try {
			applied?.forEach((_, clipId) => this.assertClip(clipId));
			const settle = () => this.settle(hooks, before, appended, was);
			if (before || this.updatesDue(was).length > 0) refusal = await (events ? this.holdingEvents(events, settle) : settle());
			// The events of a drag's commit go out once the previews of the others are back
			else if (this.previewsLifted) await Promise.resolve();
		} catch (error) {
			if (!overtaken()) await this.rollBack(command, appended, mattes, kept, held);
			if (overtaken()) return CommandNoop(OVERTAKEN);
			throw error;
		}
		if (refusal && !overtaken()) await this.rollBack(command, appended, mattes, kept, held);
		if (overtaken()) return CommandNoop(OVERTAKEN);
		if (refusal) return CommandNoop(refusal);

		const step = appended.length > 0 ? new CompositeCommand([command, ...appended]) : command;
		if (group) {
			group.made.push(step);
			group.goesOn();
			// The group's next step goes by both
			this.readClips();
			this.selectionManager.followEdit();
		} else if (history) this.pushCommandToHistory(step);
		events?.forEach(emit => this.onceKept(emit));
		if (history) this.emitEditChanged(applied ? `commit:${command.name}` : command.name);
		return result;
	}

	/**
	 * What part of a change gives once `finish` has run, or null when another edit was loaded, or this one disposed, as it waited, whatever it then ran into.
	 * `finish` runs here, as a load can land before the caller hears that the edit was still the same.
	 */
	private async inThisEdit<T>(
		run: () => T | Promise<T>,
		finish: () => void,
		kept = this.document.clone(),
		held = this.editorState.get(),
		mattes = new Map(this.lumaContentRelations)
	): Promise<T | null> {
		const { document, life } = this;
		const gone = (): boolean => this.document !== document || life.signal.aborted;
		let result: T;
		try {
			result = await run();
		} catch (error) {
			if (gone()) return null;
			this.restore(kept, held, mattes);
			this.internalEvents.emit(EditEvent.TimelineUpdated, { current: this.getEdit() });
			throw error;
		}
		if (gone()) return null;
		finish();
		return result;
	}

	/**
	 * A command writes the document before the resolver can refuse it, and one of several steps can have players by then.
	 * Into the same document, as one of its own would pass for another edit.
	 */
	private restore(kept: EditDocument, held: EditorState, mattes: Map<string, string>): void {
		this.withoutPreviews(() => {
			Object.assign(this.document, kept);
			this.resolve();
		});
		this.lumaContentRelations = mattes;
		this.selectionManager.followEdit(held);
	}

	/** While events are held, the change can still be refused: what views follow waits with them */
	private onceKept(tell: () => void): void {
		if (this.heldEvents) this.heldEvents.push(tell);
		else tell();
	}

	private async holdingEvents<T>(events: Array<() => void>, run: () => T | Promise<T>): Promise<T> {
		const outer = this.heldEvents;
		this.heldEvents = events;
		try {
			return await run();
		} finally {
			this.heldEvents = outer;
		}
	}

	/** What a change leaves to do. Nothing follows from one that isn't measured against how the clips were. */
	private updatesDue(was: Fits | null, when: When = "change"): ClipUpdate[] {
		return was ? this.withoutPreviews(() => updatesDue(this, was, when)) : [];
	}

	/** Writes what is due outside the history, where no change of its own made it so. Returns whether anything was. */
	private fitAgain(): boolean {
		const was = this.fits.get(this.lastStep) ?? new Map<string, Fit>();
		return this.withoutPreviews(() => {
			const updates = this.updatesDue(was, "back");
			if (updates.length > 0) new FitClipsCommand(updates).execute(this.createCommandContext());
			return updates.length > 0;
		});
	}

	/** @internal For a file whose length is no change to the edit: nothing goes by how the clips that it moves fitted before it */
	public forgetMoved(src: string): void {
		const { mediaDurations } = this.timingManager;
		const played = (durations: ReadonlyMap<string, number>) => this.resolvedWith(new Map(), durations).timeline.tracks.flatMap(({ clips }) => clips);
		const fits = new Map(this.fits.get(this.lastStep));
		this.withoutPreviews(() => {
			const before = played(new Map([...mediaDurations].filter(([known]) => known !== src)));
			played(mediaDurations).forEach(({ id, start, length }, i) => {
				if (start !== before[i].start || length !== before[i].length) fits.delete(id!);
			});
		});
		// It can move others at another step
		this.fits = new WeakMap([[this.lastStep, fits]]);
	}

	/** @internal Writes what follows from a length or a merge value that came outside the history, once the change under way has landed */
	public fitLate(): void {
		this.enqueue(() => {
			if (this.isBatchingEvents) return CommandNoop();
			if (this.fitAgain()) this.emitEditChanged("fitClips");
			else this.readClips();
			return CommandSuccess();
		}).catch(error => console.warn("A listener failed on a change outside the history:", error));
	}

	/** Which track is the main one goes by the rules, for the change after them too */
	private fitByRules(): void {
		this.enqueue(() => {
			if (this.fits.has(this.lastStep)) this.readClips();
			return CommandSuccess();
		}).catch(error => console.warn("A listener failed on new rules for clips:", error));
	}

	/** Keeps how the clips fit together and how they sound. What is still due stays with what it was made for. */
	private readClips(): void {
		this.withoutPreviews(() => {
			const was = this.fits.get(this.lastStep) ?? new Map<string, Fit>();
			const fits = fitsOf(this);
			this.updatesDue(was, "read").forEach(({ id }) => fits.set(id, was.get(id)!));
			this.fits.set(this.lastStep, fits);
			const clips = this.document.getTracks().map(track => track.clips);
			hear(clips, fits, this.heard);
		});
	}

	/**
	 * What follows a change, onto `appended`, so that one undo takes it all back. What has to hold comes first, and again after each round of what plugins append.
	 * Refusals are next, then appends until no plugin changes anything more. Returns the refusal, if any.
	 */
	private async settle(
		hooks: readonly InstalledHooks[],
		before: EditState | null,
		appended: EditCommand[],
		was: Map<string, Fit> | null
	): Promise<string | null> {
		let asked: object | null = null;
		for (let round = 0; ; round += 1) {
			const updates = this.updatesDue(was);
			if (updates.length > 0) {
				const step = new FitClipsCommand(updates);
				appended.push(step);
				this.withoutPreviews(() => step.execute(this.createCommandContext()));
			}
			if (!before) return null;
			this.withoutPreviews(() => fitsOf(this)).forEach((fit, id) => was?.set(id, fit));
			const change = this.withoutPreviews(() => changeSince(before, readState(this.document), "commit"));
			const refusal = this.inHook(() => vetoOf(hooks, change));
			if (refusal) return refusal;
			const appends = this.inHook(() => appendsOf(hooks, change));
			// What has to hold took back all that the plugins appended, and they ask for the same again
			if (same(asked, { change, appends })) return null;
			asked = { change, appends };
			const plugins = await this.applyAppends(appends, appended);
			if (plugins.size === 0) return null;
			if (round === Edit.MAX_APPEND_ROUNDS) {
				throw new Error(
					`Plugin ${[...plugins].map(plugin => `"${plugin}"`).join(", ")} still appended updates after ${Edit.MAX_APPEND_ROUNDS} rounds`
				);
			}
		}
	}

	/** Runs each update as the command `updateClip` uses, onto `appended`. Each must leave its clip valid. Returns the plugins whose updates changed something. */
	private async applyAppends(appends: ReadonlyArray<{ plugin: string; update: ClipUpdate }>, appended: EditCommand[]): Promise<Set<string>> {
		const { document } = this;
		const plugins = new Set<string>();
		for (const { plugin, update } of appends) {
			const { id, updates } = update;
			const found = this.document.getClipById(id);
			if (!found) throw new Error(`Plugin "${plugin}" appended an update to clip "${id}", which isn't in the edit`);
			const current = this.withoutPreviews(() => structuredClone(this.document.getClipById(id)!.clip)) as ResolvedClip;
			// Copied here, as an update that can't be has to throw before its step is listed
			const next = structuredClone(withUpdates(this, current, updates));
			if (!same(current, next)) {
				const step = new SetUpdatedClipCommand(current, next, found);
				// Listed first, as the resolver can refuse what it has written
				appended.push(step);
				const { status } = await this.withoutPreviews(() => step.execute(this.createCommandContext()));
				if (status !== "success") appended.pop();
				// The rest are for the edit before the one that is loaded
				if (this.document !== document) return new Set();
				if (status === "success") {
					plugins.add(plugin);
					this.withoutPreviews(() => this.assertClip(id, ` after an update from plugin "${plugin}"`));
				}
			}
		}
		return plugins;
	}

	private assertClip(clipId: string, cause = ""): void {
		const found = this.document.getClipById(clipId);
		const parsed = found && this.check(ClipSchema, stripInternalProperties(found.clip));
		if (!found || !parsed || parsed.success) return;
		const [issue] = parsed.error.issues;
		const path = ["timeline", "tracks", found.trackIndex, "clips", found.clipIndex, ...issue.path].join(".");
		throw new Error(`The edit would fail the schema at ${path}${cause}: ${issue.message}`);
	}

	private async rollBack(
		command: EditCommand,
		appended: readonly EditCommand[],
		mattes: Map<string, string>,
		kept: EditDocument,
		held: EditorState,
		selection?: EditorState
	): Promise<void> {
		await this.inThisEdit(
			() =>
				this.holdingEvents([], async () => {
					const context = withoutSelects(this.createCommandContext());
					for (const step of [command, ...appended].reverse()) {
						// Throws once another edit is loaded, which the next step would change
						context.getDocument();
						await this.withoutPreviews(() => step.undo?.(context));
					}
				}),
			() => {
				// A matte gives its clip up as it turns into another kind
				this.lumaContentRelations = mattes;
				// A hook can start generating a clip whose add is then refused
				this.onResolvedForGeneration();
				// Disposing a clip prunes fonts outside the command's own undo
				const { fonts } = kept.getTimeline();
				if (!same(fonts, this.document.getTimeline().fonts)) this.document.replaceFonts(fonts);
				this.mergeFieldService.refreshBindings(this.document);
				// A clip that follows another can show its fades for a length between two steps
				this.resolve();
				this.playerReconciler.redrawResized();
				this.selectionManager.followEdit(selection);
			},
			kept,
			held,
			mattes
		);
	}

	private inHook<T>(run: () => T): T {
		this.inTransactionHook = true;
		try {
			return run();
		} finally {
			this.inTransactionHook = false;
		}
	}

	private assertWritable(): void {
		if (this.inTransactionHook) throw new Error("A transaction hook can't change the edit: return updates from append instead");
	}

	/**
	 * Emits a unified `edit:changed` event after any state mutation. A group sends one for all its steps.
	 * @internal
	 */
	protected emitEditChanged(source: string, ofStep = this.group !== null): void {
		if (this.isBatchingEvents || ofStep) return;
		this.readClips();
		this.selectionManager.followEdit();
		// A plugin can refuse the change until here, after the length is updated
		if (this.isEmpty && this.playbackTime > 0) this.seek(0);
		this.internalEvents.emit(EditEvent.EditChanged, { source, timestamp: Date.now() });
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
		if (JSON.stringify(this.document.getMergeFields() ?? []) !== JSON.stringify(newEdit.merge ?? [])) {
			return true;
		}

		// A merge field new to the output or the background = structural (a step would write its value)
		const was = { ...this.document.getOutput(), background: this.document.getBackground() };
		const isNewField = ([key, value]: [string, unknown]) =>
			MERGE_FIELD_TEST_PATTERN.test(JSON.stringify(value)) && !same(value, was[key as keyof typeof was]);
		if (Object.entries({ ...newEdit.output, background: newEdit.timeline.background }).some(isNewField)) return true;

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
		const { document } = this;
		// Another load can take this one's place while a change waits
		const current = (): boolean => this.document === document;

		// 1. Apply output changes
		if (current() && newOutput?.size && (oldOutput?.size?.width !== newOutput.size.width || oldOutput?.size?.height !== newOutput.size.height)) {
			const width = newOutput.size.width ?? this.size.width;
			const height = newOutput.size.height ?? this.size.height;
			await this.changeOutput({ size: { width, height } });
		}

		if (current() && newOutput?.fps !== undefined && oldOutput?.fps !== newOutput.fps) {
			await this.changeOutput({ fps: newOutput.fps });
		}

		if (current() && newOutput?.format !== undefined && oldOutput?.format !== newOutput.format) {
			await this.changeOutput({ format: newOutput.format });
		}

		if (current() && newOutput?.destinations && JSON.stringify(oldOutput?.destinations) !== JSON.stringify(newOutput.destinations)) {
			await this.changeOutput({ destinations: newOutput.destinations });
		}

		if (current() && newOutput?.resolution !== undefined && oldOutput?.resolution !== newOutput.resolution) {
			await this.changeOutput({ resolution: newOutput.resolution });
		}

		if (current() && newOutput?.aspectRatio !== undefined && oldOutput?.aspectRatio !== newOutput.aspectRatio) {
			await this.changeOutput({ aspectRatio: newOutput.aspectRatio });
		}

		const newBg = this.resolveMergeFields(newEdit.timeline?.background ?? "");
		if (current() && newBg && this.backgroundColor !== newBg) {
			await this.executeCommand(new SetTimelineBackgroundCommand(newBg));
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
				if (current() && JSON.stringify(oldClip) !== JSON.stringify(newClip)) {
					const clipId = this.document.getClipId(trackIdx, clipIdx);
					// eslint-disable-next-line no-await-in-loop -- each clip resolves against the ones before it
					await this.changeClip(clipId, found => this.planUpdate(found, { updates: newClip, written: true }));
				}
			}
		}
	}

	/** @internal */
	protected createCommandContext(): CommandContext {
		const { document } = this;
		// A command that waited can find another edit here, which its later steps would change by place
		const sameDocument = (): EditDocument => {
			if (this.document !== document) throw new Error(OVERTAKEN);
			return document;
		};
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
			addPlayerToContainer: (trackIdx, player) => {
				this.addPlayerToContainer(trackIdx, player);
			},
			createPlayerFromAssetType: clipConfiguration => this.createPlayerFromAssetType(clipConfiguration),
			queueDisposeClip: player => this.queueDisposeClip(player),
			disposeClips: () => this.disposeClips(),
			clearClipError: (trackIdx, clipIdx) => this.onceKept(() => this.clearClipErrorAndShift(trackIdx, clipIdx)),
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
			withoutPreviews: run => this.withoutPreviews(run),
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
			emitEvent: (name, ...args) => this.onceKept(() => (this.internalEvents.emit as EventEmitter<EditEventMap>["emit"])(name, ...args)),
			findClipIndices: player => this.selectionManager.findClipIndices(player),
			getClipAt: (trackIndex, clipIndex) => this.getPlayerClip(trackIndex, clipIndex),
			getSelectedClip: () => this.selectionManager.getSelectedClip(),
			setSelectedClip: clip => {
				// The next step of a group can go by the selection
				if (this.group) this.selectionManager.setSelectedClip(clip);
				else this.onceKept(() => this.selectionManager.setSelectedClip(clip));
			},
			movePlayerToTrackContainer: (player, fromTrackIdx, toTrackIdx) => this.movePlayerToTrackContainer(player, fromTrackIdx, toTrackIdx),
			getEditState: () => this.getResolvedEdit(),
			propagateTimingChanges: (trackIndex, startFromClipIndex) => this.propagateTimingChanges(trackIndex, startFromClipIndex),
			resolveClipAutoLength: clip => this.resolveClipAutoLength(clip),
			getMergeFields: () => this.mergeFieldService,
			keepOutput: () => this.outputSettings.keep(),
			setOutputSize: (width, height) => this.outputSettings.setSize(width, height),
			getOutputFps: () => this.outputSettings.getFps(),
			setOutputFps: fps => this.outputSettings.setFps(fps),
			setOutputFormat: format => this.outputSettings.setFormat(format),
			setOutputResolution: resolution => this.outputSettings.setResolution(resolution),
			setOutputAspectRatio: aspectRatio => this.outputSettings.setAspectRatio(aspectRatio),
			setOutputDestinations: destinations => this.outputSettings.setDestinations(destinations),
			setTimelineBackground: color => this.setTimelineBackgroundInternal(color),
			getDocument: sameDocument,
			getDocumentTrack: trackIdx => this.document?.getTrack(trackIdx) ?? null,
			getDocumentClip: (trackIdx, clipIdx) => sameDocument().getClip(trackIdx, clipIdx),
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

				const player = this.getPlayerClip(trackIdx, clipIdx);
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
				// A deleted luma keeps its relation, for an undo to bring back. One that is another kind of clip gives it up.
				const kept = this.document.getClipById(clip.clipId ?? "")?.clip;
				if (clip.clipId && kept && kept.asset.type !== "luma") this.lumaContentRelations.delete(clip.clipId);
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

	/** Google fonts no rich-text clip uses. Custom fonts stay for the template's sake. */
	private unusedFonts(): Set<string> {
		const used = new Set<string>();
		for (const clip of this.clips) {
			const { asset } = clip.clipConfiguration;
			if (asset && (asset.type === "rich-text" || asset.type === "rich-caption") && asset.font?.family) {
				used.add(asset.font.family);
			}
		}
		const unused = this.document.getFonts().filter(font => {
			const filename = font.src.includes("fonts.gstatic.com") ? this.extractFilenameFromUrl(font.src) : null;
			return filename && !used.has(filename);
		});
		return new Set(unused.map(font => font.src));
	}

	/** Part of whatever disposed the clips, so a command's plugins see it in that command's change. */
	private cleanupUnusedFonts(): void {
		if (!this.document) return;
		this.unusedFonts().forEach(src => this.document.removeFont(src));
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
		const container = clip.getContainer();
		container.parent?.removeChild(container);
		this.assetLoader.unload(clip);
		clip.dispose();
		this.playerReconciler.dropLoad(clip);
	}

	/** @internal */
	protected clearClips(): void {
		for (const clip of this.clips) {
			this.disposeClip(clip);
		}

		this.tracks = [];
		this.soundtrack = null;
		this.playerByClipId.clear();
		this.clipsToDispose.clear();
		this.clipErrors.clear();
		this.lumaContentRelations.clear();

		this.updateTotalDuration();
	}

	/** @internal */
	public updateTotalDuration(): void {
		// Told once the previews are back
		if (this.previewsLifted) return;

		let maxDurationSeconds = 0;

		for (const track of this.tracks) {
			for (const clip of track) {
				// clip.getEnd() returns Seconds
				maxDurationSeconds = Math.max(maxDurationSeconds, clip.getEnd());
			}
		}

		// Store in seconds (consistent with Seconds type)
		const previousDuration = this.totalDuration;
		this.totalDuration = sec(maxDurationSeconds);

		// Emit event if duration changed
		if (previousDuration !== this.totalDuration) {
			this.soundtrack?.setResolvedTiming({ start: sec(0), length: sec(this.totalDuration) });
			this.soundtrack?.reconfigureAfterRestore();
			this.internalEvents.emit(EditEvent.DurationChanged, { duration: this.totalDuration });
		}
	}

	/** @internal */
	public propagateTimingChanges(trackIndex: number, startFromClipIndex: number): void {
		this.timingManager.propagateTimingChanges(trackIndex, startFromClipIndex);
	}

	/** @internal */
	public async resolveClipAutoLength(clip: Player): Promise<void> {
		if (clip.getTimingIntent().length === "auto") await this.timingManager.measureAutoLength(clip.clipConfiguration.asset);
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
				if (this.clips.includes(player)) throw error;
			});
		return player;
	}

	/** @internal */
	public selectClip(trackIndex: number, clipIndex: number): void {
		this.selectionManager.selectClip(trackIndex, clipIndex);
	}

	/** @internal – Visual focus without selection change or public event. */
	public focusClip(trackIndex: number, clipIndex: number): void {
		this.plugins.focusOwner = null;
		this.editorState.set({ focusedClip: this.getClipId(trackIndex, clipIndex) });
		this.internalEvents.emit(InternalEvent.ClipFocused, { trackIndex, clipIndex });
	}

	/** @internal – Clear visual focus. */
	public blurClip(): void {
		this.plugins.focusOwner = null;
		this.editorState.set({ focusedClip: null });
		this.internalEvents.emit(InternalEvent.ClipBlurred);
	}

	/** @internal Unknown ids are skipped. */
	public selectClips(clipIds: readonly string[]): void {
		this.selectionManager.selectPlayers(clipIds.flatMap(clipId => this.getPlayerByClipId(clipId) ?? []));
	}

	/** @internal */
	public clearSelection(): void {
		this.picks();
		this.selectionManager.clearSelection();
	}

	/** @internal What is selected by hand stays when the group under way is taken back */
	public picks(): void {
		if (this.group && !this.entered) this.group.picked = true;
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
	public pasteClip(start = this.playbackTime as Seconds): Promise<CommandResult | void> {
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
	public selectPlayer(player: Player): void {
		this.selectionManager.selectPlayer(player);
	}

	/** @internal The selected player even when its track is gone, which `getSelectedClipInfo` reports as no selection. */
	public getSelectedPlayer(): Player | null {
		return this.selectionManager.getSelectedClip();
	}

	/** @internal */
	public setCanvas(canvas: Canvas | null): void {
		this.canvas = canvas;
		// A capture can ask for a frame before the canvas's first tick
		this.lumaMaskController.update();
	}

	/** @internal */
	public getCanvas(): Canvas | null {
		return this.canvas;
	}

	/**
	 * The clip's on-screen rectangle in CSS pixels, relative to the top-left
	 * of the canvas element. Returns null when the clip draws nothing at the
	 * current playhead, such as outside its time or before it loads, or only
	 * makes sound. Lets an external overlay anchor UI (e.g. a coach-mark) to a
	 * clip; the caller adds `getCanvasElement().getBoundingClientRect()` to
	 * convert to viewport coordinates. Clips animate and move with zoom, so
	 * recompute per animation frame.
	 * @internal
	 */
	public getClipViewportRect(trackIndex: number, clipIndex: number): { left: number; top: number; width: number; height: number } | null {
		const player = this.getPlayerClip(trackIndex, clipIndex);
		if (!player || !player.isActive() || !this.canvas) return null;
		// The stage's units are CSS pixels at any renderer resolution
		const { x: left, y: top, width, height } = player.getContainer().getBounds();
		return width || height ? { left, top, width, height } : null;
	}

	/** @internal Where the clip sits at the playhead, or null for a clip that only makes sound */
	public getClipFrame(clipId: string): ClipFrame | null {
		const player = this.getPlayerByClipId(clipId);
		if (!player || ["audio", "text-to-speech"].includes(player.clipConfiguration.asset.type)) return null;
		// A thumbnail holds the players at its own time while it draws
		const { thumbnailTime } = this;
		this.thumbnailTime = null;
		try {
			return player.getFrame();
		} finally {
			this.thumbnailTime = thumbnailTime;
		}
	}

	/** @internal The clip on top at a client point on the canvas, or null where none shows */
	public getClipIdAt(clientX: number, clientY: number): string | null {
		for (let node = this.canvas?.hitTest(clientX, clientY) ?? null; node; node = node.parent) {
			const player = this.clips.find(clip => clip.getContainer() === node);
			if (player) return player.clipId;
		}
		return null;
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

	private setOutputBy(change: OutputChange): Promise<CommandResult> {
		this.assertWritable();
		return this.byAction("output.set", change, () => OutputChangeSchema.parse(change));
	}

	/** @internal As one undo step */
	public async changeOutput(change: OutputChange): Promise<CommandResult> {
		const { size, resolution, format, fps, aspectRatio, destinations } = change;
		const steps: EditCommand[] = [
			...(size ? [new SetOutputSizeCommand(size.width, size.height)] : []),
			...(resolution !== undefined ? [new SetOutputResolutionCommand(resolution)] : []),
			...(format !== undefined ? [new SetOutputFormatCommand(format)] : []),
			...(fps !== undefined ? [new SetOutputFpsCommand(fps)] : []),
			...(aspectRatio !== undefined ? [new SetOutputAspectRatioCommand(aspectRatio)] : []),
			...(destinations ? [new SetOutputDestinationsCommand(destinations)] : [])
		];
		// A wrapper can take out all there was
		if (steps.length === 0) return CommandNoop();
		OutputChangeSchema.parse(change);
		return this.executeCommand(steps.length === 1 ? steps[0] : new CompositeCommand(steps, "setOutput"));
	}

	public setOutputSize(width: number, height: number): Promise<CommandResult> {
		return this.setOutputBy({ size: { width, height } });
	}

	/** In pixels, whether the output names its size or a resolution */
	public getOutputSize(): { width: number; height: number } {
		const { width, height } = this.size;
		return { width, height };
	}

	public setOutputFps(fps: number): Promise<CommandResult> {
		return this.setOutputBy({ fps });
	}

	/** @internal */
	public getHtml5Prerender(): NonNullable<EditOptions["html5Prerender"]> {
		return this.html5Prerender;
	}

	public getOutputFps(): number {
		return this.outputSettings.getFps();
	}

	public setOutputFormat(format: string): Promise<CommandResult> {
		return this.setOutputBy({ format });
	}

	public getOutputFormat(): string {
		return this.outputSettings.getFormat();
	}

	public setOutputDestinations(destinations: Destination[]): Promise<CommandResult> {
		return this.setOutputBy({ destinations });
	}

	public getOutputDestinations(): Destination[] {
		return this.outputSettings.getDestinations();
	}

	public setOutputResolution(resolution: string): Promise<CommandResult> {
		return this.setOutputBy({ resolution });
	}

	public getOutputResolution(): string | undefined {
		return this.outputSettings.getResolution();
	}

	public setOutputAspectRatio(aspectRatio: string): Promise<CommandResult> {
		return this.setOutputBy({ aspectRatio });
	}

	/**
	 * Resolve once a canvas that is starting can draw, and all in-flight asset loads and redraws at a new size have
	 * finished, including any that begin while it waits. Await before driving playback or
	 * capturing a frame so the canvas shows fully-loaded content rather than a
	 * partially-loaded first frame.
	 * @internal
	 */
	public async whenSettled(): Promise<void> {
		await Promise.allSettled([this.canvas?.loading]);
		await Promise.all(this.plugins.waits.items().map(wait => wait()));
		await this.playerReconciler.whenSettled();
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
		return this.inTurn(() => this.captureStatic(options, opts => this.canvas!.captureFrame(opts)));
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
		return this.inTurn(() => this.captureStatic(options, opts => this.canvas!.captureViewport(opts)));
	}

	/** @internal The edit at `time`, drawn with the playhead left where it is */
	public captureThumbnail(time: number, options: { width?: number; format?: "png" | "jpeg" | "webp"; quality?: number } = {}): Promise<string> {
		return this.inTurn(async () => {
			// Loads wait with the canvas still drawing
			await this.whenSettled();
			const { canvas } = this;
			if (!canvas) throw new Error("canvas.thumbnail: no Canvas is attached — Edit must be mounted to a viewport.");
			const { ticker } = canvas.application;
			const drawing = ticker.started;
			// The screen keeps its last frame while the players stand at another time
			ticker.stop();
			this.thumbnailTime = time;
			try {
				return await this.drawStatic(() => canvas.captureFrame(options));
			} finally {
				this.thumbnailTime = null;
				// Drawing at another time can leave its frame behind, such as a video's position, until the playhead moves
				await this.drawStatic(async () => undefined).finally(() => {
					if (drawing) ticker.start();
				});
			}
		});
	}

	/** @internal Captures and exports share one scene, so each waits for the last */
	public inTurn<T>(capture: () => Promise<T>): Promise<T> {
		const turn = this.captures.then(capture);
		this.captures = turn.catch(() => undefined);
		return turn;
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
		await this.whenSettled();
		if (options.time !== undefined) {
			this.seek(options.time);
			// Yield a frame so players reflect the new playhead before capture reads it.
			await nextFrame();
		}
		return this.drawStatic(() => capture({ format: options.format, quality: options.quality }));
	}

	private async drawStatic<T>(draw: () => Promise<T>): Promise<T> {
		// Asset loads (rich-text/caption text engines, etc.) are started fire-and-forget by the
		// reconciler, so wait for them before capturing — otherwise a snapshot taken right after
		// loadEdit() can read an unloaded or stale frame.
		// Plugins have had their wait before this, as a thumbnail holds the canvas still here.
		await this.playerReconciler.whenSettled();
		// Project html5 frames + drive text/caption renders into the scene for the off-playback capture.
		const activePlayers = this.clips.filter(player => player.isActive());
		try {
			await Promise.all(activePlayers.map(player => player.prepareStaticRender()));
			// Apply playhead-driven visibility, transforms + wipe mask explicitly: the per-frame tick may not
			// run during a static capture (e.g. a hidden document), which would leave them stale.
			this.clips.forEach(player => player.applyPlayheadState());
			this.drawBackdrops();
			return await draw();
		} finally {
			activePlayers.forEach(player => player.endStaticRender());
		}
	}

	/**
	 * Apply several output settings as one undo step.
	 */
	public async setOutput(options: {
		size?: { width: number; height: number };
		resolution?: string;
		format?: string;
		fps?: number;
		aspectRatio?: string;
	}): Promise<void> {
		const { size, resolution, format, fps, aspectRatio } = options;
		const parts = { size: size ? { width: size.width, height: size.height } : undefined, resolution, format, fps, aspectRatio };
		const change = Object.fromEntries(Object.entries(parts).filter(([, value]) => value !== undefined));
		if (Object.keys(change).length > 0) await this.setOutputBy(change);
	}

	public getOutputAspectRatio(): string | undefined {
		return this.outputSettings.getAspectRatio();
	}

	/** @internal */
	public getTimelineFonts(): Array<{ src: string }> {
		return resolveMergeFieldsIn(this.document.getFonts(), this.mergeFieldService);
	}

	/**
	 * Get the font metadata map (URL → parsed binary name and weight).
	 * @internal
	 */
	public getFontMetadata(): ReadonlyMap<string, { baseFamilyName: string; weight: number; italic: boolean; postscriptName?: string }> {
		return this.fontMetadata;
	}

	/** @internal Null while the clip has no rich text font to check */
	public supportsBold(clipId: string): boolean | null {
		const player = this.getPlayerByClipId(clipId);
		return player?.playerType === PlayerType.RichText ? (player as RichTextPlayer).supportsBold() : null;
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

	/** @internal Outside history: undoing it alone would bring back a font nothing uses. */
	public pruneUnusedFonts(): Promise<CommandResult> {
		return this.enqueue(async () => {
			const unused = this.unusedFonts();
			if (unused.size === 0) return CommandNoop("No unused fonts");
			const fonts = this.document.getFonts();
			const left = fonts.filter(font => !unused.has(font.src));
			return this.runCommand(new SetFontsCommand(fonts, left), { history: false });
		});
	}

	public setTimelineBackground(color: string): Promise<CommandResult> {
		this.assertWritable();
		return this.byAction("timeline.background", { color }, () => HexColorSchema.parse(color));
	}

	private setTimelineBackgroundInternal(color: string | undefined): void {
		// An undo can put a placeholder back
		if (color !== undefined && !this.mergeFieldService.isMergeFieldTemplate(color)) HexColorSchema.parse(color);

		// Sync with document layer
		this.document.setBackground(color);
		this.backgroundColor = this.frame.backgroundColor;

		this.internalEvents.emit(InternalEvent.ViewportSizeChanged, {
			width: this.size.width,
			height: this.size.height,
			backgroundColor: this.backgroundColor
		});

		this.internalEvents.emit(EditEvent.TimelineBackgroundChanged, { color: this.backgroundColor });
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
	 * Re-detect merge field placeholders across the document and re-resolve the canvas:
	 * clips that already contain `{{ FIELD }}` placeholders pick up their resolved values
	 * immediately, without a reload.
	 */
	public refreshMergeFields(): void {
		this.document.bindAllMergeFields();
		// resolve() recomputes the resolved edit and emits Resolved — the player
		// reconciler and timeline react to that event and repaint with the new values.
		this.resolve();
	}

	// ─── Merge Field Calls ─────────────────────────────────────────────────────

	/** @internal Puts a merge field on a clip's property, or takes its field off, with the value `read` gives when its turn comes, unless it's refused by then */
	public changeMergeBinding(
		clipId: string,
		path: string,
		fieldName: string | null,
		read: () => { value: string; refused?: string }
	): Promise<CommandResult> {
		return this.changeClip(clipId, () => {
			const { value, refused } = read();
			return refused ?? new SetMergeFieldCommand(clipId, path, fieldName, fieldName ? null : this.getMergeFieldForProperty(clipId, path), value);
		});
	}

	/**
	 * Get the merge field name for a clip property, if any.
	 * @internal
	 */
	public getMergeFieldForProperty(clipId: string, propertyPath: string): string | null {
		const value = getNestedValue(this.document.getTemplateClip(clipId), propertyPath);
		if (typeof value === "string") return this.mergeFieldService.extractFieldName(value);
		return null;
	}

	/** @internal As one history entry, sets a merge field's value, adding the field when it's missing, or removes it when the value is null. */
	public changeMergeValue(fieldName: string, value: string | null): Promise<CommandResult> {
		this.assertWritable();
		return this.enqueue(() => {
			const refused = this.validateMergeFieldValue(fieldName, value);
			return refused ? CommandNoop(refused) : this.runCommand(new SetMergeValueCommand(fieldName, value));
		});
	}

	/**
	 * Check if a value is type-compatible with all properties a merge field is bound to.
	 * Resolves each bound clip with the candidate value, which is never stored, and validates
	 * against ClipSchema — the same Zod schema used at load time.
	 * @internal
	 */
	public validateMergeFieldValue(fieldName: string, value: string | null): string | null {
		return this.withoutPreviews(() => this.mergeValueRefusal(fieldName, value));
	}

	private mergeValueRefusal(fieldName: string, value: string | null): string | null {
		if (value === null) {
			const isUsed = this.mergeFieldService.isInSettings(this.document, fieldName);
			// Clips keep the value they show
			return isUsed ? `The output or the timeline still uses ${fieldName}. Change that setting first` : null;
		}
		const others = (this.document.getMergeFields() ?? []).filter(({ find }) => find !== fieldName);
		const settings = { output: this.document.getOutput(), timeline: { ...this.document.getTimeline(), tracks: [] } };
		const refused = schemaRefusal(settings, [...others, { find: fieldName, replace: value }], EmptyableEditSchema);
		if (refused) return refused;
		const candidate = { name: fieldName, defaultValue: value };
		const clipIds = new Set(this.mergeFieldService.bindingsOf(this.document, fieldName).map(([clipId]) => clipId));
		for (const clipId of clipIds) {
			const lookup = this.document.getClipById(clipId);
			if (lookup) {
				// Each binding's placeholder resolves with the candidate value, set on the clip as the raw string.
				// ClipSchema's z.preprocess handles type coercion (string → number, etc.) during safeParse.
				const clipForValidation = structuredClone(lookup.clip) as Record<string, unknown>;
				this.document.getClipBindings(clipId)?.forEach((binding, path) => {
					if (!holdsBinding(getNestedValue(lookup.clip, path), binding)) return;
					setNestedValue(clipForValidation, path, schemaValue(this.mergeFieldService.resolve(binding.placeholder, candidate), path));
				});

				delete clipForValidation["id"];
				const result = ClipSchema.safeParse(clipForValidation);
				if (!result.success) return result.error.issues[0]?.message ?? "Invalid value";
			}
		}
		return null;
	}

	/**
	 * Check if a value is compatible with a specific clip property via Zod schema validation.
	 * @internal
	 */
	public isValueCompatibleWithClipProperty(clipId: string, propertyPath: string, value: string): boolean {
		const clip = this.getResolvedClipById(clipId);
		if (!clip) return true;

		const testClip = structuredClone(clip) as Record<string, unknown>;
		const given = schemaValue(value, propertyPath);
		setNestedValue(testClip, propertyPath, given);
		// Nothing is written at a path that leads out of the clip
		if (getNestedValue(testClip, propertyPath) !== given) return false;
		delete testClip["id"];
		return ClipSchema.safeParse(testClip).success;
	}

	/**
	 * Track/clip index of the first clip bound to the given merge field, or
	 * null if none. Pairs with `getClipViewportRect` so an overlay can anchor
	 * UI to the clip a variable drives (e.g. a coach-mark on `{{ADDRESS}}`).
	 * @internal
	 */
	public getMergeFieldClipLocation(fieldName: string): { trackIndex: number; clipIndex: number } | null {
		const [bound] = this.mergeFieldService.bindingsOf(this.document, fieldName);
		return bound ? this.getClipPositionById(bound[0]) : null;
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
	public async normalizeLumaAttachments(): Promise<void> {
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
		const timings: LumaTiming[] = [];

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
						const { clipId } = player;
						if (clipId && coversClip && !unmeasured(player) && !unmeasured(contentPlayer))
							timings.push({ clipId, updates: { start: contentPlayer.getStart(), length: contentPlayer.getLength() } });
					}
				}
			}
		}

		if (timings.length > 0) {
			await this.enqueue(() => this.runCommand(new PairLumasCommand(timings), { history: false }));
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
			if (this.getSelectedClipInfo()?.player !== data.player) {
				this.selectPlayer(data.player);
				this.lastClipClick = null;
			}
			const { clipId } = data.player;
			if (clipId) this.internalEvents.emit(InternalEvent.CanvasClicked, { clipId });

			const now = performance.now();
			const within = this.lastClipClick && now - this.lastClipClick.at <= Edit.DoubleClickThresholdMs;
			if (this.lastClipClick?.player === data.player && within) {
				if (clipId) this.actions.gesture("doubleTap", { clipId });
				this.lastClipClick = null;
			} else {
				this.lastClipClick = { player: data.player, at: now };
			}
		});

		this.internalEvents.on(InternalEvent.CanvasBackgroundClicked, () => {
			this.clearSelection();
			this.lastClipClick = null;
			this.internalEvents.emit(InternalEvent.CanvasClicked, { clipId: null });
		});
	}

	// ─── Protected Accessors for Subclasses ─────────────────────────────────────

	/** @internal Get the tracks array for subclass and reconciler access */
	public getTracks(): Player[][] {
		return this.tracks;
	}

	/** @internal Every clip's player, and the soundtrack's */
	public getPlayers(): Player[] {
		return this.clips;
	}
}
