import { BufferingNotice, visibleBounds } from "@canvas/buffering-notice";
import { CanvasGestures, zoomAbout, type PinchTarget, type View } from "@canvas/canvas-gestures";
import { CanvasTools } from "@canvas/canvas-tools";
import type { Player } from "@canvas/players/player";
import { AlignmentGuides } from "@canvas/system/alignment-guides";
import { createWebGLErrorOverlay } from "@canvas/webgl-error-overlay";
import { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import type { PluginCanvasOverlay, Rect, RoomClaim } from "@core/plugins";
import { sanitizeColor } from "@core/shared/color-utils";
import { ms } from "@core/timing/types";
import { isEditable, LayoutTierObserver } from "@core/ui/layout-tier";
import type { UIController } from "@core/ui/ui-controller";
import { checkWebGLSupport, WebGLUnsupportedError } from "@core/webgl-support";
import { type Size } from "@layouts/geometry";
import { AudioLoadParser } from "@loaders/audio-load-parser";
import { FontLoadParser } from "@loaders/font-load-parser";
import { SubtitleLoadParser } from "@loaders/subtitle-load-parser";
import type { Timeline } from "@timeline/index";
import * as pixi from "pixi.js";

import "pixi.js/app";
import "pixi.js/events";
import "pixi.js/graphics";
import "pixi.js/text";
import "pixi.js/text-html";
import "pixi.js/sprite-tiling";
import "pixi.js/filters";
import "pixi.js/mesh";

const TRACK_Z_INDEX_PADDING = 100;
const FIT_PADDING = 40;
// Touch screens have little room to spare
const TOUCH_FIT_PADDING = 16;
// The canvas strip's 54px plus the 8px it sits in from the stage's edge
const STRIP_RESERVE = 62;

type Side = RoomClaim["side"];

// The canvas fills the root's content box, so a border-box measure would feed the root's padding and border back into the next fit
const contentSize = (root: Element): Size => {
	const { width, height } = root.getBoundingClientRect();
	const style = getComputedStyle(root);
	const inset = (...sides: string[]): number => sides.reduce((sum, side) => sum + (parseFloat(style.getPropertyValue(side)) || 0), 0);
	return {
		width: width - inset("padding-left", "padding-right", "border-left-width", "border-right-width"),
		height: height - inset("padding-top", "padding-bottom", "border-top-width", "border-bottom-width")
	};
};

export class Canvas {
	/** @internal */
	public static readonly CanvasSelector = "[data-shotstack-studio]";

	private static extensionsRegistered = false;

	private viewportSize: Size = { width: 0, height: 0 };
	// The root's content width at the last resize; restage refits a chosen view only when this changes
	private rootWidth = 0;
	/** @internal */
	public readonly application: pixi.Application;

	private readonly edit: Edit;

	/** Container for interactive overlays (handles, guides). Renders above content. @internal */
	public readonly overlayContainer: pixi.Container;

	private viewportContainer?: pixi.Container;
	private editBackground?: pixi.Graphics;
	private viewportMask?: pixi.Graphics;
	private container?: pixi.Container;
	private background?: pixi.Graphics;
	private timeline?: Timeline;
	private uiController: UIController | null = null;
	private alignmentGuides: AlignmentGuides | null = null;

	private minZoom = 0.1;
	private maxZoom = 4;
	private currentZoom = 1;

	private isPanning = false;
	private panStart = { x: 0, y: 0 };
	private panStartPosition = { x: 0, y: 0 };

	private onTickBound: (ticker: pixi.Ticker) => void;
	private onBackgroundClickBound: (event: pixi.FederatedPointerEvent) => void;
	private onWheelBound: (e: WheelEvent) => void;
	private canvasRoot: HTMLDivElement | null = null;
	private gestures: CanvasGestures | null = null;
	private layoutTier?: LayoutTierObserver;
	private rootObserver?: ResizeObserver;
	private refitFrame = 0;
	private pane: "left" | "right" | null = null;
	private reserveSide: "bottom" | "right" | null = null;
	/** Where the stage starts in the root, past the room taken on the left */
	private stageLeft = 0;
	private stopClaims: (() => void) | null = null;
	private fitView?: View;
	private readonly bufferingNotice = new BufferingNotice();
	private readonly overlayLayers = new Map<PluginCanvasOverlay, pixi.Container>();
	private stopOverlays: (() => void) | null = null;
	private tools: CanvasTools | null = null;
	private stopDrops: (() => void) | null = null;

	constructor(edit: Edit) {
		this.application = new pixi.Application();
		this.edit = edit;
		this.overlayContainer = new pixi.Container();
		this.overlayContainer.sortableChildren = true;
		this.onTickBound = this.onTick.bind(this);
		this.onBackgroundClickBound = this.onBackgroundClick.bind(this);
		this.onWheelBound = this.onWheel.bind(this);
		edit.setCanvas(this);
	}

	/**
	 * Set the UIController for this canvas.
	 * @internal Called by UIController constructor for auto-registration.
	 */
	setUIController(controller: UIController): void {
		this.uiController = controller;
	}

	public async load(): Promise<void> {
		const root = document.querySelector<HTMLDivElement>(Canvas.CanvasSelector);
		if (!root) {
			throw new Error(`Shotstack canvas root element '${Canvas.CanvasSelector}' not found.`);
		}

		// Check WebGL support before attempting PixiJS initialization
		const webglSupport = checkWebGLSupport();
		if (!webglSupport.supported) {
			createWebGLErrorOverlay(root);
			throw new WebGLUnsupportedError(webglSupport.reason);
		}

		const rect = root.getBoundingClientRect();
		const size = rect.width > 0 && rect.height > 0 ? rect : this.edit.size;
		this.measure(root, size);

		this.registerExtensions();

		this.container = new pixi.Container();

		this.background = new pixi.Graphics();
		this.background.fillStyle = { color: "#F0F1F5" };
		this.background.rect(0, 0, this.viewportSize.width, this.viewportSize.height);
		this.background.fill();

		this.viewportContainer = new pixi.Container();
		this.viewportContainer.sortableChildren = true;

		this.editBackground = new pixi.Graphics();
		this.editBackground.fillStyle = { color: sanitizeColor(this.edit.getTimelineBackground(), "#000000") };
		this.editBackground.rect(0, 0, this.edit.size.width, this.edit.size.height);
		this.editBackground.fill();
		this.viewportContainer.addChild(this.editBackground);

		this.viewportMask = new pixi.Graphics();
		this.viewportMask.rect(0, 0, this.edit.size.width, this.edit.size.height);
		this.viewportMask.fill(0xffffff);
		this.viewportContainer.addChild(this.viewportMask);
		this.viewportContainer.setMask({ mask: this.viewportMask });

		this.alignmentGuides = new AlignmentGuides(this.viewportContainer, this.edit.size.width, this.edit.size.height);

		this.subscribeToEditEvents();

		await this.configureApplication();
		this.configureStage();

		const tracks = this.edit.getTracks();
		for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) {
			for (const player of tracks[trackIndex]) {
				this.addPlayerToTrack(player, trackIndex);
			}
		}

		// Before the first fit, which reads the tier
		this.layoutTier?.dispose();
		const layout = new LayoutTierObserver(root, root);
		this.layoutTier = layout;
		// In one write, so whoever lays out on either change reads both
		const publish = (): void => this.edit.editorState.set({ tier: layout.tier, orientation: layout.orientation });
		publish();
		layout.subscribe(publish);
		this.setupTouchHandling(root);
		this.watchRoot(root);
		// A claim made while the renderer started counts here, and a later one restages
		this.stopClaims = this.edit.roomClaims.on(() => this.restage());
		this.resizeViewport(size);
		this.zoomToFit();

		root.style.position = "relative";
		root.appendChild(this.application.canvas);
		this.bufferingNotice.mount(root);
		this.stopOverlays = this.edit.canvasOverlays.on(this.syncOverlays);
		this.syncOverlays();
		this.tools = new CanvasTools(this.edit, this.application, this.viewportContainer);
		this.stopDrops = this.edit.dropTargets.add({
			element: this.application.canvas,
			// On top of what plays at the playhead
			drop: clip => this.edit.actions.run("clip.add", { clip, trackIndex: 0, start: this.edit.playbackTime })
		});

		// Auto-mount UIController to canvas root (toolbars sit inside canvas)
		// mount() handles deferred positioning via double rAF
		this.uiController?.mount(root);
	}

	private readonly syncOverlays = (): void => {
		const overlays = this.edit.canvasOverlays.items();
		this.overlayLayers.forEach((layer, overlay) => {
			if (!overlays.includes(overlay)) this.unmountOverlay(overlay, layer);
		});
		overlays.forEach(overlay => {
			if (this.overlayLayers.has(overlay)) return;
			const layer = new pixi.Container();
			this.overlayContainer.addChild(layer);
			this.overlayLayers.set(overlay, layer);
			overlay.mount?.(layer);
		});
	};

	private unmountOverlay(overlay: PluginCanvasOverlay, layer: pixi.Container): void {
		this.overlayLayers.delete(overlay);
		overlay.dispose?.();
		layer.destroy({ children: true });
	}

	private setupTouchHandling(root: HTMLDivElement): void {
		this.canvasRoot = root;
		root.addEventListener("wheel", this.onWheelBound, { passive: false, capture: true });
		root.addEventListener("pointerdown", this.onPanPointerDown);
		this.gestures?.dispose();
		this.gestures = new CanvasGestures(root, this.application.canvas, {
			getView: () => this.getView(),
			setView: view => this.setView(view),
			limits: this.zoomLimits,
			onStart: () => {
				let pinch: PinchTarget | undefined;
				this.edit.getInternalEvents().emit(InternalEvent.CanvasGestureStarted, {
					claim: target => {
						pinch = target;
					}
				});
				return pinch;
			}
		});
	}

	private getView(): View {
		const { x, y } = this.viewportContainer?.position ?? { x: 0, y: 0 };
		return { x, y, zoom: this.currentZoom };
	}

	private setView({ x, y, zoom }: View): void {
		if (!this.viewportContainer) return;

		this.currentZoom = zoom;
		this.viewportContainer.position.set(x, y);
		this.viewportContainer.scale.set(zoom);
		this.syncContentTransforms();
	}

	private get viewportCentre(): { x: number; y: number } {
		return { x: this.viewportSize.width / 2, y: this.viewportSize.height / 2 };
	}

	private get defaultFitPadding(): number {
		return this.layoutTier && this.layoutTier.tier !== "desktop" ? TOUCH_FIT_PADDING : FIT_PADDING;
	}

	/** @internal */
	public getLayoutTier(): LayoutTierObserver | undefined {
		return this.layoutTier;
	}

	private get zoomLimits(): { min: number; max: number } {
		return { min: this.minZoom, max: this.maxZoom };
	}

	private onWheel(e: WheelEvent): void {
		// Allow native scrolling inside toolbar popups (font picker, TTS voice list, etc.), the properties sheet and its tool row, and plugins' panels.
		const target = e.target as HTMLElement;
		if (target.closest(".ss-toolbar-popup, .ss-media-toolbar-popup, .ss-canvas-toolbar-popup, .ss-properties, .ss-properties-launcher, .ss-panel")) {
			return;
		}

		e.preventDefault();
		e.stopPropagation();

		if (!this.viewportContainer) return;

		if (e.ctrlKey) {
			this.zoomBy(Math.exp(-e.deltaY / 100));
			return;
		}

		if (e.shiftKey) {
			this.viewportContainer.position.x -= e.deltaY || e.deltaX;
		} else {
			this.viewportContainer.position.y -= e.deltaY;
			this.viewportContainer.position.x -= e.deltaX;
		}

		this.syncContentTransforms();
	}

	// ─── Panning ─────────────────────────────────────────────────────────────────

	private onPanPointerDown = (e: PointerEvent): void => {
		if (!this.viewportContainer || e.button !== 1) return;

		e.preventDefault();
		this.isPanning = true;
		this.panStart.x = e.clientX;
		this.panStart.y = e.clientY;
		this.panStartPosition.x = this.viewportContainer.position.x;
		this.panStartPosition.y = this.viewportContainer.position.y;

		this.canvasRoot?.classList.add("ss-canvas-panning");
		document.addEventListener("pointermove", this.onPanPointerMove);
		document.addEventListener("pointerup", this.onPanPointerUp);
	};

	private onPanPointerMove = (e: PointerEvent): void => {
		if (!this.isPanning || !this.viewportContainer) return;

		this.viewportContainer.position.x = this.panStartPosition.x + (e.clientX - this.panStart.x);
		this.viewportContainer.position.y = this.panStartPosition.y + (e.clientY - this.panStart.y);
		this.syncContentTransforms();
	};

	private onPanPointerUp = (): void => {
		if (!this.isPanning) return;

		this.isPanning = false;
		this.canvasRoot?.classList.remove("ss-canvas-panning");
		document.removeEventListener("pointermove", this.onPanPointerMove);
		document.removeEventListener("pointerup", this.onPanPointerUp);
	};

	// ─────────────────────────────────────────────────────────────────────────────

	public centerEdit(): void {
		if (!this.viewportContainer) {
			return;
		}

		// In CSS pixels: the canvas element's own width counts device pixels.
		this.viewportContainer.position = {
			x: this.viewportSize.width / 2 - (this.edit.size.width * this.currentZoom) / 2,
			y: this.viewportSize.height / 2 - (this.edit.size.height * this.currentZoom) / 2
		};

		this.syncContentTransforms();
	}

	public zoomToFit(padding: number = this.defaultFitPadding): void {
		if (!this.viewportContainer) {
			return;
		}

		const availableWidth = this.viewportSize.width - padding * 2;
		const availableHeight = this.viewportSize.height - padding * 2;

		const widthRatio = availableWidth / this.edit.size.width;
		const heightRatio = availableHeight / this.edit.size.height;

		const idealZoom = Math.min(widthRatio, heightRatio);

		this.currentZoom = Math.min(Math.max(idealZoom, this.minZoom), this.maxZoom);

		this.viewportContainer.scale.x = this.currentZoom;
		this.viewportContainer.scale.y = this.currentZoom;

		this.centerEdit(); // Also syncs overlay and toolbar positions
		this.fitView = this.getView();
	}

	public resize(): void {
		if (this.resizeViewport()) this.zoomToFit();
	}

	/**
	 * Reserves room for a pane docked over the root's left or right edge, or gives it back. The stage narrows to what is left, so fitting, hit testing and gestures stay clear of the pane.
	 * @internal
	 */
	public setStageInset(docked: boolean, side: "left" | "right" = "right"): void {
		const pane = docked ? side : null;
		if (pane === this.pane) return;
		this.restage(() => {
			this.pane = pane;
		});
	}

	/**
	 * Keeps the stage clear of the canvas strip along its bottom or right edge, as the pane's inset does for the pane.
	 * @internal
	 */
	public setStageReserve(side: "bottom" | "right" | null): void {
		if (side === this.reserveSide) return;
		this.restage(() => {
			this.reserveSide = side;
		});
	}

	private restage(change?: () => void): void {
		const atFit = this.isAtFit();
		const { rootWidth } = this;
		change?.();
		if (!this.canvasRoot) return;
		const size = contentSize(this.canvasRoot);
		if (!this.resizeViewport(size)) return;
		// A width change refits whatever the user chose; otherwise the stage only narrows, so a chosen view stays on screen
		if (atFit || size.width !== rootWidth) this.zoomToFit();
		else this.syncContentTransforms();
		this.edit.getInternalEvents().emit(InternalEvent.CanvasRefitted);
	}

	private get stripReserve(): { right: number; bottom: number } {
		return { right: this.reserveSide === "right" ? STRIP_RESERVE : 0, bottom: this.reserveSide === "bottom" ? STRIP_RESERVE : 0 };
	}

	// The pane takes 30% of the root, held to 280–360px, with 8px either side
	private stageInset(rootWidth: number): number {
		return this.pane ? Math.min(360, Math.max(280, rootWidth * 0.3)) + 16 : 0;
	}

	// What the pane, the strip and plugins' claims leave of the root, with the claims summed by side
	private fit(size: Size): { viewport: Size; claimed: Record<Side, number> } {
		const claimed = { left: 0, right: 0, bottom: 0 };
		this.edit.roomClaims.items().forEach(({ side, px }) => {
			claimed[side] += px;
		});
		const reserve = this.stripReserve;
		const width = size.width - this.stageInset(size.width) - reserve.right - claimed.left - claimed.right;
		return { viewport: { width, height: size.height - reserve.bottom - claimed.bottom }, claimed };
	}

	// Sizes the stage to what is left of the root, and publishes the room taken for the stylesheet
	private measure(root: HTMLElement, size: Size): boolean {
		const { viewport, claimed } = this.fit(size);
		if (viewport.width <= 0 || viewport.height <= 0) return false;

		this.viewportSize = viewport;
		const inset = this.stageInset(size.width);
		const left = this.pane === "left" ? inset : 0;
		this.stageLeft = left + claimed.left;
		// The same measure restage compares, whichever one sized the viewport
		this.rootWidth = contentSize(root).width;
		const publish = (name: string, px: number): void => root.style.setProperty(name, px ? `${px}px` : "");
		// Plugins' room has names of its own, so our pane's width never takes it in
		publish("--ss-stage-inset", inset - left);
		publish("--ss-stage-inset-left", left);
		publish("--ss-stage-reserve-right", this.stripReserve.right);
		publish("--ss-stage-reserve-bottom", this.stripReserve.bottom);
		Object.entries(claimed).forEach(([side, px]) => publish(`--ss-stage-claim-${side}`, px));
		// The stylesheet holds plugins' room in the root's flow on any pointer, and leaves a root without any as it is
		root.toggleAttribute("data-ss-claimed", claimed.left + claimed.right + claimed.bottom > 0);
		return true;
	}

	private watchRoot(root: HTMLElement): void {
		this.rootObserver?.disconnect();
		this.rootObserver = new ResizeObserver(this.queueRefit);
		this.rootObserver.observe(root);
		document.addEventListener("focusout", this.queueRefit);
	}

	// Desktop hosts call resize() themselves
	private readonly queueRefit = (): void => {
		if (this.refitFrame || this.layoutTier?.tier === "desktop") return;
		this.refitFrame = requestAnimationFrame(() => {
			this.refitFrame = 0;
			// A WebView's keyboard shrinks the root, so typing holds the refit until focusout queues it again
			if (!isEditable(document.activeElement)) this.refit();
		});
	};

	private refit(): void {
		if (!this.canvasRoot) return;
		const { viewport } = this.fit(contentSize(this.canvasRoot));
		if (viewport.width === this.viewportSize.width && viewport.height === this.viewportSize.height) return;
		this.restage();
	}

	private isAtFit(): boolean {
		const { x, y, zoom } = this.getView();
		return x === this.fitView?.x && y === this.fitView.y && zoom === this.fitView.zoom;
	}

	private resizeViewport(size?: Size): boolean {
		// Renderer is undefined until load() initialises it and null after dispose().
		if (!this.application.renderer) return false;

		const root = document.querySelector<HTMLDivElement>(Canvas.CanvasSelector);
		if (!root || !this.measure(root, size ?? root.getBoundingClientRect())) return false;

		// Resize Pixi renderer
		this.application.renderer.resize(this.viewportSize.width, this.viewportSize.height);

		// Redraw background
		if (this.background) {
			this.background.clear();
			this.background.rect(0, 0, this.viewportSize.width, this.viewportSize.height);
			this.background.fill({ color: 0xf0f1f5 });
		}

		// Update stage hit area
		this.application.stage.hitArea = new pixi.Rectangle(0, 0, this.viewportSize.width, this.viewportSize.height);
		return true;
	}

	public setZoom(zoom: number): void {
		if (!this.viewportContainer) return;

		this.currentZoom = Math.min(Math.max(zoom, this.minZoom), this.maxZoom);
		this.viewportContainer.scale.x = this.currentZoom;
		this.viewportContainer.scale.y = this.currentZoom;

		this.syncContentTransforms();
	}

	public getZoom(): number {
		return this.currentZoom;
	}

	/**
	 * Multiply the zoom by `factor`, within the limits, about the centre of the viewport.
	 * @internal
	 */
	public zoomBy(factor: number): void {
		this.setView(zoomAbout(this.getView(), this.viewportCentre, this.currentZoom * factor, this.zoomLimits));
	}

	/**
	 * The user supplied Studio root element.
	 * @internal
	 */
	public getRootElement(): HTMLDivElement | null {
		return this.canvasRoot;
	}

	/**
	 * Capture the rendered output frame as a base64-encoded data URL.
	 *
	 * Renders the composition full-bleed at the edit's output resolution, independent of the
	 * editor's current zoom and pan — the rendered frame only, without the surrounding canvas
	 * margin, selection handles, or alignment guides. Use {@link captureViewport} to capture
	 * the on-screen editor view instead.
	 */
	public async captureFrame(
		options: {
			format?: "png" | "jpeg" | "webp";
			quality?: number;
			width?: number;
		} = {}
	): Promise<string> {
		const container = this.getViewportContainer();
		// Neutralise the editor's zoom/pan so the extract is a 1:1 output-resolution frame. The
		// Application draws the stage from this same ticker, so it stops for the swap: any frame drawn
		// while the extract is awaited would put the moved view on screen.
		const { ticker } = this.application;
		const wasRunning = ticker.started;
		const { x: posX, y: posY } = container.position;
		const { x: scaleX, y: scaleY } = container.scale;
		ticker.stop();
		container.position.set(0, 0);
		container.scale.set(1, 1);
		const { width, height } = this.edit.size;
		try {
			return await this.extractBase64(container, new pixi.Rectangle(0, 0, width, height), {
				...options,
				resolution: (options.width ?? width) / width
			});
		} finally {
			container.position.set(posX, posY);
			container.scale.set(scaleX, scaleY);
			if (wasRunning) ticker.start();
		}
	}

	/**
	 * Capture the on-screen editor viewport as a base64-encoded data URL.
	 *
	 * Reflects the editor's current zoom, pan, and surrounding canvas — what the user sees.
	 * Use {@link captureFrame} for the full-bleed rendered output frame.
	 */
	public async captureViewport(
		options: {
			format?: "png" | "jpeg" | "webp";
			quality?: number;
		} = {}
	): Promise<string> {
		this.application.renderer.render(this.application.stage);
		return this.extractBase64(this.application.stage, undefined, options);
	}

	private extractBase64(
		target: pixi.Container,
		frame: pixi.Rectangle | undefined,
		options: { format?: "png" | "jpeg" | "webp"; quality?: number; resolution?: number }
	): Promise<string> {
		const requested = options.format ?? "png";
		const pixiFormat: "png" | "jpg" | "webp" = requested === "jpeg" ? "jpg" : requested;
		return this.application.renderer.extract.base64({
			target,
			...(frame ? { frame } : {}),
			format: pixiFormat,
			quality: options.quality ?? 0.85,
			// Captures stay in output pixels whatever the screen's density.
			resolution: options.resolution ?? 1
		});
	}

	/**
	 * Sync overlay container and toolbar positions after content transforms change.
	 * Single point of update for all position-dependent UI elements.
	 */
	private syncContentTransforms(): void {
		if (!this.viewportContainer) return;

		this.overlayContainer.scale.x = this.currentZoom;
		this.overlayContainer.scale.y = this.currentZoom;
		this.overlayContainer.position.x = this.viewportContainer.position.x;
		this.overlayContainer.position.y = this.viewportContainer.position.y;
		this.uiController?.updateToolbarPositions();
		this.edit.editorState.set({ canvasZoom: this.currentZoom });
		// Listeners read the frame, which only a loaded canvas has
		if (this.canvasRoot) this.edit.getInternalEvents().emit(InternalEvent.CanvasFrameChanged);
	}

	/** @internal The edit's edges in the root's coordinates */
	public getContentBounds(): { left: number; right: number; top: number; bottom: number } {
		const scaledWidth = this.edit.size.width * this.currentZoom;
		const scaledHeight = this.edit.size.height * this.currentZoom;
		const posX = this.stageLeft + (this.viewportContainer?.position?.x ?? 0);
		const posY = this.viewportContainer?.position?.y ?? 0;

		return {
			left: posX,
			right: posX + scaledWidth,
			top: posY,
			bottom: posY + scaledHeight
		};
	}

	/** @internal */
	public getFrame(): { frame: Rect; stage: Rect } | null {
		if (!this.canvasRoot) return null;
		const left = this.stageLeft;
		return { frame: this.getContentBounds(), stage: { left, top: 0, right: left + this.viewportSize.width, bottom: this.viewportSize.height } };
	}

	/** @internal */
	public registerTimeline(timeline: Timeline): void {
		this.timeline = timeline;
	}

	/**
	 * Get the viewport container for coordinate transforms.
	 * Used by selection handles, export coordinator, and other components
	 * that need to convert between viewport and world coordinates.
	 * @internal
	 */
	public getViewportContainer(): pixi.Container {
		if (!this.viewportContainer) {
			throw new Error("Viewport container not initialized. Call load() first.");
		}
		return this.viewportContainer;
	}

	// ─── Alignment Guides ─────────────────────────────────────────────────────────

	/**
	 * Show an alignment guide line.
	 * @internal
	 */
	public showAlignmentGuide(type: "canvas" | "clip", axis: "x" | "y", position: number, bounds?: { start: number; end: number }): void {
		if (!this.alignmentGuides) return;

		if (type === "canvas") {
			this.alignmentGuides.drawCanvasGuide(axis, position);
		} else if (bounds) {
			this.alignmentGuides.drawClipGuide(axis, position, bounds.start, bounds.end);
		}
	}

	/**
	 * Clear all alignment guides.
	 * @internal
	 */
	public clearAlignmentGuides(): void {
		this.alignmentGuides?.clear();
	}

	/** @internal What a press at a client point would land on among the clips */
	public hitTest(clientX: number, clientY: number): pixi.Container | null {
		// A zoomed-in frame runs on past the element, out of sight
		const { left, top, right, bottom } = this.application.canvas.getBoundingClientRect();
		if (!this.viewportContainer || clientX < left || clientX >= right || clientY < top || clientY >= bottom) return null;
		const point = new pixi.Point();
		this.application.renderer.events.mapPositionToPoint(point, clientX, clientY);
		return new pixi.EventBoundary(this.viewportContainer).hitTest(point.x, point.y);
	}

	// ─── Player Container Management ─────────────────────────────────────────────

	/**
	 * Add a player to the appropriate track container.
	 * @internal Used by PlayerReconciler
	 */
	public addPlayerToTrack(player: Player, trackIndex: number): void {
		if (!this.viewportContainer) return;

		const zIndex = 100000 - (trackIndex + 1) * TRACK_Z_INDEX_PADDING;
		const trackContainerKey = `shotstack-track-${zIndex}`;
		let trackContainer = this.viewportContainer.getChildByLabel(trackContainerKey, false);

		if (!trackContainer) {
			trackContainer = new pixi.Container({ label: trackContainerKey, zIndex });
			this.viewportContainer.addChild(trackContainer);
		}

		trackContainer.addChild(player.getContainer());
	}

	/**
	 * Move a player's container between track containers.
	 * @internal Used by PlayerReconciler
	 */
	public movePlayerBetweenTracks(player: Player, fromTrackIdx: number, toTrackIdx: number): void {
		if (!this.viewportContainer || fromTrackIdx === toTrackIdx) return;

		const fromZIndex = 100000 - (fromTrackIdx + 1) * TRACK_Z_INDEX_PADDING;
		const toZIndex = 100000 - (toTrackIdx + 1) * TRACK_Z_INDEX_PADDING;

		const fromTrackContainerKey = `shotstack-track-${fromZIndex}`;
		const toTrackContainerKey = `shotstack-track-${toZIndex}`;

		const fromTrackContainer = this.viewportContainer.getChildByLabel(fromTrackContainerKey, false);
		let toTrackContainer = this.viewportContainer.getChildByLabel(toTrackContainerKey, false);

		// Create new track container if it doesn't exist
		if (!toTrackContainer) {
			toTrackContainer = new pixi.Container({ label: toTrackContainerKey, zIndex: toZIndex });
			this.viewportContainer.addChild(toTrackContainer);
		}

		// Move player container
		if (fromTrackContainer) {
			fromTrackContainer.removeChild(player.getContainer());
		}
		toTrackContainer.addChild(player.getContainer());

		// Force re-sort
		this.viewportContainer.sortDirty = true;
	}

	/**
	 * Remove an empty track container.
	 * @internal Used by PlayerReconciler
	 */
	public removeTrackContainer(trackIndex: number): void {
		if (!this.viewportContainer) return;

		const zIndex = 100000 - (trackIndex + 1) * TRACK_Z_INDEX_PADDING;
		const trackContainerKey = `shotstack-track-${zIndex}`;
		const trackContainer = this.viewportContainer.getChildByLabel(trackContainerKey, false);

		if (trackContainer) {
			this.viewportContainer.removeChild(trackContainer);
		}
	}

	/**
	 * Update the edit background and viewport mask when size changes.
	 * Called from Edit when output size is changed.
	 * @internal
	 */
	public updateViewportForSize(width: number, height: number, backgroundColor: string): void {
		if (this.editBackground) {
			this.editBackground.clear();
			this.editBackground.fillStyle = { color: sanitizeColor(backgroundColor, "#000000") };
			this.editBackground.rect(0, 0, width, height);
			this.editBackground.fill();
		}

		if (this.viewportMask) {
			this.viewportMask.clear();
			this.viewportMask.rect(0, 0, width, height);
			this.viewportMask.fill(0xffffff);
		}

		this.alignmentGuides?.updateSize(width, height);
	}

	// ─────────────────────────────────────────────────────────────
	// Event Subscriptions (Edit → Canvas visual sync)
	// ─────────────────────────────────────────────────────────────

	/**
	 * Subscribe to Edit events for visual synchronization.
	 * Canvas reacts to these events to update PIXI visuals.
	 */
	private subscribeToEditEvents(): void {
		const internalEvents = this.edit.getInternalEvents();
		internalEvents.on(InternalEvent.PlayerAddedToTrack, this.onPlayerAddedToTrack);
		internalEvents.on(InternalEvent.PlayerMovedBetweenTracks, this.onPlayerMovedBetweenTracks);
		internalEvents.on(InternalEvent.PlayerRemovedFromTrack, this.onPlayerRemovedFromTrack);
		internalEvents.on(InternalEvent.TrackContainerRemoved, this.onTrackContainerRemoved);
		internalEvents.on(InternalEvent.ViewportSizeChanged, this.onViewportSizeChanged);
		this.edit.events.on(EditEvent.PlaybackPause, this.onPlaybackPause);
		internalEvents.on(InternalEvent.ViewportNeedsZoomToFit, this.onViewportNeedsZoomToFit);
	}

	private onPlayerAddedToTrack = ({ player, trackIndex }: { player: Player; trackIndex: number }): void => {
		this.addPlayerToTrack(player, trackIndex);
	};

	private onPlayerMovedBetweenTracks = ({
		player,
		fromTrackIndex,
		toTrackIndex
	}: {
		player: Player;
		fromTrackIndex: number;
		toTrackIndex: number;
	}): void => {
		this.movePlayerBetweenTracks(player, fromTrackIndex, toTrackIndex);
	};

	private onPlayerRemovedFromTrack = ({ player, trackIndex }: { player: Player; trackIndex: number }): void => {
		if (!this.viewportContainer) return;

		const zIndex = 100000 - (trackIndex + 1) * TRACK_Z_INDEX_PADDING;
		const trackContainerKey = `shotstack-track-${zIndex}`;
		const trackContainer = this.viewportContainer.getChildByLabel(trackContainerKey, false);

		if (trackContainer) {
			trackContainer.removeChild(player.getContainer());
		}
	};

	private onTrackContainerRemoved = ({ trackIndex }: { trackIndex: number }): void => {
		this.removeTrackContainer(trackIndex);
	};

	// An export stops the ticker before it pauses, so no tick would be left to hide the notice.
	private onPlaybackPause = (): void => {
		this.bufferingNotice.update(false, true, null);
	};

	private onViewportSizeChanged = ({ width, height, backgroundColor }: { width: number; height: number; backgroundColor: string }): void => {
		this.updateViewportForSize(width, height, backgroundColor);
	};

	private onViewportNeedsZoomToFit = (): void => {
		this.zoomToFit();
	};

	private registerExtensions(): void {
		if (!Canvas.extensionsRegistered) {
			pixi.extensions.add(new AudioLoadParser());
			pixi.extensions.add(new FontLoadParser());
			pixi.extensions.add(new SubtitleLoadParser());
			Canvas.extensionsRegistered = true;
		}
	}

	private async configureApplication(): Promise<void> {
		const options: Partial<pixi.ApplicationOptions> = {
			background: "#000000",
			width: this.viewportSize.width,
			height: this.viewportSize.height,
			antialias: true,
			// Draws at the screen's pixel density, so text and frames stay sharp on phones and retina screens. 2 caps the fill cost on 3x phones.
			resolution: Math.min(window.devicePixelRatio || 1, 2),
			autoDensity: true,
			powerPreference: "high-performance",
			eventFeatures: {
				globalMove: true, // Required for drag handling in SelectionHandles
				move: true,
				click: true,
				wheel: true
			},
			gcActive: false,
			manageImports: false
		};

		await this.application.init(options);
		this.application.ticker.add(this.onTickBound);

		this.application.ticker.maxFPS = 60;
	}

	private onTick(ticker: pixi.Ticker): void {
		this.edit.update(ticker.deltaTime, ms(ticker.deltaMS));
		const idle = !this.edit.isPlaying || this.edit.getPendingCaptures().pending === 0;
		const shown = visibleBounds(this.getContentBounds(), this.viewportSize.width, this.viewportSize.height, this.stageLeft);
		this.bufferingNotice.update(this.edit.isPlaybackBuffering(), idle, shown);

		// Update canvas overlays (selection handles, guides, etc.)
		this.uiController?.updateOverlays(ticker.deltaTime, ticker.deltaMS);
		this.overlayLayers.forEach((_layer, overlay) => overlay.draw?.());

		if (this.timeline) {
			this.timeline.draw();
		}
	}

	private configureStage(): void {
		if (!this.container || !this.background || !this.viewportContainer) {
			throw new Error("Shotstack canvas container not set up.");
		}

		this.container.addChild(this.background);
		this.container.addChild(this.viewportContainer);
		this.container.addChild(this.overlayContainer); // Above content for handles/guides

		this.application.stage.addChild(this.container);

		this.application.stage.eventMode = "static";
		this.application.stage.hitArea = new pixi.Rectangle(0, 0, this.viewportSize.width, this.viewportSize.height);

		this.background.eventMode = "static";
		this.background.on("pointerdown", this.onBackgroundClickBound);
	}

	private onBackgroundClick(event: pixi.FederatedPointerEvent): void {
		if (this.isPanning) return;
		if (event.target === this.background) {
			this.edit.getInternalEvents().emit(InternalEvent.CanvasBackgroundClicked);
		}
	}

	/** @internal */
	public pauseTicker(): void {
		this.application.ticker.remove(this.onTickBound);
	}

	/** @internal */
	public resumeTicker(): void {
		this.application.ticker.add(this.onTickBound);
	}

	public dispose(): void {
		this.bufferingNotice.dispose();
		// Unsubscribe from Edit internal events
		const internalEvents = this.edit.getInternalEvents();
		internalEvents.off(InternalEvent.PlayerAddedToTrack, this.onPlayerAddedToTrack);
		internalEvents.off(InternalEvent.PlayerMovedBetweenTracks, this.onPlayerMovedBetweenTracks);
		internalEvents.off(InternalEvent.PlayerRemovedFromTrack, this.onPlayerRemovedFromTrack);
		internalEvents.off(InternalEvent.TrackContainerRemoved, this.onTrackContainerRemoved);
		internalEvents.off(InternalEvent.ViewportSizeChanged, this.onViewportSizeChanged);
		this.edit.events.off(EditEvent.PlaybackPause, this.onPlaybackPause);
		internalEvents.off(InternalEvent.ViewportNeedsZoomToFit, this.onViewportNeedsZoomToFit);

		const root = document.querySelector<HTMLDivElement>(Canvas.CanvasSelector);
		if (root && root.contains(this.application.canvas)) {
			root.removeChild(this.application.canvas);
		}

		this.application.ticker.remove(this.onTickBound);
		this.background?.off("pointerdown", this.onBackgroundClickBound);

		// Remove canvas root listeners
		this.canvasRoot?.removeEventListener("wheel", this.onWheelBound, { capture: true });
		this.canvasRoot?.removeEventListener("pointerdown", this.onPanPointerDown);
		this.gestures?.dispose();
		this.gestures = null;
		this.tools?.dispose();
		this.stopDrops?.();
		this.tools = null;
		this.layoutTier?.dispose();
		this.layoutTier = undefined;
		this.edit.editorState.set({ tier: null, orientation: "landscape" });
		this.rootObserver?.disconnect();
		document.removeEventListener("focusout", this.queueRefit);
		cancelAnimationFrame(this.refitFrame);
		document.removeEventListener("pointermove", this.onPanPointerMove);
		document.removeEventListener("pointerup", this.onPanPointerUp);
		[
			"--ss-stage-inset",
			"--ss-stage-inset-left",
			"--ss-stage-reserve-right",
			"--ss-stage-reserve-bottom",
			"--ss-stage-claim-left",
			"--ss-stage-claim-right",
			"--ss-stage-claim-bottom"
		].forEach(name => this.canvasRoot?.style.removeProperty(name));
		this.canvasRoot?.removeAttribute("data-ss-claimed");
		this.stopClaims?.();
		this.pane = null;
		this.reserveSide = null;
		this.stageLeft = 0;
		this.canvasRoot = null;

		// Clean up alignment guides
		this.alignmentGuides?.dispose();
		this.alignmentGuides = null;

		// Clean up viewport container elements
		this.editBackground?.destroy();
		this.viewportMask?.destroy();
		this.viewportContainer?.destroy();

		this.background?.destroy();
		this.stopOverlays?.();
		this.overlayLayers.forEach((layer, overlay) => this.unmountOverlay(overlay, layer));
		this.overlayContainer.destroy();
		this.container?.destroy();

		this.uiController = null;
		// `releaseGlobalResources` stays unset: pixi's pools are shared by every canvas in the document.
		this.application.destroy({ removeView: true }, { children: true, texture: true });
	}
}
