import type { ViewItem } from "@core/areas";
import { CreateTrackMoveAndDetachLumaCommand } from "@core/commands/create-track-move-and-detach-luma-command";
import type { Edit, TimelineTarget } from "@core/edit-session";
import { type ClipLocation, EditEvent, InternalEvent } from "@core/events/edit-events";
import { computeAiAssetNumber, type ResolvedClipWithId } from "@core/shared/ai-asset-utils";
import { inferAssetTypeFromUrl } from "@core/shared/asset-utils";
import { type Seconds, sec } from "@core/timing/types";
import { type LayoutTier, LayoutTierObserver, MAX_PASSES } from "@core/ui/layout-tier";
import { injectShotstackStyles } from "@styles/inject";
import { DEFAULT_PIXELS_PER_SECOND, TIMELINE_PADDING, type ClipRenderer, type ClipInfo } from "@timeline/timeline.types";

import { AreaRows, TRANSPORT_SLOT } from "./area-rows";
import { type ActionBarPlacement, fitsToolbar } from "./components/action-bar/action-bar";
import { BAR_AREAS, BAR_ID, actionBar } from "./components/action-bar/action-bar-plugin";
import { clipMenu } from "./components/clip/clip-menu-plugin";
import { PlayheadComponent } from "./components/playhead/playhead-component";
import { RulerComponent } from "./components/ruler/ruler-component";
import { transport } from "./components/toolbar/transport-plugin";
import { TrackListComponent } from "./components/track/track-list";
import { timeToViewX } from "./interaction/interaction-calculations";
import { InteractionController } from "./interaction/interaction-controller";
import { TimelinePinch } from "./interaction/timeline-pinch";
import { MediaThumbnailRenderer } from "./media-thumbnail-renderer";
import { ThumbnailGenerator } from "./thumbnail-generator";
import { createTimelineResizeHandle, type TimelineResizeHandle } from "./timeline-resize-handle";
import { TimelineStateManager } from "./timeline-state";

const DEFAULT_SNAP_THRESHOLD = 10;
const AREAS: ReadonlySet<string> = new Set(["timeline", "timeline.header", "timeline.transport", "timeline.bottom", "timeline.footer"]);
/** A fling's scroll events keep coming after its finger lifts, so a hold lasts until they have stopped this long */
const HOLD_SETTLE_MS = 150;
/** Phones start a pan once a finger has moved about this far, so a smaller move is still a tap and shows no direction */
const SCRUB_SLOP_PX = 10;
/** A compact timeline shorter than this has no room for its toolbar, ruler, bar and a 52px row */
const FOLD_HEIGHT = 212;
const TRACKS_HEIGHT = 250;
/** Ours, as the `timeline` area's own item. Its view mounts nothing, which is also what a plugin that removes ours leaves. */
const OURS: ViewItem = { id: "timeline", view: { mount: () => undefined, dispose: () => undefined } };

function actionBarPlacement(tier: LayoutTier | undefined, option: TimelineOptions["actionBar"], toolbarWidth: number): ActionBarPlacement {
	if (tier === "compact") return "bottom";
	if (tier === "touch-wide" || option === "always") return fitsToolbar(toolbarWidth, tier !== "desktop") ? "toolbar" : "bottom";
	return "hidden";
}

/** The clip ids the events of one history step named, in order */
interface HistoryStep {
	/** The clip selected at the step's first event, before its commands move the selection */
	selected: string | null;
	ids: string[];
	deleted: boolean;
}

/** The scroll offset that brings `start..end` into a window of `size` by the shortest move; a span wider than the window lines up its start */
function nearestScroll(scroll: number, size: number, start: number, end: number): number {
	if (start < scroll || end - start > size) return start;
	return end > scroll + size ? end - size : scroll;
}

export interface TimelineOptions {
	/** Enable the drag-to-resize handle. Default: true */
	resizable?: boolean;
	/** The touch editing bar: "auto" shows it on touch layouts, "always" on desktop too, "never" not at all. Default: "auto" */
	actionBar?: "auto" | "always" | "never";
}

export class Timeline {
	public readonly element: HTMLElement;
	private readonly container: HTMLElement;
	private readonly options: Required<TimelineOptions>;
	private readonly stateManager: TimelineStateManager;

	// Custom renderers
	private clipRenderers = new Map<string, ClipRenderer>();
	private stopRegistries: (() => void)[] = [];
	private stopDrops: (() => void) | null = null;

	// Media thumbnail generation (video and image)
	private thumbnailGenerator: ThumbnailGenerator;
	private mediaThumbnailRenderer: MediaThumbnailRenderer;

	// Components (stored separately from children for typed access)
	private rulerTracksWrapper: HTMLElement | null = null;
	private ruler: RulerComponent | null = null;
	private trackList: TrackListComponent | null = null;
	private playhead: PlayheadComponent | null = null;
	private playheadGhost: HTMLElement | null = null;
	private feedbackLayer: HTMLElement | null = null;
	private interactionController: InteractionController | null = null;
	private pinch: TimelinePinch | null = null;
	private stopActions: (() => void) | null = null;
	private resizeHandle: TimelineResizeHandle | null = null;
	private layoutTier: LayoutTierObserver | null = null;
	/** Ours as null, or the view a plugin put in the `timeline` area. Undefined until loaded. */
	private shown: ViewItem["view"] | null | undefined;
	private viewHost: HTMLElement | null = null;
	private stopFilling: (() => void) | null = null;
	private zoomTarget: TimelineTarget | null = null;
	private filling = false;
	private stale = false;
	/** The tier turned, and our tracks have still to follow it */
	private turned = false;
	private headerElement: HTMLElement | null = null;
	private bottomElement: HTMLElement | null = null;
	private readonly headerRows = new AreaRows();
	private readonly transportRows = new AreaRows();
	private readonly bottomRows = new AreaRows();
	private readonly footerRows = new AreaRows();
	/** Lets our plugins go. Null once disposed. */
	private release: (() => void) | null;
	private removeZoom: (() => void) | null = null;
	private toolbarObserver: ResizeObserver | null = null;
	private scrollerObserver: ResizeObserver | null = null;
	/** The backs of the headers' column, in the ruler and in the tracks. A press on one is on neither. */
	private readonly headerBacks = [0, 1].map(() => {
		const back = document.createElement("div");
		back.className = "ss-track-headers-back";
		["pointerdown", "click"].forEach(type => back.addEventListener(type, event => event.stopPropagation()));
		return back;
	});
	private landscape: MediaQueryList | null = null;
	private folded = false;
	/** While Tracks is open: the container's inline height from before ("" when the host styles it) and the one Tracks wrote */
	private tracks: { restore: string; wrote: string } | null = null;
	private spanType: string | null = null;
	private spanColor = "";
	private step: HistoryStep | null = null;
	/**
	 * From a touch or key on the tracks, or a wheel on them or the ruler, until their scroll settles. `scrub` is null until the input
	 * shows a direction, true once it goes sideways, and false for any other direction, a pinch or a moved origin.
	 */
	private hold: { down: boolean; scrub: boolean | null; x: number; y: number } | null = null;
	private holdTimer: ReturnType<typeof setTimeout> | undefined;
	private scrubFrame: number | null = null;

	// Hybrid render loop state
	private animationFrameId: number | null = null;
	private isRenderLoopActive = false;
	private lastFrameTime = 0;
	private isInteracting = false;
	private isLoaded = false;

	private thumbnailRenderPending = false;

	// Bound event handlers for cleanup
	private readonly handleTimelineUpdated: () => void;
	private readonly handlePlaybackPlay: () => void;
	private readonly handlePlaybackPause: () => void;
	private readonly handleClipSelected: () => void;
	private readonly handleClipLoadFailed: () => void;
	private readonly handleClipGeneration: () => void;
	private readonly handleClipCapture: () => void;
	private readonly handleClipUpdated: () => void;
	private readonly handleClipFocusChanged: () => void;
	private readonly handleRulerMouseMove: (e: MouseEvent) => void;

	constructor(
		private readonly edit: Edit,
		container: HTMLElement,
		options?: TimelineOptions
	) {
		this.element = document.createElement("div");
		this.element.className = "ss-html-timeline";
		this.container = container;
		this.options = { resizable: true, actionBar: "auto", ...options };

		// Configure root element to fill container
		this.element.style.width = "100%";
		this.element.style.height = "100%";

		// Create state manager with placeholder size (will be updated in load())
		this.stateManager = new TimelineStateManager(edit, {
			width: 800, // placeholder, updated in load()
			height: 300, // placeholder, updated in load()
			pixelsPerSecond: DEFAULT_PIXELS_PER_SECOND
		});
		this.tellZoom();

		// Initialize media thumbnail generation (video and image)
		this.thumbnailGenerator = new ThumbnailGenerator();
		this.mediaThumbnailRenderer = new MediaThumbnailRenderer(this.thumbnailGenerator, () => {
			if (!this.thumbnailRenderPending) {
				this.thumbnailRenderPending = true;
				requestAnimationFrame(() => {
					this.thumbnailRenderPending = false;
					this.requestRender();
				});
			}
		});
		this.clipRenderers.set("video", this.mediaThumbnailRenderer);
		this.clipRenderers.set("image", this.mediaThumbnailRenderer);

		// Bind event handlers
		this.handleTimelineUpdated = () => {
			this.requestRender();
		};
		this.handlePlaybackPlay = () => this.startRenderLoop();
		this.handlePlaybackPause = () => {
			this.stopRenderLoop();
			this.requestRender(); // Final render to update UI with paused state
		};
		this.handleClipSelected = () => this.requestRender();
		this.handleClipLoadFailed = () => {
			this.stateManager.invalidateCache();
			this.requestRender();
		};
		this.handleClipGeneration = () => this.requestRender();
		this.handleClipCapture = () => this.requestRender();
		this.handleClipUpdated = () => this.requestRender();
		this.handleClipFocusChanged = () => this.requestRender();
		this.handleRulerMouseMove = (e: MouseEvent) => {
			if (!this.playheadGhost || !this.rulerTracksWrapper) return;
			const rect = this.rulerTracksWrapper.getBoundingClientRect();
			const scrollX = this.trackList?.element.scrollLeft ?? 0;
			const x = e.clientX - rect.left + scrollX;
			this.playheadGhost.style.left = `${x}px`;
		};
		// Here, so a host can take them out before the timeline loads
		this.release = this.install();
	}

	private install(): () => void {
		const releases: (() => void)[] = [];
		const release = () => releases.forEach(letGo => letGo());
		try {
			[transport(), actionBar(this.edit), clipMenu()].forEach(piece => releases.push(this.edit.plugins.share(piece)));
		} catch (error) {
			release();
			throw error;
		}
		return release;
	}

	/** The timeline loaded last shows the areas. The one before has them back once it goes. */
	private get showsAreas(): boolean {
		return this.edit.zoomTargets.items().at(-1) === this.zoomTarget;
	}

	/** Initialize and mount the timeline */
	public async load(): Promise<void> {
		if (this.isLoaded) return;
		this.release ??= this.install();

		// Inject styles
		injectShotstackStyles();

		// Mount to container first so we can measure
		this.container.appendChild(this.element);
		this.layoutTier = new LayoutTierObserver(this.element, this.container);

		// Get actual size from container
		const rect = this.container.getBoundingClientRect();
		const width = rect.width || 800;
		const height = rect.height || 300;
		this.stateManager.setViewport({ width, height });

		this.zoomTarget = {
			can: zoom => {
				if (this.shown !== null) return "A plugin's timeline is shown";
				if (zoom !== "in" && zoom !== "out" && zoom !== "fit" && !Number.isFinite(zoom)) return 'The zoom is "in", "out", "fit" or pixels per second';
				return undefined;
			},
			run: zoom => {
				if (zoom === "in") return this.zoomIn();
				if (zoom === "out") return this.zoomOut();
				if (zoom !== "fit") return this.setZoom(zoom);
				const viewport = this.stateManager.getViewport();
				// A stationary playhead is centred, so the header's column takes from both halves
				const taken = viewport.stationary ? 2 * viewport.header : viewport.origin + TIMELINE_PADDING;
				this.setZoom((viewport.width - taken) / this.edit.totalDuration);
				return this.scrollTo(sec(0));
			},
			toggleTracks: this.toggleTracks,
			masks: () => this.interactionController,
			clipAt: hit => (this.trackList?.element.contains(hit) && hit.closest<HTMLElement>(".ss-clip")?.dataset["clipId"]) || null
		};
		// A timeline loaded before this one lets its views go here, before they mount in this one
		this.removeZoom = this.edit.zoomTargets.add(this.zoomTarget);
		const stops = [
			this.edit.zoomTargets.on(() => this.fill()),
			this.edit.plugins.on(() => this.fill()),
			this.edit.areas.on(area => {
				if (area === "layout") this.layOutRows();
				else if (AREAS.has(area)) this.fill();
			}),
			this.layoutTier.subscribe(() => {
				this.turned = true;
				this.fill();
			})
		];
		this.stopFilling = () => stops.forEach(stop => stop());
		this.fill();
		this.isLoaded = true;
	}

	/** A view can change what shows as it mounts or leaves, and that change waits for the pass to end */
	private fill(): void {
		if (!this.layoutTier) return;
		if (this.filling) {
			this.stale = true;
			return;
		}
		this.filling = true;
		this.tellZoom();
		// `timeline.pickMask` ends a pick on the timeline loaded last, so the others hold none
		if (!this.showsAreas) this.interactionController?.pickMask(null);
		let closed = false;
		let passes = 0;
		try {
			do {
				this.stale = false;
				passes += 1;
				this.fillTimeline();
				if (this.shown === null) {
					if (this.turned) this.followTier();
					closed = this.fillRows() || closed;
				} else if (this.showsAreas) this.edit.editorState.set({ actionBar: "hidden", folded: false, tracksOpen: false });
			} while (this.stale && passes < MAX_PASSES);
		} finally {
			this.filling = false;
		}
		if (this.stale) console.error("A view changes the timeline's areas each time it mounts, so they stay as they are");
		if (closed) this.announceHeight();
	}

	/** The state has the zoom of the timeline that `timeline.zoom` runs, or while none is loaded, of the one made or zoomed last */
	private tellZoom(): void {
		if (this.showsAreas || this.edit.zoomTargets.items().length === 0)
			this.edit.editorState.set({ timelineZoom: this.stateManager.getViewport().pixelsPerSecond });
	}

	private followTier(): void {
		this.turned = false;
		this.layOutRows();
		this.placeOrigin();
		this.requestRender();
	}

	private layOutRows(): void {
		const tier = this.layoutTier?.tier ?? "desktop";
		this.trackList?.setRows(tier !== "desktop", this.edit.areas.rows(tier));
	}

	/** Ours, or what a plugin put in the `timeline` area for this tier */
	private fillTimeline(): void {
		const [item] = this.edit.areas.items<ViewItem>("timeline", [OURS], this.layoutTier?.tier);
		const next = item === OURS || !this.showsAreas ? null : (item?.view ?? OURS.view);
		if (next === this.shown) return;
		if (this.shown === null) {
			this.stopRenderLoop();
			this.removeEventListeners();
			this.disposeComponents();
		} else if (this.shown) {
			this.shown.dispose();
			this.viewHost?.remove();
		}
		this.shown = next;
		if (next) {
			this.viewHost = this.element.appendChild(document.createElement("div"));
			this.viewHost.className = "ss-timeline-view";
			next.mount(this.viewHost);
		} else {
			this.buildComponents();
			this.setupEventListeners();
			this.draw();
		}
	}

	/** The areas around our tracks. The action bar's place depends on the header's views, so they come first. Returns whether Tracks closed. */
	private fillRows(): boolean {
		const views = (area: string) => (this.showsAreas ? this.edit.areas.items<ViewItem>(area, [], this.layoutTier?.tier).map(({ view }) => view) : []);
		const slot = () => this.headerElement?.querySelector<HTMLElement>(TRANSPORT_SLOT) ?? null;
		const others = (): [AreaRows, HTMLElement | null, ViewItem["view"][]][] => [
			[this.transportRows, slot(), views("timeline.transport")],
			[this.bottomRows, this.bottomElement, views("timeline.bottom")],
			[this.footerRows, this.trackList?.footerElement ?? null, views("timeline.footer")]
		];
		const header = views("timeline.header");
		// Views leave every area before any joins one, as a view in two areas is mounted once
		others().forEach(([rows, host, next]) => rows.keep(host, next));
		this.headerRows.keep(this.headerElement, header);
		this.headerRows.place(header);
		const closed = this.placeActionBar(slot());
		const next = others();
		next.forEach(([rows, host, shown]) => rows.keep(host, shown));
		next.forEach(([rows, , shown]) => rows.place(shown));
		return closed;
	}

	/** Render/draw component to DOM (called each frame after update). @internal */
	public draw(): void {
		// Derive state from Edit on-demand (single source of truth)
		const viewport = this.stateManager.getViewport();
		const playback = this.stateManager.getPlayback();
		const tracks = this.stateManager.getTracks();

		// Update CSS variable for clip/playhead positioning
		this.element.style.setProperty("--ss-timeline-pixels-per-second", String(viewport.pixelsPerSecond));

		this.drawRuler();

		// Update tracks and draw
		this.trackList?.updateTracks(tracks, this.stateManager.getTimelineWidth(), viewport.pixelsPerSecond);
		this.trackList?.draw();

		// Update playhead
		this.playhead?.setTime(playback.time);
		this.playhead?.draw();

		this.drawSpan();
		this.followPlayhead();
	}

	/** Rebuilds the ruler only where something its labels read has changed */
	private readonly drawRuler = (): void => {
		const formats = this.edit.rulerFormats.items();
		const fps = formats.length ? this.edit.getOutputFps() : 0;
		this.ruler?.updateRuler(this.stateManager.getViewport().pixelsPerSecond, this.stateManager.getExtendedDuration(), formats, fps);
		this.ruler?.draw();
	};

	/** Clean up and unmount the timeline */
	public dispose(): void {
		this.stopFilling?.();
		this.stopFilling = null;
		this.shown?.dispose();
		this.shown = undefined;
		this.viewHost?.remove();
		this.viewHost = null;

		// Stop animation loop
		this.stopRenderLoop();

		// Remove event listeners
		this.removeEventListeners();

		// Dispose state manager
		this.stateManager.dispose();

		// Dispose components
		this.disposeComponents();
		this.layoutTier?.dispose();
		this.layoutTier = null;

		// Clean up thumbnail generator
		this.thumbnailGenerator.dispose();

		// Clean up custom renderers
		this.clipRenderers.clear();

		// With this one's views gone, a timeline loaded before it can mount them
		this.removeZoom?.();
		this.removeZoom = null;
		this.release?.();
		this.release = null;

		// Remove DOM
		this.element.remove();

		this.isLoaded = false;
	}

	// ========== Hybrid Render Loop ==========

	/**
	 * Pre-compute AI asset numbers for all clips.
	 */
	private computeAiAssetNumbers(): Map<string, number> {
		const numbers = new Map<string, number>();
		const allClips = this.edit.getResolvedEdit()?.timeline.tracks.flatMap(t => t.clips) ?? [];

		// Compute number for each clip (only AI assets will get numbers)
		for (const clip of allClips) {
			const clipWithId = clip as ResolvedClipWithId;
			if ("id" in clip && typeof clipWithId.id === "string") {
				const number = computeAiAssetNumber(allClips, clipWithId.id);
				if (number !== null) {
					numbers.set(clipWithId.id, number);
				}
			}
		}

		return numbers;
	}

	private setupEventListeners(): void {
		// Each clip redraws, so one a plugin took over goes back to ours
		const redrawClips = () => {
			this.stateManager.invalidateCache();
			this.requestRender();
		};
		this.stopRegistries = [this.edit.clipRenderers, this.edit.clipDecorations, this.edit.clipRows, this.edit.trackDecorations].map(registry =>
			registry.on(redrawClips)
		);
		this.stopRegistries.push(
			this.edit.trackHeaders.on(() => {
				// First, so a cell has its width as it renders
				this.placeOrigin();
				redrawClips();
			})
		);
		this.stopRegistries.push(this.edit.rulerFormats.on(this.drawRuler));

		// Listen for timeline data changes (single render when idle)
		this.edit.events.on(EditEvent.TimelineUpdated, this.handleTimelineUpdated);

		// Listen for granular clip/track events
		this.edit.events.on(EditEvent.ClipAdded, this.handleTimelineUpdated);
		this.edit.events.on(EditEvent.ClipDeleted, this.handleTimelineUpdated);
		this.edit.events.on(EditEvent.ClipRestored, this.handleTimelineUpdated);
		this.edit.events.on(EditEvent.TrackAdded, this.handleTimelineUpdated);
		this.edit.events.on(EditEvent.TrackRemoved, this.handleTimelineUpdated);

		// Listen for playback state changes (start/stop render loop)
		this.edit.events.on(EditEvent.PlaybackPlay, this.handlePlaybackPlay);
		this.edit.events.on(EditEvent.PlaybackPause, this.handlePlaybackPause);

		// Listen for selection changes (from canvas or other sources)
		this.edit.events.on(EditEvent.ClipSelected, this.handleClipSelected);
		this.edit.events.on(EditEvent.SelectionCleared, this.handleClipSelected);

		// Listen for clip updates
		this.edit.events.on(EditEvent.ClipUpdated, this.handleClipUpdated);

		// Listen for clip load failures (to show error badge on timeline)
		this.edit.events.on(EditEvent.ClipLoadFailed, this.handleClipLoadFailed);
		this.edit.assetLoader.loadTracker.on("onAssetLoadInfoUpdated", this.handleClipLoadFailed);
		this.edit.events.on(EditEvent.ClipGenerationStarted, this.handleClipGeneration);
		this.edit.events.on(EditEvent.ClipGenerationCompleted, this.handleClipGeneration);
		this.edit.events.on(EditEvent.ClipGenerationFailed, this.handleClipGeneration);
		this.edit.events.on(EditEvent.ClipCaptureStarted, this.handleClipCapture);
		this.edit.events.on(EditEvent.ClipCaptureCompleted, this.handleClipCapture);
		this.edit.events.on(EditEvent.ClipCaptureFailed, this.handleClipCapture);
		this.edit.getInternalEvents().on(InternalEvent.CaptureProgressChanged, this.handleClipCapture);

		// Listen for focus changes (source popup hover-to-highlight)
		const internal = this.edit.getInternalEvents();
		internal.on(InternalEvent.ClipFocused, this.handleClipFocusChanged);
		internal.on(InternalEvent.ClipBlurred, this.handleClipFocusChanged);

		// A command's clip events end in edit:changed; an undo or redo's end in edit:undo or edit:redo, just before it
		this.edit.events.on(EditEvent.ClipUpdated, this.noteUpdate);
		this.edit.events.on(EditEvent.ClipAdded, this.noteClip);
		this.edit.events.on(EditEvent.ClipRestored, this.noteClip);
		this.edit.events.on(EditEvent.ClipDeleted, this.noteDeletion);
		this.edit.events.on(EditEvent.EditChanged, this.onEditChanged);
		this.edit.events.on(EditEvent.EditUndo, this.revealStep);
		this.edit.events.on(EditEvent.EditRedo, this.revealStep);
	}

	private removeEventListeners(): void {
		this.stopRegistries.forEach(stop => stop());
		this.edit.events.off(EditEvent.ClipUpdated, this.noteUpdate);
		this.edit.events.off(EditEvent.ClipAdded, this.noteClip);
		this.edit.events.off(EditEvent.ClipRestored, this.noteClip);
		this.edit.events.off(EditEvent.ClipDeleted, this.noteDeletion);
		this.edit.events.off(EditEvent.EditChanged, this.onEditChanged);
		this.edit.events.off(EditEvent.EditUndo, this.revealStep);
		this.edit.events.off(EditEvent.EditRedo, this.revealStep);
		this.step = null;

		this.edit.events.off(EditEvent.TimelineUpdated, this.handleTimelineUpdated);
		this.edit.events.off(EditEvent.ClipAdded, this.handleTimelineUpdated);
		this.edit.events.off(EditEvent.ClipDeleted, this.handleTimelineUpdated);
		this.edit.events.off(EditEvent.ClipRestored, this.handleTimelineUpdated);
		this.edit.events.off(EditEvent.TrackAdded, this.handleTimelineUpdated);
		this.edit.events.off(EditEvent.TrackRemoved, this.handleTimelineUpdated);
		this.edit.events.off(EditEvent.PlaybackPlay, this.handlePlaybackPlay);
		this.edit.events.off(EditEvent.PlaybackPause, this.handlePlaybackPause);
		this.edit.events.off(EditEvent.ClipSelected, this.handleClipSelected);
		this.edit.events.off(EditEvent.SelectionCleared, this.handleClipSelected);
		this.edit.events.off(EditEvent.ClipUpdated, this.handleClipUpdated);
		this.edit.events.off(EditEvent.ClipLoadFailed, this.handleClipLoadFailed);
		this.edit.assetLoader.loadTracker.off("onAssetLoadInfoUpdated", this.handleClipLoadFailed);
		this.edit.events.off(EditEvent.ClipGenerationStarted, this.handleClipGeneration);
		this.edit.events.off(EditEvent.ClipGenerationCompleted, this.handleClipGeneration);
		this.edit.events.off(EditEvent.ClipGenerationFailed, this.handleClipGeneration);
		this.edit.events.off(EditEvent.ClipCaptureStarted, this.handleClipCapture);
		this.edit.events.off(EditEvent.ClipCaptureCompleted, this.handleClipCapture);
		this.edit.events.off(EditEvent.ClipCaptureFailed, this.handleClipCapture);
		this.edit.getInternalEvents().off(InternalEvent.CaptureProgressChanged, this.handleClipCapture);

		const internal = this.edit.getInternalEvents();
		internal.off(InternalEvent.ClipFocused, this.handleClipFocusChanged);
		internal.off(InternalEvent.ClipBlurred, this.handleClipFocusChanged);
	}

	private openStep(): HistoryStep {
		this.step ??= { selected: this.edit.getSelectedClipInfo()?.player.clipId ?? null, ids: [], deleted: false };
		return this.step;
	}

	// Events carry positions that later moves shift, so the clip is named by id while its position is right
	private readonly noteClip = ({ trackIndex, clipIndex }: ClipLocation): void => {
		const id = this.edit.getClipId(trackIndex, clipIndex);
		if (!id) return;
		const step = this.openStep();
		step.ids.push(id);
		step.deleted = false;
	};

	private readonly noteUpdate = ({ current }: { current: ClipLocation }): void => this.noteClip(current);

	private readonly noteDeletion = (): void => {
		this.openStep().deleted = true;
	};

	private readonly onEditChanged = (): void => {
		this.step = null;
		// The ruler's labels can read the frame rate, and a load that drops the rate sends no other event
		this.drawRuler();
	};

	/** On a touch layout an undo or redo has no pointer to show what it did, so it selects that clip and scrolls to it */
	private readonly revealStep = (): void => {
		const { step } = this;
		this.step = null;
		const tier = this.layoutTier?.tier;
		if (!step || !tier || tier === "desktop") return;

		if (step.deleted) {
			// A command that removes the selected clip clears the selection itself; removing its track leaves it on a disposed player
			if (this.edit.getSelectedPlayer() && (this.edit.getSelectedClipInfo()?.clipIndex ?? -1) < 0) this.edit.clearSelection();
			return;
		}

		const at = this.revealTarget(step);
		if (!at) return;

		if (!this.edit.isClipSelected(at.trackIndex, at.clipIndex)) this.edit.selectClip(at.trackIndex, at.clipIndex);
		this.reveal(at.trackIndex, at.clipIndex);
	};

	/** The selected clip if the step touched it, else the last one it touched; an unselected matte gives way to the clip it masks */
	private revealTarget({ ids, selected }: HistoryStep): ClipLocation | null {
		const touched = ids.flatMap(id => this.edit.getPlayerByClipId(id) ?? []).reverse();
		const acted = touched.find(player => player.clipId === selected) ?? touched[0];
		const at = acted && this.edit.findClipIndices(acted);
		if (!at) return null;
		const isMatte = acted.clipConfiguration.asset?.type === "luma" && acted.clipId !== selected;
		return (isMatte && this.stateManager.findContentForLuma(at.trackIndex, at.clipIndex)) || at;
	}

	private reveal(trackIndex: number, clipIndex: number): void {
		const player = this.edit.getPlayerClip(trackIndex, clipIndex);
		const list = this.trackList;
		if (!player || !list) return;

		// The step's own render may be a frame behind while playing
		this.draw();
		const { pixelsPerSecond, origin, stationary } = this.stateManager.getViewport();
		const left = player.getStart() * pixelsPerSecond;
		const top = list.getTrackYPosition(trackIndex);
		const { scrollLeft, scrollTop, clientWidth, clientHeight } = list.element;
		const y = nearestScroll(scrollTop, clientHeight, top, list.getTrackYPosition(trackIndex + 1));
		// A stationary timeline's scroll is its playback time, so only the row comes into view
		if (stationary) list.element.scrollTop = y;
		else
			list.setScrollPosition(
				nearestScroll(scrollLeft, clientWidth, left, left + player.getLength() * pixelsPerSecond + origin + TIMELINE_PADDING),
				y
			);
	}

	/** Compact holds the playhead at the scroller's centre, and time 0 sits there at scroll 0. Elsewhere time 0 is beside the tracks' headers. */
	private placeOrigin(): void {
		const list = this.trackList?.element;
		if (!list) return;
		const widest = Math.max(0, ...this.edit.trackHeaders.items().map(({ width }) => width));
		// A scroller not laid out yet has no width to share
		const header = Math.min(widest, Math.floor(list.clientWidth / 3) || widest);
		const stationary = this.layoutTier?.tier === "compact";
		const half = list.clientWidth / 2;
		const origin = stationary ? half : header + TIMELINE_PADDING;
		const { origin: wasOrigin, stationary: wasStationary, header: wasHeader, pixelsPerSecond } = this.stateManager.getViewport();
		if (origin === wasOrigin && stationary === wasStationary && header === wasHeader) return;

		this.stateManager.setViewport({ origin, stationary, header });
		if (header !== wasHeader) this.backHeaders(header);
		// A rotation moves the scroll under a finger that hasn't moved
		if (this.hold) this.hold.scrub = false;
		if (stationary !== wasStationary) this.listenForHolds(stationary);
		this.element.style.setProperty("--ss-timeline-padding", `${origin}px`);
		this.playhead?.setStationary(stationary);
		this.draw();
		// Leaving compact, the time under the playhead stays at the centre
		if (wasStationary && !stationary) this.writeScrollX(timeToViewX(sec(this.edit.playbackTime), pixelsPerSecond, origin) - half);
	}

	/** Lays the headers' column over the ruler and the tracks, where what scrolls under it neither shows nor takes a press */
	private backHeaders(width: number): void {
		// Built with the components, so it starts unset each time they are
		this.rulerTracksWrapper?.style.setProperty("--ss-track-headers-width", `${width}px`);
		if (width === 0) this.headerBacks.forEach(back => back.remove());
		else [this.ruler?.element, this.trackList?.contentElement].forEach((parent, at) => parent?.prepend(this.headerBacks[at]));
	}

	/** A stationary timeline's scroll is its playback time, so each draw restores it, until a hold shows a direction */
	private followPlayhead(): void {
		const list = this.trackList?.element;
		const { stationary, pixelsPerSecond } = this.stateManager.getViewport();
		// iOS drops writes while a finger pans, and the ruler would still take each one and slide off the tracks
		if (!list || !stationary || (this.hold && this.hold.scrub !== null) || this.scrubFrame !== null) return;
		const x = this.edit.playbackTime * pixelsPerSecond;
		// Float noise after a scrub mustn't write: on iOS a write ends a fling
		if (Math.abs(list.scrollLeft - x) > 0.5) this.writeScrollX(x);
	}

	private writeScrollX(x: number): void {
		const list = this.trackList?.element;
		if (!list) return;
		list.scrollLeft = x;
		// Its scroll event lands a frame later, and the ruler and playhead would trail the tracks until then
		this.syncScroll(list.scrollLeft, list.scrollTop);
	}

	private syncScroll(scrollX: number, scrollY: number): void {
		this.stateManager.setScroll(scrollX, scrollY);
		this.ruler?.syncScroll(scrollX);
		this.playhead?.setScrollX(scrollX);
	}

	/** Only a stationary timeline scrubs by scrolling, so only it listens for the input that does; a change ends any hold, whose lift may have no listener left */
	private listenForHolds(on: boolean): void {
		clearTimeout(this.holdTimer);
		this.hold = null;
		const list = this.trackList?.element;
		const listeners: [EventTarget | null | undefined, string, EventListener][] = [
			[list, "touchstart", this.startTouch as EventListener],
			[list, "touchmove", this.moveTouch as EventListener],
			[list, "touchend", this.endTouch as EventListener],
			[list, "touchcancel", this.endTouch as EventListener],
			[list, "keydown", this.onKey as EventListener],
			// A wheel on the ruler scrolls the tracks too
			[this.rulerTracksWrapper, "wheel", this.onWheel as EventListener]
		];
		listeners.forEach(([target, type, listener]) => {
			if (on) target?.addEventListener(type, listener, { passive: true });
			else target?.removeEventListener(type, listener);
		});
	}

	private readonly startTouch = (e: TouchEvent): void => {
		const [touch] = e.changedTouches;
		// A new gesture, though a fling's hold may not have settled yet
		if (!this.hold?.down && touch) this.hold = { down: true, scrub: null, x: touch.clientX, y: touch.clientY };
		// A drag can re-render the touched clip, and a lift on a node outside the document never reaches the tracks
		e.target?.addEventListener("touchend", this.endTouch as EventListener, { once: true });
		e.target?.addEventListener("touchcancel", this.endTouch as EventListener, { once: true });
		this.settleHold();
	};

	private readonly moveTouch = (e: TouchEvent): void => {
		const [touch] = e.changedTouches;
		if (!this.hold || this.hold.scrub !== null || !touch) return;
		const dx = Math.abs(touch.clientX - this.hold.x);
		const dy = Math.abs(touch.clientY - this.hold.y);
		if (Math.max(dx, dy) <= SCRUB_SLOP_PX) return;
		// The headers' column holds still, so a swipe along it scrolls nothing
		const start = (this.trackList?.element.getBoundingClientRect().left ?? 0) + this.stateManager.getViewport().header;
		this.hold.scrub = dx > dy && this.hold.x >= start;
	};

	private readonly endTouch = (e: TouchEvent): void => {
		const list = this.trackList?.element;
		if (!this.hold || !list) return;
		this.hold.down = Array.from(e.touches).some(t => list.contains(t.target as Node));
		this.settleHold();
	};

	private readonly onWheel = (e: WheelEvent): void => {
		if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.holdSideways();
	};

	private readonly onKey = (e: KeyboardEvent): void => {
		if (e.key === "ArrowLeft" || e.key === "ArrowRight") this.holdSideways();
	};

	/** A wheel or a key shows its direction at once */
	private holdSideways(): void {
		this.hold ??= { down: false, scrub: null, x: 0, y: 0 };
		this.hold.scrub ??= true;
		this.settleHold();
	}

	private settleHold(): void {
		clearTimeout(this.holdTimer);
		if (this.hold?.down) return;
		this.holdTimer = setTimeout(() => {
			this.hold = null;
			this.requestRender();
		}, HOLD_SETTLE_MS);
	}

	/** One seek a frame, to wherever the scroll has got to by then */
	private queueScrub(): void {
		this.scrubFrame ??= requestAnimationFrame(() => {
			this.scrubFrame = null;
			const list = this.trackList?.element;
			const { stationary, pixelsPerSecond } = this.stateManager.getViewport();
			if (list && stationary) this.edit.seek(sec(list.scrollLeft / pixelsPerSecond));
		});
	}

	/** Start continuous render loop (during playback or interaction) */
	private startRenderLoop(): void {
		if (this.isRenderLoopActive) return;
		this.isRenderLoopActive = true;
		this.lastFrameTime = performance.now();
		this.tick();
	}

	/** Stop continuous render loop */
	private stopRenderLoop(): void {
		this.isRenderLoopActive = false;
		if (this.animationFrameId !== null) {
			cancelAnimationFrame(this.animationFrameId);
			this.animationFrameId = null;
		}
	}

	/** Animation frame callback */
	private tick = (): void => {
		if (!this.isRenderLoopActive) return;

		const now = performance.now();
		this.lastFrameTime = now;

		this.draw();

		// Continue loop if playing or interacting
		if (this.edit.isPlaying || this.isInteracting) {
			this.animationFrameId = requestAnimationFrame(this.tick);
		} else {
			this.isRenderLoopActive = false;
			this.animationFrameId = null;
		}
	};

	/** Request a single render (used when idle and data changes) */
	private requestRender(): void {
		if (this.isRenderLoopActive) return; // Loop already running
		this.draw();
	}

	/** Mark interaction as started (enables render loop). @internal */
	public beginInteraction(): void {
		this.isInteracting = true;
		this.startRenderLoop();
	}

	/** Mark interaction as ended (may stop render loop). @internal */
	public endInteraction(): void {
		this.isInteracting = false;
		// Loop will stop on next tick if not playing
	}

	// ========== Component Building ==========

	private buildComponents(): void {
		// Clear existing content
		this.element.innerHTML = "";

		// Build resize handle (drag divider at top of timeline)
		if (this.options.resizable) {
			this.resizeHandle = createTimelineResizeHandle({
				container: this.container,
				onResize: () => this.resize(),
				onResizeEnd: height => {
					this.edit.getInternalEvents().emit(EditEvent.TimelineResized, { height });
				},
				getReservedHeight: () => this.bottomElement?.getBoundingClientRect().height ?? 0
			});
			this.element.appendChild(this.resizeHandle.element);
		}

		const viewport = this.stateManager.getViewport();
		this.element.style.setProperty("--ss-timeline-padding", `${viewport.origin}px`);

		this.headerElement = this.element.appendChild(document.createElement("div"));
		this.headerElement.className = "ss-timeline-header";

		// Create wrapper for ruler + tracks + playhead (so playhead can span both)
		this.rulerTracksWrapper = document.createElement("div");
		this.rulerTracksWrapper.className = "ss-ruler-tracks-wrapper";
		this.element.appendChild(this.rulerTracksWrapper);
		this.bottomElement = this.element.appendChild(document.createElement("div"));
		this.bottomElement.className = "ss-timeline-bottom";

		// Build ruler
		this.ruler = new RulerComponent({
			// A compact timeline scrubs by scrolling
			onSeek: timeSec => {
				if (!this.stateManager.getViewport().stationary) this.edit.seek(sec(timeSec));
			},
			getOrigin: () => this.stateManager.getViewport().origin,
			onWheel: e => {
				if (this.trackList) {
					this.trackList.element.scrollTop += e.deltaY;
					this.trackList.element.scrollLeft += e.deltaX;
				}
			}
		});
		this.rulerTracksWrapper.appendChild(this.ruler.element);

		// Build track list
		this.trackList = new TrackListComponent({
			showBadges: true,
			onClipSelect: (trackIndex, clipIndex, addToSelection) => {
				this.stateManager.selectClip(trackIndex, clipIndex, addToSelection);
				this.requestRender();
			},
			getClipRenderer: type => this.edit.clipRenderers.items().findLast(renderer => renderer.type === type) ?? this.clipRenderers.get(type),
			getClipDecorations: () => this.edit.clipDecorations.items(),
			getClipRows: () => this.edit.clipRows.items(),
			getTrackDecorations: () => this.edit.trackDecorations.items(),
			getTrackHeaders: () => this.edit.trackHeaders.items(),
			getClipError: (trackIndex, clipIndex) => this.edit.getClipError(trackIndex, clipIndex),
			getClipGenerationState: clipId => this.edit.getClipGenerationState(clipId),
			getClipCaptureProgress: clipId => this.edit.getClipCaptureProgress(clipId),
			findAttachedLuma: (trackIndex, clipIndex) => this.stateManager.findAttachedLuma(trackIndex, clipIndex),
			onMaskClick: (contentTrackIndex, contentClipIndex) => {
				const contentClip = this.edit.getResolvedClip(contentTrackIndex, contentClipIndex);
				const clipId = this.edit.getClipId(contentTrackIndex, contentClipIndex);
				const lumaRef = this.stateManager.findAttachedLuma(contentTrackIndex, contentClipIndex);
				if (!lumaRef || !contentClip || !clipId) return;

				const startTime = contentClip.start;
				const newTrackIndex = contentTrackIndex + 1;

				// Determine target asset type from URL
				const lumaClip = this.edit.getResolvedClip(lumaRef.trackIndex, lumaRef.clipIndex);
				const src = (lumaClip?.asset as { src?: string })?.src || "";
				const targetType = inferAssetTypeFromUrl(src);

				// Single compound command for atomic undo
				const cmd = new CreateTrackMoveAndDetachLumaCommand(newTrackIndex, lumaRef.trackIndex, lumaRef.clipIndex, sec(startTime), targetType);
				this.edit.executeEditCommand(cmd);

				this.stateManager.clearLumaVisibilityForClipId(clipId);

				this.requestRender();
			},
			isLumaVisibleForEditing: (contentTrackIndex, contentClipIndex) =>
				this.stateManager.isLumaVisibleForEditing(contentTrackIndex, contentClipIndex),
			findContentForLuma: (lumaTrack, lumaClip) => this.stateManager.findContentForLuma(lumaTrack, lumaClip),
			aiAssetNumbers: this.computeAiAssetNumbers(),
			onHeightChange: () => this.requestRender(),
			onMenuClick: (trackIndex, clipIndex, anchorX, anchorY) => this.openClipMenu(this.edit.getClipId(trackIndex, clipIndex), anchorX, anchorY)
		});

		this.trackList.setScrollHandler((scrollX, scrollY) => {
			// A resize can move the scroll before the scroller's observer moves the origin, so move it first: that ends any scrub
			if (this.stateManager.getViewport().stationary) this.placeOrigin();
			this.syncScroll(this.trackList?.element.scrollLeft ?? scrollX, scrollY);
			if (!this.stateManager.getViewport().stationary) return;
			if (this.hold) this.settleHold();
			// iOS reports positions from before a write, and engines adjust them, so only input that went sideways makes a scroll a scrub
			if (this.hold?.scrub) this.queueScrub();
			else this.followPlayhead();
		});

		this.rulerTracksWrapper.appendChild(this.trackList.element);

		// Build playhead (at wrapper level so it spans ruler + tracks)
		this.playhead = new PlayheadComponent({
			onSeek: timeSec => this.edit.seek(sec(timeSec)),
			getOrigin: () => this.stateManager.getViewport().origin
		});
		this.playhead.setPixelsPerSecond(viewport.pixelsPerSecond);
		this.rulerTracksWrapper.appendChild(this.playhead.element);

		// Build playhead ghost (hover preview)
		this.playheadGhost = document.createElement("div");
		this.playheadGhost.className = "ss-playhead-ghost";
		this.rulerTracksWrapper.appendChild(this.playheadGhost);

		this.rulerTracksWrapper.addEventListener("mousemove", this.handleRulerMouseMove);

		// Build feedback layer (inside rulerTracksWrapper so coordinates align with tracks)
		this.feedbackLayer = document.createElement("div");
		this.feedbackLayer.className = "ss-feedback-layer";
		this.rulerTracksWrapper.appendChild(this.feedbackLayer);

		// Initialize interaction controller
		this.interactionController = new InteractionController(this.edit, this.stateManager, this.trackList, this.trackList.element, this.feedbackLayer, {
			snapThreshold: DEFAULT_SNAP_THRESHOLD,
			onRequestRender: () => this.requestRender()
		});
		this.interactionController.mount();
		const controller = this.interactionController;
		const tracks = this.trackList.element;
		this.stopDrops = this.edit.dropTargets.add({
			element: tracks,
			hover: (x, y) => {
				const at = String(controller.dropPoint(x, y).trackIndex);
				tracks.querySelectorAll<HTMLElement>(".ss-track").forEach(track => track.classList.toggle("drop-target", track.dataset["trackIndex"] === at));
			},
			leave: () => tracks.querySelectorAll(".ss-track.drop-target").forEach(track => track.classList.remove("drop-target")),
			drop: (clip, x, y) => this.edit.actions.run("clip.add", { clip, ...controller.dropPoint(x, y) })
		});

		this.pinch = new TimelinePinch(this.element, {
			scroller: this.trackList.element,
			getPixelsPerSecond: () => this.stateManager.getViewport().pixelsPerSecond,
			getOrigin: () => this.stateManager.getViewport().origin,
			getAnchor: () => {
				const { stationary, origin } = this.stateManager.getViewport();
				return stationary ? { time: sec(this.edit.playbackTime), x: origin } : null;
			},
			setZoom: pps => {
				this.setZoom(pps);
				// Playback defers rendering a frame, which would hold the pinch's scroll to the pre-zoom width
				this.draw();
			},
			setScrollLeft: x => this.writeScrollX(x),
			onPinchStart: () => {
				this.interactionController?.cancelInteraction();
				// The pinch writes the playhead's time itself, and iOS reports each write a scroll event late
				if (this.hold) this.hold.scrub = false;
			}
		});
		this.pinch.mount();

		tracks.addEventListener("contextmenu", this.onContextMenu);
		this.stopActions = this.edit.actions.on(this.markClipMenu);
		this.markClipMenu();

		this.stateManager.setInteractionQuery({
			isDragging: (t, c) => this.interactionController?.isDragging(t, c) ?? false,
			isResizing: (t, c) => this.interactionController?.isResizing(t, c) ?? false
		});

		this.layOutRows();
		this.placeOrigin();
		// A rotation within compact resizes the scroller without changing the tier, and the headers take up to a third of any width
		this.scrollerObserver = new ResizeObserver(() => {
			this.placeOrigin();
			this.trackList?.alignRows();
		});
		this.scrollerObserver.observe(this.trackList.element);
		this.scrollerObserver.observe(this.trackList.footerElement);
	}

	/** Each clip's button for the menu shows only while a plugin draws one, by the mark the stylesheet reads */
	private readonly markClipMenu = (): void => {
		this.element.toggleAttribute("data-ss-clip-menu", this.edit.actions.has("clip.menu"));
	};

	private readonly onContextMenu = (e: MouseEvent): void => {
		// The headers' column is the plugins', and a field there wants the browser's own menu
		if ((e.target as Element).closest(".ss-track-headers, .ss-track-headers-back")) return;
		// Android fires contextmenu on a touch long press, mid-gesture. A pen's barrel button is a right click.
		if ((e as Partial<PointerEvent>).pointerType === "touch") {
			e.preventDefault();
			return;
		}
		const clipId = (e.target as Element).closest<HTMLElement>(".ss-clip")?.dataset["clipId"];
		if (this.openClipMenu(clipId, e.clientX, e.clientY)) e.preventDefault();
	};

	/** False with no plugin to draw one, which leaves a right click to the browser */
	private openClipMenu(clipId: string | null | undefined, x: number, y: number): boolean {
		if (!clipId || !this.edit.actions.has("clip.menu")) return false;
		this.edit.actions.run("clip.menu", { clipId, x, y }).catch(error => console.error('Action "clip.menu" failed:', error));
		return true;
	}

	/** Works out the fold and where the action bar goes, which a bar reads from the editor state. `slot` is what would hold it in the header. Returns whether Tracks closed. */
	private placeActionBar(slot: HTMLElement | null): boolean {
		const { showsAreas } = this;
		const shows = showsAreas && this.options.actionBar !== "never" && this.edit.plugins.fills("action-bar");
		const tier = this.layoutTier?.tier;
		// Asked with an item in place, as a bar adds its own once the state names the area. A kit can take ours out of either, which leaves a stand-in's alone.
		const holdsBar = (area: string) =>
			!this.edit.plugins.has("action-bar") || this.edit.areas.items(area, [{ id: BAR_ID }], tier).some(({ id }) => id === BAR_ID);
		const closed = this.placeFold(shows && tier === "compact" && holdsBar(BAR_AREAS.bottom));
		// Measured once the fold is settled, as a folded header has no width. With nothing to hold the bar there is no room.
		const width = slot ? (this.headerElement?.getBoundingClientRect().width ?? 0) : 0;
		const room = shows ? actionBarPlacement(tier, this.options.actionBar, width) : "hidden";
		const placement = room !== "hidden" && holdsBar(BAR_AREAS[room]) ? room : "hidden";
		if (room !== "hidden" && !this.toolbarObserver) {
			// The tier observer fires only at its own thresholds, and whether the bar fits the header changes between them
			this.toolbarObserver = new ResizeObserver(() => this.fill());
			if (this.headerElement) this.toolbarObserver.observe(this.headerElement);
			// The container's height changes within a tier, and the fold follows it
			this.toolbarObserver.observe(this.container);
			this.landscape = window.matchMedia("(orientation: landscape)");
			this.landscape.addEventListener("change", this.onOrientation);
		}
		// The bar has Split and Delete, the clip menu's only items, so the stylesheet hides the menu button while it shows
		if (placement === "hidden") delete this.element.dataset["ssActionBar"];
		else this.element.dataset["ssActionBar"] = placement;
		if (showsAreas) this.edit.editorState.set({ actionBar: placement, folded: this.folded, tracksOpen: this.folded && this.tracks !== null });
		return closed;
	}

	/** Compact and too short for its header, ruler, bar and a row: the header folds away and the bar takes over the transport. Returns whether Tracks closed. */
	private placeFold(compact: boolean): boolean {
		if (this.tracks && this.container.style.height !== this.tracks.wrote) this.tracks = null;
		const closed = !compact && this.closeTracks();
		const { height } = this.container.getBoundingClientRect();
		// A zero height is a host that hasn't laid the timeline out, as `resize()` takes it. Tracks keeps the fold, so the height it adds goes to the tracks.
		const folded = compact && height > 0 && (height < FOLD_HEIGHT || this.tracks !== null);
		if (folded !== this.folded) {
			this.folded = folded;
			if (folded) this.element.dataset["ssFolded"] = "";
			else delete this.element.dataset["ssFolded"];
			this.draw();
		}
		return closed;
	}

	/** A fold leaves the tracks little or no room, so its ruler marks where the selected clip sits, and keeps marking it while Tracks lends them height */
	private drawSpan(): void {
		const info = this.folded ? this.edit.getSelectedClipInfo() : null;
		if (!info || info.clipIndex < 0) {
			this.ruler?.setSpan(null);
			return;
		}
		const { player } = info;
		const type = player.clipConfiguration.asset?.type ?? "";
		const clip = this.trackList?.element.querySelector(".ss-clip.selected");
		// The colour is the clip's own `--clip-border`, which a stylesheet rule sets per asset type
		if (clip && type !== this.spanType) {
			this.spanType = type;
			this.spanColor = getComputedStyle(clip).getPropertyValue("--clip-border").trim();
		}
		this.ruler?.setSpan({ start: player.getStart(), length: player.getLength(), color: this.spanColor });
	}

	/** The fold follows the container's height, so Tracks changes that height as the divider does */
	private readonly toggleTracks = (): void => {
		let changed = true;
		if (this.tracks) {
			changed = this.closeTracks();
		} else {
			const restore = this.container.style.height;
			// Never under the fold's own height, or the toggle would open nothing
			const height = Math.max(FOLD_HEIGHT, Math.min(TRACKS_HEIGHT, window.innerHeight * 0.7));
			this.container.style.height = `${height}px`;
			this.tracks = { restore, wrote: this.container.style.height };
		}
		this.fill();
		if (changed) this.announceHeight();
	};

	private closeTracks(): boolean {
		const { tracks } = this;
		this.tracks = null;
		// A height written since is the host's or the divider's, and stays
		if (!tracks || this.container.style.height !== tracks.wrote) return false;
		this.container.style.height = tracks.restore;
		return true;
	}

	/** A host that lays out around the timeline's height hears of a change as it does of the divider's, after the fold has settled */
	private announceHeight(): void {
		this.resize();
		this.edit.getInternalEvents().emit(EditEvent.TimelineResized, { height: this.container.getBoundingClientRect().height });
	}

	/** The height written for one orientation would hold the timeline at that size in the other */
	private readonly onOrientation = (): void => {
		const closed = this.closeTracks();
		this.fill();
		if (closed) this.announceHeight();
	};

	private disposeComponents(): void {
		// Those in the header's own element go ahead of it
		[this.transportRows, this.headerRows, this.bottomRows, this.footerRows].forEach(rows => rows.keep(null));
		this.toolbarObserver?.disconnect();
		this.toolbarObserver = null;
		this.scrollerObserver?.disconnect();
		this.scrollerObserver = null;
		this.landscape?.removeEventListener("change", this.onOrientation);
		this.landscape = null;
		this.closeTracks();
		this.folded = false;
		this.spanType = null;
		delete this.element.dataset["ssFolded"];
		if (this.scrubFrame !== null) cancelAnimationFrame(this.scrubFrame);
		this.scrubFrame = null;
		this.listenForHolds(false);
		// A reload's playhead and scroller are new, and `placeOrigin()` sets them up only on entering compact
		this.stateManager.setViewport({ origin: TIMELINE_PADDING, stationary: false, header: 0 });
		delete this.element.dataset["ssActionBar"];
		if (this.showsAreas) this.edit.editorState.set({ actionBar: "hidden", folded: false, tracksOpen: false });
		this.headerElement?.remove();
		this.headerElement = null;
		this.bottomElement?.remove();
		this.bottomElement = null;

		this.resizeHandle?.destroy();
		this.resizeHandle = null;

		this.interactionController?.dispose();
		this.stopDrops?.();
		this.interactionController = null;

		this.pinch?.dispose();
		this.pinch = null;

		this.stopActions?.();
		this.stopActions = null;
		this.element.removeAttribute("data-ss-clip-menu");

		this.ruler?.dispose();
		this.ruler = null;

		this.playhead?.dispose();
		this.playhead = null;

		this.trackList?.dispose();
		this.trackList = null;

		// Remove mousemove listener before removing element
		this.rulerTracksWrapper?.removeEventListener("mousemove", this.handleRulerMouseMove);
		this.rulerTracksWrapper?.remove();
		this.rulerTracksWrapper = null;

		this.feedbackLayer?.remove();
		this.feedbackLayer = null;
	}

	// ========== Public API ==========

	/** @internal */
	public setZoom(pixelsPerSecond: number): void {
		this.stateManager.setPixelsPerSecond(pixelsPerSecond);
		this.tellZoom();
		const zoom = this.stateManager.getViewport().pixelsPerSecond;
		this.playhead?.setPixelsPerSecond(zoom);
		this.requestRender();
	}

	public zoomIn(): void {
		const current = this.stateManager.getViewport().pixelsPerSecond;
		this.setZoom(Math.min(200, current * 1.2));
	}

	public zoomOut(): void {
		const current = this.stateManager.getViewport().pixelsPerSecond;
		this.setZoom(Math.max(10, current / 1.2));
	}

	/** @internal */
	public scrollTo(time: Seconds): void {
		// A stationary timeline's scroll is its playback time
		if (!this.trackList || this.stateManager.getViewport().stationary) return;

		const pps = this.stateManager.getViewport().pixelsPerSecond;
		this.trackList.setScrollPosition(time * pps, 0);
	}

	/** Recalculate size from container and re-render. @internal */
	public resize(): void {
		const rect = this.container.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;

		this.stateManager.setViewport({ width: rect.width, height: rect.height });
		this.requestRender();
	}

	/** @internal */
	public selectClip(trackIndex: number, clipIndex: number): void {
		this.stateManager.selectClip(trackIndex, clipIndex, false);
		this.edit.selectClip(trackIndex, clipIndex);
		this.requestRender();
	}

	/** @internal */
	public clearSelection(): void {
		this.stateManager.clearSelection();
		this.edit.clearSelection();
		this.requestRender();
	}

	/** @internal */
	public registerClipRenderer(type: string, renderer: ClipRenderer): void {
		this.clipRenderers.set(type, renderer);
	}

	/** @internal */
	public getEdit(): Edit {
		return this.edit;
	}

	/** @internal */
	public findClipAtPosition(x: number, y: number): ClipInfo | null {
		if (!this.trackList) return null;

		const rect = this.trackList.element.getBoundingClientRect();
		const relativeX = x - rect.left;
		const relativeY = y - rect.top;
		const viewport = this.stateManager.getViewport();
		const trackHeight = 64; // TODO: get from theme

		const clipState = this.trackList.findClipAtPosition(relativeX, relativeY, trackHeight, viewport.pixelsPerSecond, viewport.origin);

		if (clipState) {
			return {
				trackIndex: clipState.trackIndex,
				clipIndex: clipState.clipIndex,
				config: clipState.config
			};
		}

		return null;
	}
}
