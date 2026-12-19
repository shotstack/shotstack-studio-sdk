import { Canvas } from "@canvas/shotstack-canvas";
import {
	type AreaButton,
	type AreaItem,
	type DecorationItem,
	type PanelItem,
	type ToolItem,
	type ViewItem,
	clickPayload,
	isViewArea
} from "@core/areas";
import { lockReason } from "@core/edit-actions";
import type { Edit } from "@core/edit-session";
import type { EditorState } from "@core/editor-state";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { generation } from "@core/generation/generation-plugin";
import { mergeFields } from "@core/merge/merge-fields-plugin";
import { canCarryPrompt, isAiAsset, isPendingAiAsset, promptProperty } from "@core/shared/ai-asset-utils";
import { ShotstackEdit } from "@core/shotstack-edit";
import type * as pixi from "pixi.js";

import { AssetToolbar } from "./asset-toolbar";
import { BaseToolbar, iconButton } from "./base-toolbar";
import { CanvasSettings } from "./canvas-settings";
import { CanvasToolbar, type CanvasToolbarLayout } from "./canvas-toolbar";
import { CanvasZoomControls } from "./canvas-zoom-controls";
import { ClipToolbar } from "./clip-toolbar";
import { GenerateToolbar } from "./generate-toolbar";
import { keyframeMarkers } from "./keyframe-markers-plugin";
import { isEditable, type LayoutTier } from "./layout-tier";
import { MediaToolbar } from "./media-toolbar";
import { ModeToolbar } from "./mode-toolbar";
import { PanelDock } from "./panel-dock";
import { type PanelPosition, PropertiesPanel, type PropertiesLayout, type PropertiesTool } from "./properties-panel";
import { RichCaptionToolbar } from "./rich-caption-toolbar";
import { RichTextToolbar } from "./rich-text-toolbar";
import { SelectionHandles } from "./selection-handles";
import { SvgToolbar } from "./svg-toolbar";
import { TextToImageToolbar } from "./text-to-image-toolbar";
import { TextToSpeechToolbar } from "./text-to-speech-toolbar";
import { TextToolbar } from "./text-toolbar";
import type { ToolbarDragState } from "./toolbar-drag";

// Toolbar positioning constants
const TOOLBAR_WIDTH = 48;
const TOOLBAR_PADDING = 12;
const TOOLBAR_MIN_Y = 80; // Minimum Y to avoid overlapping with top navigation

/** The controls each tool shows in the panel, as selectors. A bare name is a data-action. */
const TOOL_HOOKS: Record<PropertiesTool, string[]> = {
	prompt: [".ss-generate-toolbar", "width", "height", "voice"],
	edit: ["text-edit-toggle"],
	style: [
		"size-down",
		"bold",
		"weight-toggle",
		"font-toggle",
		"font-color-toggle",
		"spacing-toggle",
		"align-cycle",
		"vertical-align-cycle",
		"transform",
		"underline",
		"linethrough",
		"background-toggle",
		"stroke-toggle",
		"style-toggle",
		"[data-fill-color]",
		"[data-corner-radius-input]",
		'.ss-svg-toolbar [data-action="opacity"]'
	],
	volume: ["volume"],
	fade: ["audio-fade"],
	duck: ["duck"],
	fit: ["fit", '.ss-media-toolbar [data-action="opacity"]', '.ss-tti-toolbar [data-action="opacity"]'],
	animate: ["transition-toggle", "effect-toggle", "animation-toggle", "caption-word-anim-toggle", "active-word-toggle", "transition", "effect"],
	source: ["caption-source-toggle"],
	position: ["[data-transform-mount]"],
	timing: ["[data-start-mount]", "[data-length-mount]", "speed"]
};

/** The deprecated types' own prompt fields, which the generate bar's prompt stands in for. Both write the same property. */
const NEVER_SHOWN = ['.ss-tti-toolbar [data-action="prompt"]', '.ss-tts-toolbar [data-action="text"]'];

/** What a hook hides with it: the section around it, or the hook itself. */
const SECTION =
	".ss-toolbar-dropdown, .ss-media-toolbar-dropdown, .ss-toolbar-group, .ss-toolbar-color-wrap, .ss-toolbar-slider-group--inline, .ss-clip-toolbar-section";

const IMAGE_TOOLS: PropertiesTool[] = ["fit", "animate", "position", "timing"];
const TEXT_TOOLS: PropertiesTool[] = ["edit", "style", "animate", "position", "timing"];

/** Each asset type's own tools, in order. Prompt leads where the clip can be generated. */
const TOOL_ROWS: Record<string, PropertiesTool[]> = {
	video: ["volume", "fit", "animate", "position", "timing"],
	image: IMAGE_TOOLS,
	"image-to-video": IMAGE_TOOLS,
	"text-to-image": IMAGE_TOOLS,
	audio: ["volume", "fade", "duck", "timing"],
	"text-to-speech": ["volume", "fade", "timing"],
	text: TEXT_TOOLS,
	"rich-text": TEXT_TOOLS,
	"rich-caption": ["style", "animate", "source", "position", "timing"],
	svg: ["style", "animate", "position", "timing"]
};

function modeButton({ id, label, icon }: ToolItem): HTMLElement {
	const button = iconButton("ss-toolbar-mode-btn", label, icon);
	button.dataset["mode"] = id;
	button.toggleAttribute("data-plugin-mode", true);
	button.title = label;
	return button;
}

/** The stage edge each canvas toolbar layout sits along, which the edit has to stay clear of */
const STRIP_EDGE = { sidebar: null, strip: "bottom", "strip-vertical": "right" } as const;

/**
 * Configuration for a toolbar button.
 */
export interface ToolbarButtonConfig {
	/** Unique identifier for the button (used in event names) */
	id: string;
	/** SVG icon markup */
	icon: string;
	/** Tooltip text shown on hover */
	tooltip: string;
	/** Whether to show a divider before this button */
	dividerBefore?: boolean;
}

/**
 * Payload passed to button click handlers.
 */
export interface ButtonClickPayload {
	/** Current playback position in seconds */
	position: number;
	/** Currently selected clip, if any */
	selectedClip: { trackIndex: number; clipIndex: number } | null;
}

/**
 * Event map for UIController button events.
 * Events are typed as `button:${buttonId}`.
 */
export type UIButtonEventMap = Record<`button:${string}`, ButtonClickPayload>;

/**
 * Interface for HTML/DOM UI components that can be registered with UIController.
 * Toolbars, inspectors, and other UI elements should implement this interface.
 */
/** @internal */
export interface UIRegistration {
	/** Mount the component to a parent container */
	mount(container: HTMLElement): void;
	/** Show the component for a specific clip (optional - utilities may not need this) */
	show?(trackIndex: number, clipIndex: number): void;
	/** Hide the component */
	hide?(): void;
	/** Clean up resources */
	dispose(): void;
}

/**
 * Interface for PixiJS-based overlays that render on the canvas.
 * Used for interactive elements like selection handles, alignment guides, etc.
 */
/** @internal */
export interface CanvasOverlayRegistration {
	/** Mount to PixiJS container */
	mount(container: pixi.Container, app: pixi.Application): void;
	/** Called each frame to update state */
	update(deltaTime: number, elapsed: number): void;
	/** Called each frame to render */
	draw(): void;
	/** Clean up resources */
	dispose(): void;
}

/**
 * Options for UIController configuration.
 */
export interface UIControllerOptions {
	/** Enable selection handles for drag/resize/rotate interactions. Default: true */
	selectionHandles?: boolean;
	/** Enable merge fields UI (the merge-fields plugin, autocomplete). Default: false (vanilla video editor) */
	mergeFields?: boolean;
	/** Maximum total pixels allowed for resolution picker input. Omit for unlimited. */
	maxPixels?: number;
}

/**
 * Controller for managing UI elements (toolbars, utilities) separately from Canvas.
 *
 * This enables:
 * - Pure preview mode (Canvas without UI)
 * - Optional UI element loading
 *
 * @example
 * ```typescript
 * const ui = UIController.create(edit, canvas, { mergeFields: true });
 * ui.registerButton({ id: "text", icon: "...", tooltip: "Add Text" });
 * ```
 */
export class UIController {
	private toolbars = new Map<string, UIRegistration>();
	private utilities: UIRegistration[] = [];
	private canvasOverlays: CanvasOverlayRegistration[] = [];
	private container: HTMLElement | null = null;
	private canvas: Canvas | null = null;
	private isDisposed = false;

	/** Whether merge fields UI is enabled (the merge-fields plugin, autocomplete) */
	readonly mergeFieldsEnabled: boolean;
	/** Our plugins that this controller added, which leave with it */
	private readonly installed: string[] = [];
	/** Whether selection handles are enabled for drag/resize/rotate */
	private readonly selectionHandlesEnabled: boolean;
	/** Maximum total pixels for resolution picker (undefined = unlimited) */
	private readonly maxPixels?: number;

	// Toolbar mode switching
	private clipToolbar: ClipToolbar | null = null;
	private generateToolbar: GenerateToolbar | null = null;
	private modeToolbar: ModeToolbar | null = null;
	private panel: PropertiesPanel | null = null;
	private dock: PanelDock | null = null;
	/** The open panel, as this UI last showed it */
	private openPanel: string | null = null;
	private tapEcho: AbortController | null = null;
	private canvasSettings: CanvasSettings | null = null;
	private toolbarMode = "asset";
	// The tool last picked on a touch screen, which outlasts a clip whose row lacks it
	private tool: string | null = null;
	// A clip still to generate opens on Prompt, and a double tap on its target, until the next selection or a tool picked from the row
	private selectionTool: string | null = null;
	private generationListeners: Array<() => void> = [];
	/** Plugin tools' views, each in a wrapper of ours, so it moves between the canvas and the panel as the panel comes and goes */
	private readonly toolViews = new Map<ViewItem["view"], HTMLElement>();
	/** The shown toolbars, whose fields' locks follow the edit */
	private fieldRoots: readonly HTMLElement[] = [];
	/** Plugins' decorations on each of our fields, by the item that made them */
	private readonly decorations = new Map<HTMLElement, Map<DecorationItem, { view: ViewItem["view"]; slot: HTMLElement }>>();
	private currentAssetType: string | null = null;
	private currentTrackIndex = -1;
	private currentClipIndex = -1;
	private onKeyDownBound: (e: KeyboardEvent) => void;

	private stopListening: Array<() => void> = [];
	/** Plugin views mounted so far, with the asset type whose area holds each */
	private readonly pluginViews = new Map<UIRegistration, string>();
	private toolbarRoot: HTMLElement | null = null;
	private tier: LayoutTier | null = null;

	// Button registry
	private buttonRegistry: ToolbarButtonConfig[] = [];
	private buttonEvents = new EventEmitter<UIButtonEventMap & { "buttons:changed": void }>();
	private assetToolbar: AssetToolbar | null = null;
	private canvasToolbar: CanvasToolbar | null = null;
	private zoomControls: CanvasZoomControls | null = null;
	private layout: CanvasToolbarLayout = "sidebar";
	private layoutWidth = 0;
	private stopWatchingLayout: Array<() => void> = [];

	// Track auto-calculated positions for sidebar offset computation
	private lastAutoAssetX = 0;
	private lastAutoAssetY = 0;
	private lastAutoCanvasX = 0;
	private lastAutoCanvasY = 0;

	// ─── Static Factory Methods ─────────────────────────────────────────────────

	/**
	 * Create a UIController with all standard toolbars pre-registered.
	 * This is the recommended way to create a UIController for most use cases.
	 *
	 * @param edit - The Edit instance
	 * @param canvas - The Canvas instance
	 * @param options - Configuration options
	 * @returns A fully configured UIController
	 *
	 * @example
	 * ```typescript
	 * const ui = UIController.create(edit, canvas, { mergeFields: true });
	 * ui.registerButton({ id: "text", icon: "...", tooltip: "Add Text" });
	 * ui.on("button:text", ({ position }) => { ... });
	 * ```
	 */
	static create(edit: Edit, canvas: Canvas, options: UIControllerOptions = {}): UIController {
		const ui = new UIController(edit, canvas, options);
		ui.subscribeToEvents();
		canvas.setUIController(ui);
		ui.registerStandardToolbars(canvas);

		// Auto-mount if canvas is already loaded (element exists in DOM)
		// This handles the case where UIController is created after canvas.load()
		const root = document.querySelector<HTMLElement>(Canvas.CanvasSelector);
		if (root && root.querySelector("canvas")) {
			ui.mount(root); // mount() handles deferred positioning via double rAF
		}

		return ui;
	}

	/**
	 * Create a minimal UIController without pre-registered toolbars.
	 * Use this when you only need custom buttons without default toolbars.
	 *
	 * @param edit - The Edit instance
	 * @param canvas - Optional Canvas instance
	 * @returns A minimal UIController ready for custom configuration
	 *
	 * @example
	 * ```typescript
	 * const ui = UIController.minimal(edit, canvas);
	 * ui.registerButton({ id: "text", icon: "...", tooltip: "Add Text" });
	 * ```
	 */
	static minimal(edit: Edit, canvas?: Canvas): UIController {
		const ui = new UIController(edit, canvas ?? null, {});
		ui.subscribeToEvents();
		if (canvas) canvas.setUIController(ui);
		return ui;
	}

	// ─── Private Constructor ────────────────────────────────────────────────────

	/**
	 * Private constructor - use UIController.create() or UIController.minimal() instead.
	 */
	private constructor(edit: Edit, canvas: Canvas | null, options: UIControllerOptions) {
		this.edit = edit;
		this.canvas = canvas;
		// Auto-detect Shotstack mode unless explicitly overridden
		this.mergeFieldsEnabled = options.mergeFields ?? edit instanceof ShotstackEdit;
		// A host that installs one of ours itself keeps it
		[this.mergeFieldsEnabled && mergeFields(), keyframeMarkers(), generation()].forEach(plugin => {
			if (!plugin || edit.plugins.has(plugin.name)) return;
			edit.use(plugin);
			this.installed.push(plugin.name);
		});
		this.selectionHandlesEnabled = options.selectionHandles ?? true;
		this.maxPixels = options.maxPixels;
		this.onKeyDownBound = this.onKeyDown.bind(this);
	}

	private readonly edit: Edit;

	/**
	 * Subscribe to edit events. Called by factory methods.
	 */
	private subscribeToEvents(): void {
		this.edit.events.on(EditEvent.ClipSelected, this.onClipSelected);
		this.edit.events.on(EditEvent.SelectionCleared, this.onSelectionCleared);
		// Subscribed before the bars mount, so the sheet is open by the time a text bar focuses its field
		this.edit.getInternalEvents().on(InternalEvent.CanvasClipDoubleClicked, this.onClipDoubleClicked);
		this.edit.getInternalEvents().on(EditEvent.EditChanged, this.onEditChanged);
		this.stopListening = [this.edit.areas.on(this.onAreaChanged), this.edit.editorState.on(this.onEditorState)];
	}

	/**
	 * Register all standard toolbars. Called by create() factory.
	 */
	private registerStandardToolbars(canvas: Canvas): void {
		// Selection handles
		if (this.selectionHandlesEnabled) {
			this.registerCanvasOverlay(new SelectionHandles(this.edit));
		}

		// Asset-specific toolbars
		this.registerToolbar("text", new TextToolbar(this.edit));
		this.registerToolbar("rich-text", new RichTextToolbar(this.edit));
		this.registerToolbar("rich-caption", new RichCaptionToolbar(this.edit));
		this.registerToolbar("svg", new SvgToolbar(this.edit));
		this.registerToolbar(["video", "image"], new MediaToolbar(this.edit));
		this.registerToolbar("audio", new MediaToolbar(this.edit));

		// AI asset toolbars
		this.registerToolbar("text-to-image", new TextToImageToolbar(this.edit));
		this.registerToolbar("image-to-video", new MediaToolbar(this.edit));
		this.registerToolbar("text-to-speech", new TextToSpeechToolbar(this.edit));

		// Utilities
		this.canvasToolbar = new CanvasToolbar(this.edit, { maxPixels: this.maxPixels });
		this.registerUtility(this.canvasToolbar);
		this.zoomControls = new CanvasZoomControls(canvas);
		this.registerUtility(this.zoomControls);

		// Wire up toolbar callbacks to Edit methods
		this.canvasToolbar.onResolutionChange((w, h) => this.edit.setOutputSize(w, h));
		this.canvasToolbar.onFpsChange(fps => this.edit.setOutputFps(fps));
		this.canvasToolbar.onBackgroundChange(color => this.edit.setTimelineBackground(color));

		this.assetToolbar = new AssetToolbar(this);
		this.registerUtility(this.assetToolbar);

		this.clipToolbar = new ClipToolbar(this.edit);
		this.generateToolbar = new GenerateToolbar(this.edit);
		this.modeToolbar = new ModeToolbar(this.edit);
		this.panel = new PropertiesPanel(
			this.edit,
			(docked, side) => this.canvas?.setStageInset(docked, side),
			tool => {
				this.tool = tool;
				this.showTool(null);
			}
		);
		this.dock = new PanelDock(
			(docked, side) => this.canvas?.setStageInset(docked, side),
			() => this.edit.actions.run("panel.close", undefined)
		);
	}

	// ─── Public API ─────────────────────────────────────────────────────────────

	/**
	 * Register a toolbar for one or more asset types.
	 * When a clip of that type is selected, the toolbar will be shown.
	 *
	 * @param assetTypes - Single type or array of types (e.g., 'text', ['video', 'image'])
	 * @param toolbar - The toolbar component implementing UIRegistration
	 * @returns this (for chaining)
	 * @internal
	 */
	registerToolbar(assetTypes: string | string[], toolbar: UIRegistration): this {
		const types = Array.isArray(assetTypes) ? assetTypes : [assetTypes];
		for (const type of types) {
			this.toolbars.set(type, toolbar);
		}
		return this;
	}

	/**
	 * Register a utility component (Inspector, custom overlays, etc.).
	 * Utilities are mounted but not tied to clip selection.
	 *
	 * @param component - The utility component implementing UIRegistration
	 * @returns this (for chaining)
	 * @internal
	 */
	registerUtility(component: UIRegistration): this {
		this.utilities.push(component);
		return this;
	}

	/**
	 * Register a PixiJS-based canvas overlay (SelectionHandles, AlignmentGuides, etc.).
	 * Overlays render on the canvas and receive update/draw calls each frame.
	 *
	 * @param overlay - The overlay component implementing CanvasOverlayRegistration
	 * @returns this (for chaining)
	 * @internal
	 */
	registerCanvasOverlay(overlay: CanvasOverlayRegistration): this {
		this.canvasOverlays.push(overlay);
		return this;
	}

	/**
	 * Mount all registered UI components to a container.
	 * Should be called after all registrations are complete.
	 *
	 * @param container - The DOM element to mount UI components into
	 */
	mount(container: HTMLElement): void {
		this.container = container;

		// Find the canvas container - toolbars need to mount here for correct positioning
		const canvasContainer = document.querySelector<HTMLElement>(Canvas.CanvasSelector) ?? container;
		this.toolbarRoot = canvasContainer;

		// Mount all toolbars to canvas container
		const mountedToolbars = new Set<UIRegistration>();
		for (const toolbar of this.toolbars.values()) {
			if (!mountedToolbars.has(toolbar)) {
				toolbar.mount(canvasContainer);
				mountedToolbars.add(toolbar);
			}
		}

		// Mount ClipToolbar to canvas container (managed separately for mode toggle)
		this.clipToolbar?.mount(canvasContainer);
		this.generateToolbar?.mount(canvasContainer);
		this.modeToolbar?.mount(canvasContainer);

		// Mount utilities, passing drag reset to sidebar toolbars
		const resetPositions = () => this.updateToolbarPositions();
		for (const utility of this.utilities) {
			if (utility === this.assetToolbar) {
				this.assetToolbar.mount(canvasContainer, { onDragReset: resetPositions });
			} else if (utility === this.canvasToolbar) {
				this.canvasToolbar.mount(canvasContainer, { onDragReset: resetPositions });
				this.syncCanvasSections();
			} else {
				utility.mount(canvasContainer);
			}
		}

		// Mount canvas overlays to the PixiJS overlay container
		if (this.canvas) {
			for (const overlay of this.canvasOverlays) {
				overlay.mount(this.canvas.overlayContainer, this.canvas.application);
			}
		}

		this.panel?.mount(canvasContainer);
		this.dock?.mount(canvasContainer);
		this.watchLayout(canvasContainer);

		// Toolbars mount to canvasContainer, not this.container, so that is where the buttons live.
		canvasContainer.addEventListener("click", this.onModeClick);

		// Backtick key shortcut for mode toggle
		document.addEventListener("keydown", this.onKeyDownBound);

		// Keep the generate segment's in-flight marker current.
		const internalEvents = this.edit.getInternalEvents();
		for (const name of [EditEvent.ClipGenerationStarted, EditEvent.ClipGenerationCompleted, EditEvent.ClipGenerationFailed] as const) {
			const handler = (): void => this.syncModes();
			internalEvents.on(name, handler);
			this.generationListeners.push(() => internalEvents.off(name, handler));
		}

		// Registering a generator after mount can make the generate segment newly available.
		const onGeneratorChanged = (): void => {
			this.syncModes();
			this.updateToolbarVisibility();
		};
		internalEvents.on(InternalEvent.AssetGeneratorChanged, onGeneratorChanged);
		this.generationListeners.push(() => internalEvents.off(InternalEvent.AssetGeneratorChanged, onGeneratorChanged));
		let generating = this.edit.plugins.has("generation");
		// Stops before dispose removes our plugins, which would hide a bar whose typed text is still to apply
		this.stopListening.push(
			this.edit.plugins.on(() => {
				if (this.edit.plugins.has("generation") === generating) return;
				generating = !generating;
				onGeneratorChanged();
			})
		);

		// A clip selected before mount sent its event before these bars could show it
		const selected = this.edit.getSelectedClipInfo();
		if (selected) this.onClipSelected(selected);
		this.syncPanels(this.edit.editorState.get().panel);

		// Position toolbars after DOM is ready
		// Using nested rAF to ensure layout is complete before measuring
		requestAnimationFrame(() => {
			requestAnimationFrame(() => {
				this.updateToolbarPositions();
			});
		});
	}

	/**
	 * Update all canvas overlays. Called by Canvas each tick.
	 * @internal
	 */
	updateOverlays(deltaTime: number, elapsed: number): void {
		for (const overlay of this.canvasOverlays) {
			overlay.update(deltaTime, elapsed);
			overlay.draw();
		}
	}

	/**
	 * Position a sidebar toolbar at autoX/autoY, applying the user's drag offset if present.
	 */
	private applySidebarPosition(
		toolbar: { getDragState(): ToolbarDragState | null; setPosition(x: number, y: number): void } | null,
		autoX: number,
		autoY: number,
		lastAutoX: number,
		lastAutoY: number
	): void {
		if (!toolbar) return;
		const drag = toolbar.getDragState();
		if (drag?.hasUserPosition) {
			toolbar.setPosition(autoX + (drag.userX - lastAutoX), autoY + (drag.userY - lastAutoY));
		} else {
			toolbar.setPosition(autoX, autoY);
		}
	}

	/** Touch screens get the strip in place of the sidebars; the tier, the orientation and the registered buttons decide what it holds. */
	private watchLayout(root: HTMLElement): void {
		this.stopWatchingLayout.forEach(stop => stop());
		this.layout = "sidebar";
		// A host without matchMedia, such as jsdom, has no touch layout to watch, so it keeps the desktop sidebars
		if (!this.canvasToolbar || !window.matchMedia) return;

		const landscape = window.matchMedia("(orientation: landscape)");
		// Some WebViews shrink the layout viewport for the keyboard, which can turn a portrait phone landscape
		const sync = (focused: EventTarget | null): void => {
			if (!isEditable(focused)) this.syncCanvasLayout(root, landscape.matches);
			// A keyboard changes only the height. A turn or a fold changes the width too, and docking moves no node, so typing goes on.
			else if (root.getBoundingClientRect().width !== this.layoutWidth) this.syncPanel(root, this.panelLayout(landscape.matches), true);
		};
		const onChange = (): void => sync(document.activeElement);
		const onFocusOut = (e: FocusEvent): void => sync(e.relatedTarget ?? document.activeElement);
		// The strip's room follows the stage's size and the inset a docked pane writes on it; a field in focus holds it, as it holds the layout
		const fit = (): void => {
			if (!isEditable(document.activeElement)) this.canvasToolbar?.fitStrip();
		};
		const resizes = new ResizeObserver(fit);
		const insets = new MutationObserver(fit);
		resizes.observe(root);
		insets.observe(root, { attributes: true, attributeFilter: ["style"] });

		landscape.addEventListener("change", onChange);
		document.addEventListener("focusout", onFocusOut);
		this.stopWatchingLayout = [
			() => landscape.removeEventListener("change", onChange),
			() => document.removeEventListener("focusout", onFocusOut),
			() => resizes.disconnect(),
			() => insets.disconnect(),
			() => this.canvas?.setStageReserve(null),
			this.canvas?.getLayoutTier()?.subscribe(onChange) ?? (() => {}),
			this.edit.areas.on(area => area === "layout" && onChange()),
			() => root.removeAttribute("data-ss-toolbars"),
			this.onButtonsChanged(() => this.syncHostButtons())
		];
		this.syncCanvasLayout(root, landscape.matches);
		this.syncHostButtons();
	}

	private syncCanvasLayout(root: HTMLElement, landscape: boolean): void {
		const { canvasToolbar } = this;
		const tier = this.layoutTier;
		const { toolbars, panels } = this.edit.areas.layout(tier);
		this.syncPanel(root, this.panelLayout(landscape));
		this.dock?.setPosition(this.placed(panels, landscape).position);
		if (toolbars === "bottom") root.setAttribute("data-ss-toolbars", toolbars);
		else root.removeAttribute("data-ss-toolbars");
		let layout: CanvasToolbarLayout = "strip";
		if (tier === "desktop") layout = "sidebar";
		else if (tier === "compact" && landscape) layout = "strip-vertical";
		if (!canvasToolbar) return;

		if (layout !== this.layout) {
			this.layout = layout;
			canvasToolbar.setLayout(layout);
			this.canvas?.setStageReserve(STRIP_EDGE[layout]);
			this.zoomControls?.dispose();
			this.zoomControls?.mount(canvasToolbar.getZoomMount() ?? root, layout === "strip-vertical");
			this.updateToolbarPositions();
		}
		this.syncCanvasSections();
	}

	/** Plugins' sections for the tier, then the strip refit around them */
	private syncCanvasSections(): void {
		this.canvasToolbar?.setSections(this.edit.areas.items<ToolItem>("canvas.settings", [], this.layoutTier));
		this.canvasToolbar?.fitStrip();
	}

	/** The properties panel's place in the layout of the tier, if it has one */
	private panelLayout(landscape: boolean): PropertiesLayout | null {
		const { properties } = this.edit.areas.layout(this.layoutTier);
		return properties && this.placed(properties, landscape);
	}

	/** Docked to a side a panel stays open. A phone's is a sheet, along the bottom while the screen is taller than wide and along a side otherwise. */
	private placed(position: PanelPosition, landscape: boolean): PropertiesLayout {
		if (this.layoutTier !== "compact") return { position, persistent: position !== "bottom" };
		if (!landscape) return { position: "bottom", persistent: false };
		return { position: position === "bottom" ? "right" : position, persistent: false };
	}

	/** Moves the hosted toolbars only when the panel comes or goes, because a move blurs a focused field, so while held only the layout follows. */
	private syncPanel(root: HTMLElement, layout: PropertiesLayout | null, held = false): void {
		const { panel } = this;
		const bars = this.hostedBars();
		if (!panel || !bars[0]) return;
		this.layoutWidth = root.getBoundingClientRect().width;
		const hosting = panel.body.contains(bars[0]);
		if (!!layout === hosting) {
			if (layout) panel.setLayout(layout);
			this.syncLauncher();
			return;
		}
		if (held) return;

		if (layout) {
			panel.setLayout(layout);
			this.canvasSettings ??= new CanvasSettings(this.edit, (width, height) => this.canvasToolbar?.handleCustomSizeChange(width, height));
			panel.body.append(this.canvasSettings.element, ...bars);
		} else {
			root.prepend(...bars);
			panel.setLayout(null);
		}
		this.updateToolbarVisibility();
	}

	/** The hosted bars' containers, the clip bar first. Video and image share one bar. */
	private hostedBars(): HTMLElement[] {
		const bars = new Set([this.clipToolbar, this.generateToolbar, ...Object.keys(TOOL_ROWS).map(type => this.toolbars.get(type))]);
		return [...bars].flatMap(bar => (bar instanceof BaseToolbar && bar.getContainer()) || []);
	}

	/** The selected clip's tools stand in for the hosted toolbars. With no clip the sheet closes, and the docked pane shows the edit's settings in the strip's place. */
	private syncLauncher(): void {
		const { panel } = this;
		if (!panel) return;
		const row = this.toolRow();
		const tool = this.currentTool(row);
		panel.setHosted(row.length > 0);
		panel.setTools(row, tool);
		this.edit.editorState.set({ tool });
		const settings = panel.isOpen && row.length === 0;
		this.canvasSettings?.element.toggleAttribute("hidden", !settings);
		this.canvasToolbar?.setSettingsHidden(settings);
	}

	/** The plugins' modes lead the selected clip's tools, and their sections follow. */
	private toolRow(): Array<AreaItem | ToolItem> {
		if (!this.hasVisibleToolbar()) return [];
		return [...this.modes().filter(mode => "view" in mode), ...this.tools(), ...this.sections()];
	}

	private sections(): ToolItem[] {
		return this.edit.areas.items<ToolItem>("sections", [], this.layoutTier, this.currentAssetType ?? "");
	}

	/** Ours by id, as the plugins leave them, with the plugins' tools for this clip's type */
	private tools(): Array<AreaItem | ToolItem> {
		const type = this.currentAssetType ?? "";
		const own = TOOL_ROWS[type] ?? ["position", "timing"];
		const row = this.isGenerateModeAvailable() ? ["prompt", ...own] : own;
		return this.edit.areas.items<AreaItem | ToolItem>(
			"properties.tools",
			row.map(id => ({ id })),
			this.layoutTier,
			type
		);
	}

	/** The tool picked last while this row has it, as `effectiveMode` keeps generate. */
	private currentTool(row: ReadonlyArray<AreaItem>): string | null {
		const ids = row.map(({ id }) => id);
		if (this.selectionTool && ids.includes(this.selectionTool)) return this.selectionTool;
		return this.tool && ids.includes(this.tool) ? this.tool : this.defaultTool(ids);
	}

	private defaultTool(row: string[]): string | null {
		const asset = this.edit.getResolvedClip(this.currentTrackIndex, this.currentClipIndex)?.asset;
		const prompt: unknown = asset && Reflect.get(asset, promptProperty(asset));
		if (row[0] === "prompt" && typeof prompt === "string" && prompt.trim()) return "prompt";
		const modes = new Set(this.modes().map(({ id }) => id));
		return row.find(tool => tool !== "prompt" && !modes.has(tool)) ?? null;
	}

	private isHosting(): boolean {
		const bar = this.clipToolbar?.getContainer();
		return !!bar && !!this.panel?.body.contains(bar);
	}

	/** Leaves the bars showing, so text still waiting to apply and a font search outlast the switch. */
	private showTool(selectionTool: string | null): void {
		this.selectionTool = selectionTool;
		this.generateToolbar?.showModels(false);
		this.syncLauncher();
		this.applyTool();
	}

	private applyTool(): void {
		this.hostedBars().forEach(bar => [bar, ...bar.querySelectorAll("[data-ss-off]")].forEach(el => el.removeAttribute("data-ss-off")));
		const body = this.panel?.body;
		if (!body || !this.isHosting()) return;
		const sections = (hooks: string[]): Element[] =>
			hooks.flatMap(hook =>
				[...body.querySelectorAll(/^[a-z-]+$/.test(hook) ? `[data-action="${hook}"]` : hook)].map(el => el.closest(SECTION) ?? el)
			);
		const row = this.toolRow();
		const tool = row.find(({ id }) => id === this.currentTool(row));
		const view = tool && "view" in tool ? tool.view : null;
		const shown = new Set(tool && !view ? sections(TOOL_HOOKS[tool.id as PropertiesTool]) : []);
		sections([...Object.values(TOOL_HOOKS).flat(), ...NEVER_SHOWN]).forEach(section => section.toggleAttribute("data-ss-off", !shown.has(section)));
		this.showToolViews(new Map(view ? [[view, body]] : []));
	}

	/** Mounts each view the first time it shows, in its parent */
	private showToolViews(shown: ReadonlyMap<ViewItem["view"], HTMLElement>): void {
		for (const [view, parent] of shown) {
			const wrapper = this.toolViews.get(view) ?? document.createElement("div");
			if (wrapper.parentElement !== parent) parent.append(wrapper);
			if (!this.toolViews.has(view)) {
				wrapper.className = "ss-plugin-tool";
				this.toolViews.set(view, wrapper);
				view.mount(wrapper);
			}
		}
		for (const [view, wrapper] of this.toolViews) {
			const on = shown.has(view);
			wrapper.hidden = !on;
			if (on) view.show?.(this.currentTrackIndex, this.currentClipIndex);
			else view.hide?.();
		}
	}

	/** Disposes the views of tools that left the area */
	private keepToolViews(): void {
		const { areas } = this.edit;
		const views = (["properties.tools", "modes", "sections"] as const).flatMap(area => areas.brought<ToolItem>(area).map(({ view }) => view));
		this.toolViews.forEach((wrapper, view) => {
			if (views.includes(view)) return;
			view.dispose();
			wrapper.remove();
			this.toolViews.delete(view);
		});
		if (this.toolbarRoot) this.updateToolbarVisibility();
	}

	/** The tier the panel placement follows */
	private get layoutTier(): LayoutTier {
		return this.canvas?.getLayoutTier()?.tier ?? "desktop";
	}

	private readonly onAreaChanged = (area: string): void => {
		if (area === "canvas.assets") this.buttonEvents.emit("buttons:changed");
		if (area === "panels") this.dock?.keep(this.edit.areas.items<PanelItem>("panels", []).map(({ view }) => view));
		if (area === "modes") this.syncModes();
		if (area === "canvas.settings") this.syncCanvasSections();
		if (area === "fields" && this.toolbarRoot) this.updateToolbarVisibility();
		if (area === "properties.tools" || area === "modes" || area === "sections") this.keepToolViews();
		if (!isViewArea(area)) return;
		this.pluginViews.forEach((type, view) => {
			if (this.edit.areas.brought<ViewItem>(`toolbar.${type}`).some(item => item.view === view)) return;
			view.dispose();
			this.pluginViews.delete(view);
		});
		if (this.toolbarRoot && (area === "toolbar.clip" || area === `toolbar.${this.currentAssetType}`)) this.updateToolbarVisibility();
	};

	/** The asset type's toolbars: ours, as the plugins leave it on the tier the panel placement follows */
	private toolbarViews(type: string): UIRegistration[] {
		const ours = type === "clip" ? this.clipToolbar : this.toolbars.get(type);
		const own: ViewItem[] = ours ? [{ id: type, view: ours }] : [];
		return this.edit.areas.items<ViewItem>(`toolbar.${type}`, own, this.layoutTier).map(({ view }) => view);
	}

	/** A plugin's view mounts when first shown */
	private mountedView(view: UIRegistration, type: string): UIRegistration | null {
		if (this.pluginViews.has(view) || view === this.clipToolbar || [...this.toolbars.values()].includes(view)) return view;
		if (!this.toolbarRoot) return null;
		view.mount(this.toolbarRoot);
		this.pluginViews.set(view, type);
		return view;
	}

	/** Plugin buttons can keep to some tiers. */
	private readonly onEditorState = ({ tier, panel }: EditorState): void => {
		if (panel !== this.openPanel) this.syncPanels(panel);
		if (tier === this.tier) return;
		this.tier = tier;
		this.buttonEvents.emit("buttons:changed");
	};

	/** One panel shows at a time. A docked pane comes back when a plugin's panel closes. */
	private syncPanels(panel: string | null): void {
		const was = this.openPanel;
		this.openPanel = panel;
		const item = this.edit.areas.items<PanelItem>("panels", []).find(({ id }) => id === panel);
		if (item) {
			this.panel?.close();
			this.dock?.open(item);
			return;
		}
		this.dock?.close();
		if (was && was !== "properties") this.syncLauncher();
	}

	private syncHostButtons(): void {
		const items = this.getButtons().map(({ id, tooltip }) => ({ name: id, label: tooltip }));
		this.canvasToolbar?.setHostButtons(items, id => this.emitButtonClick(id));
	}

	/**
	 * Update toolbar positions to be adjacent to the canvas content.
	 * Uses position: absolute within the canvas container.
	 * Called by Canvas after zoom, pan, or resize operations.
	 * @internal
	 */
	updateToolbarPositions(): void {
		if (!this.canvas || this.layout !== "sidebar") return;

		const bounds = this.canvas.getContentBounds();
		const containerEl = document.querySelector<HTMLElement>(Canvas.CanvasSelector);
		const containerWidth = containerEl?.clientWidth ?? window.innerWidth;
		const containerHeight = containerEl?.clientHeight ?? window.innerHeight;

		// Coordinates are already relative to the container (bounds come from PixiJS viewport)
		const videoCenterY = (bounds.top + bounds.bottom) / 2;

		// Clamp Y within container bounds
		const clampedY = Math.max(TOOLBAR_MIN_Y, Math.min(containerHeight - TOOLBAR_MIN_Y, videoCenterY));

		// A pane docked beside the stage covers that edge of the container
		const inset = (name: string): number => parseFloat(containerEl?.style.getPropertyValue(name) ?? "") || 0;

		// Left toolbar: to the left of video content
		const leftX = Math.max(inset("--ss-stage-inset-left") + TOOLBAR_PADDING, bounds.left - TOOLBAR_WIDTH - TOOLBAR_PADDING);

		// Right toolbar: to the right of video content
		const maxRightX = containerWidth - inset("--ss-stage-inset") - TOOLBAR_WIDTH - TOOLBAR_PADDING;
		const rightX = Math.min(maxRightX, bounds.right + TOOLBAR_PADDING);

		// Position sidebars with user drag offset applied
		this.applySidebarPosition(this.assetToolbar, leftX, clampedY, this.lastAutoAssetX, this.lastAutoAssetY);
		this.lastAutoAssetX = leftX;
		this.lastAutoAssetY = clampedY;

		this.applySidebarPosition(this.canvasToolbar, rightX, clampedY, this.lastAutoCanvasX, this.lastAutoCanvasY);
		this.lastAutoCanvasX = rightX;
		this.lastAutoCanvasY = clampedY;
	}

	/**
	 * Dispose all registered UI components and clean up event listeners.
	 */
	dispose(): void {
		if (this.isDisposed) return;
		this.isDisposed = true;

		this.edit.events.off(EditEvent.ClipSelected, this.onClipSelected);
		this.edit.events.off(EditEvent.SelectionCleared, this.onSelectionCleared);
		this.edit.getInternalEvents().off(InternalEvent.CanvasClipDoubleClicked, this.onClipDoubleClicked);
		this.edit.getInternalEvents().off(EditEvent.EditChanged, this.onEditChanged);
		this.stopListening.forEach(stop => stop());
		this.stopListening = [];
		this.installed.forEach(name => this.edit.removePlugin(name));

		// Remove keyboard listener
		document.removeEventListener("keydown", this.onKeyDownBound);

		this.toolbarRoot?.removeEventListener("click", this.onModeClick);
		this.stopWatchingLayout.forEach(stop => stop());
		this.stopWatchingLayout = [];

		// Dispose toolbars (avoid double-dispose for shared instances)
		const disposedToolbars = new Set<UIRegistration>();
		for (const toolbar of this.toolbars.values()) {
			if (!disposedToolbars.has(toolbar)) {
				toolbar.dispose();
				disposedToolbars.add(toolbar);
			}
		}

		this.clipToolbar?.dispose();
		this.generateToolbar?.dispose();
		this.modeToolbar?.dispose();
		this.panel?.dispose();
		this.panel = null;
		this.dock?.dispose();
		this.dock = null;
		this.openPanel = null;
		this.tapEcho?.abort();
		this.canvasSettings?.dispose();
		this.canvasSettings = null;

		for (const off of this.generationListeners) off();
		this.generationListeners = [];

		// Dispose utilities
		for (const utility of this.utilities) {
			utility.dispose();
		}

		// Dispose canvas overlays
		for (const overlay of this.canvasOverlays) {
			overlay.dispose();
		}

		this.pluginViews.forEach((_, view) => view.dispose());
		this.pluginViews.clear();
		this.toolViews.forEach((wrapper, view) => {
			view.dispose();
			wrapper.remove();
		});
		this.toolViews.clear();
		this.decorations.forEach(made => made.forEach(({ view }) => view.dispose()));
		this.decorations.clear();
		this.toolbarRoot = null;
		this.toolbars.clear();
		this.utilities = [];
		this.canvasOverlays = [];
		this.container = null;
		this.canvas = null;
	}

	// ─── Button Registry ─────────────────────────────────────────────────────────

	/**
	 * Register a toolbar button.
	 * Buttons appear in the left toolbar and trigger events when clicked.
	 *
	 * @example
	 * ```typescript
	 * ui.registerButton({
	 *   id: "text",
	 *   icon: `<svg>...</svg>`,
	 *   tooltip: "Add Text"
	 * });
	 *
	 * ui.on("button:text", ({ position }) => {
	 *   edit.addTrack(0, { clips: [{ ... }] });
	 * });
	 * ```
	 *
	 * @param config - Button configuration
	 * @returns this (for chaining)
	 */
	registerButton(config: ToolbarButtonConfig): this {
		const existing = this.buttonRegistry.findIndex(b => b.id === config.id);
		if (existing >= 0) {
			this.buttonRegistry[existing] = config;
		} else {
			this.buttonRegistry.push(config);
		}
		this.buttonEvents.emit("buttons:changed");
		return this;
	}

	/**
	 * Unregister a toolbar button.
	 *
	 * @param id - Button ID to remove
	 * @returns this (for chaining)
	 */
	unregisterButton(id: string): this {
		const index = this.buttonRegistry.findIndex(b => b.id === id);
		if (index >= 0) {
			this.buttonRegistry.splice(index, 1);
			this.buttonEvents.emit("buttons:changed");
		}
		return this;
	}

	/**
	 * Get all registered toolbar buttons.
	 * @internal
	 */
	getButtons(): ToolbarButtonConfig[] {
		const plugins = this.edit.areas.items<AreaButton & Pick<ToolbarButtonConfig, "dividerBefore">>(
			"canvas.assets",
			[],
			this.edit.editorState.get().tier
		);
		return [...this.buttonRegistry, ...plugins.map(({ id, icon, label, dividerBefore }) => ({ id, icon, tooltip: label, dividerBefore }))];
	}

	/**
	 * Subscribe to a button click event.
	 *
	 * @example
	 * ```typescript
	 * ui.on("button:text", ({ position, selectedClip }) => {
	 *   console.log("Text button clicked at position:", position);
	 * });
	 * ```
	 *
	 * @param event - Event name in format `button:${buttonId}`
	 * @param handler - Callback function
	 * @returns Unsubscribe function
	 */
	on<K extends `button:${string}`>(event: K, handler: (payload: ButtonClickPayload) => void): () => void {
		return this.buttonEvents.on(event as keyof UIButtonEventMap, handler);
	}

	/**
	 * Unsubscribe from a button click event.
	 * @internal
	 */
	off<K extends `button:${string}`>(event: K, handler: (payload: ButtonClickPayload) => void): void {
		this.buttonEvents.off(event as keyof UIButtonEventMap, handler);
	}

	/**
	 * Subscribe to button registry changes.
	 * Called when buttons are added or removed.
	 *
	 * @internal Used by AssetToolbar
	 */
	onButtonsChanged(handler: () => void): () => void {
		return this.buttonEvents.on("buttons:changed", handler);
	}

	/**
	 * Emit a button click event.
	 * @internal Called by AssetToolbar when a button is clicked.
	 */
	emitButtonClick(buttonId: string): void {
		const payload = clickPayload(this.edit.playbackTime, this.edit.getSelectedClipInfo());
		this.edit.areas
			.items<AreaButton>("canvas.assets", [])
			.find(({ id }) => id === buttonId)
			?.onClick(payload);
		this.buttonEvents.emit(`button:${buttonId}`, payload);
	}

	/**
	 * Get the current playback time in seconds.
	 * @internal Used by AssetToolbar
	 */
	getPlaybackTime(): number {
		return this.edit.playbackTime; // playbackTime is in seconds
	}

	/**
	 * Get the currently selected clip info.
	 * @internal Used by AssetToolbar
	 */
	getSelectedClip(): { trackIndex: number; clipIndex: number } | null {
		return this.edit.getSelectedClipInfo();
	}

	// ─── Mode Toggle ────────────────────────────────────────────────────────────

	/**
	 * Set the toolbar mode and update visibility accordingly.
	 * @param mode - "asset" shows asset-specific toolbar, "clip" shows ClipToolbar
	 */
	private setToolbarMode(mode: string): void {
		this.toolbarMode = mode;
		this.syncModes();
		this.updateToolbarVisibility();
	}

	/**
	 * Hide all registered toolbars.
	 */
	private hideAllToolbars(): void {
		const hidden = new Set<UIRegistration>();
		for (const toolbar of this.toolbars.values()) {
			if (!hidden.has(toolbar)) {
				toolbar.hide?.();
				hidden.add(toolbar);
			}
		}
		this.clipToolbar?.hide?.();
		this.generateToolbar?.hide?.();
		this.modeToolbar?.hide();
		this.pluginViews.forEach((_, view) => view.hide?.());
		this.showToolViews(new Map());
	}

	/**
	 * Update toolbar visibility based on current mode and selection.
	 */
	private updateToolbarVisibility(): void {
		this.hideAllToolbars();
		this.syncLauncher();

		// No selection = nothing to show
		if (this.currentTrackIndex < 0 || this.currentClipIndex < 0) {
			this.fieldRoots = [];
			this.decorateFields([]);
			this.applyTool();
			return;
		}

		// The panel holds all of the clip's bars, and its tool picks the sections that show
		const hosting = this.isHosting();
		const modes = this.modes();
		const mode = this.effectiveMode(modes);
		const roots: HTMLElement[] = [];
		const show = (toolbar: UIRegistration | null | undefined): void => {
			toolbar?.show?.(this.currentTrackIndex, this.currentClipIndex);
			const root = toolbar instanceof BaseToolbar && toolbar.getContainer();
			if (root) roots.push(root);
		};
		if (hosting ? this.isGenerateModeAvailable() : mode === "generate") show(this.generateToolbar);
		if (hosting || mode === "clip") this.toolbarViews("clip").forEach(view => show(this.mountedView(view, "clip")));
		const type = this.currentAssetType;
		const bars = type ? this.toolbarViews(type) : [];
		if ((hosting || mode === "asset") && type) bars.forEach(view => show(this.mountedView(view, type)));
		// The panel lists sections as tools
		const sections = hosting || mode !== "asset" ? [] : this.sections();
		const views = new Map<ViewItem["view"], HTMLElement>();
		bars.forEach(bar => {
			if (!(bar instanceof BaseToolbar)) return;
			const menus = bar.setSections(sections);
			sections.forEach((section, at) => views.set(section.view, menus[at]!));
		});
		const picked = modes.find(({ id }) => id === mode);
		const modeView = !hosting && picked && "view" in picked ? picked.view : null;
		if (modeView && this.modeToolbar?.view) {
			show(this.modeToolbar);
			views.set(modeView, this.modeToolbar.view);
		} else if (!hosting && this.toolbarRoot) {
			// Without the panel our tools are our toolbar's sections, so only the tools plugins add show beside it
			for (const tool of this.tools()) if ("view" in tool && !(tool.id in TOOL_HOOKS)) views.set(tool.view, this.toolbarRoot);
		}
		if (!hosting) this.showToolViews(views);
		this.fieldRoots = roots;
		this.decorateFields(roots);
		this.lockFields();
		this.applyTool();
	}

	private readonly onEditChanged = (): void => this.lockFields();

	/** A field is a `[data-path]` label and the control after it, which stays locked while `clip.set` refuses its path */
	private lockFields(): void {
		const clipId = this.edit.getClipId(this.currentTrackIndex, this.currentClipIndex);
		this.fieldRoots.forEach(root =>
			root.querySelectorAll<HTMLElement>("[data-path]").forEach(field => {
				const reason = clipId ? lockReason(this.edit, clipId, field.dataset["path"] ?? "") : null;
				if (reason !== null) field.setAttribute("title", reason);
				else if (field.hasAttribute("data-ss-locked")) field.removeAttribute("title");
				field.toggleAttribute("data-ss-locked", reason !== null);
				field.nextElementSibling?.toggleAttribute("inert", reason !== null);
			})
		);
	}

	/** Decorates the fields under `roots` for the selected clip, hides the rest, and takes off decorations that left */
	private decorateFields(roots: readonly HTMLElement[]): void {
		const items = this.edit.areas.items<DecorationItem>("fields", [], this.layoutTier);
		const fields = roots.flatMap(root => [...root.querySelectorAll<HTMLElement>("[data-path]")]);
		new Set([...this.decorations.keys(), ...fields]).forEach(field => {
			const path = field.dataset["path"] ?? "";
			const wanted = field.isConnected ? items.filter(item => !item.paths || item.paths.includes(path)) : [];
			const made = this.decorations.get(field) ?? new Map<DecorationItem, { view: ViewItem["view"]; slot: HTMLElement }>();
			made.forEach(({ view, slot }, item) => {
				if (wanted.includes(item)) return;
				view.dispose();
				slot.remove();
				made.delete(item);
			});
			const shown = fields.includes(field);
			if (shown)
				wanted
					.filter(item => !made.has(item))
					.forEach(item => {
						const view = item.decorate(path);
						if (!view) return;
						const slot = document.createElement("span");
						slot.className = "ss-field-decoration";
						field.append(slot);
						view.mount(slot);
						made.set(item, { view, slot });
					});
			const slots = wanted.flatMap(item => made.get(item)?.slot ?? []);
			const tail = [...field.children].slice(-slots.length);
			if (slots.some((slot, at) => tail[at] !== slot)) field.append(...slots);
			made.forEach(({ view }) => (shown ? view.show?.(this.currentTrackIndex, this.currentClipIndex) : view.hide?.()));
			if (made.size) this.decorations.set(field, made);
			else this.decorations.delete(field);
		});
	}

	private isGenerateModeAvailable(): boolean {
		if (!this.edit.plugins.has("generation")) return false;
		const clip = this.edit.getResolvedClip(this.currentTrackIndex, this.currentClipIndex);
		return isAiAsset(clip?.asset) || (this.edit.hasAssetGenerator() && canCarryPrompt(clip?.asset));
	}

	/** The selected clip's modes: ours, as the plugins leave them, with the plugins' modes for its type */
	private modes(): Array<AreaItem | ToolItem> {
		const own = ["asset", "clip", ...(this.isGenerateModeAvailable() ? ["generate"] : [])].map(id => ({ id }));
		return this.edit.areas.items<AreaItem | ToolItem>("modes", own, this.layoutTier, this.currentAssetType ?? "");
	}

	/**
	 * The mode actually shown. A picked mode is intent rather than state: selecting a clip
	 * without it falls back to the first mode without discarding the choice, so returning
	 * to a clip that has it lands back on it.
	 */
	private effectiveMode(modes = this.modes()): string {
		const ids = modes.map(({ id }) => id);
		return ids.includes(this.toolbarMode) ? this.toolbarMode : (ids[0] ?? "asset");
	}

	/** Queries the document because toolbar mode toggles mount outside this.container. Buttons follow the modes' order, so the indicator slides by index. */
	private syncModes(): void {
		const modes = this.modes();
		const generative = this.isGenerateModeAvailable();
		const mode = this.effectiveMode(modes);
		const clipId = this.edit.getClipId(this.currentTrackIndex, this.currentClipIndex);
		const generating = clipId ? this.edit.getClipGenerationState(clipId)?.status === "generating" : false;
		document.querySelectorAll<HTMLElement>(".ss-toolbar-mode-toggle").forEach(toggle => {
			toggle.setAttribute("data-mode", mode);
			toggle.toggleAttribute("data-generative", generative);
			const indicator = toggle.querySelector(".ss-toolbar-mode-indicator");
			const buttons = [...toggle.querySelectorAll<HTMLElement>(".ss-toolbar-mode-btn")];
			for (const item of modes) {
				const button = buttons.find(btn => btn.dataset["mode"] === item.id) ?? ("view" in item ? modeButton(item) : null);
				if (button) toggle.insertBefore(button, indicator);
			}
			toggle.querySelectorAll<HTMLElement>(".ss-toolbar-mode-btn").forEach(btn => {
				const offered = modes.some(({ id }) => id === btn.dataset["mode"]);
				if (!offered && btn.hasAttribute("data-plugin-mode")) {
					btn.remove();
					return;
				}
				btn.toggleAttribute("hidden", !offered);
				btn.classList.toggle("active", btn.dataset["mode"] === mode);
				if (btn.dataset["mode"] === "generate") btn.classList.toggle("is-generating", generating);
			});
			toggle.style.setProperty("--ss-mode-index", String(modes.findIndex(({ id }) => id === mode)));
		});
		this.panel?.tools.toggleAttribute("data-generating", generating);
	}

	/**
	 * Check if any toolbar is currently visible (clip is selected).
	 */
	private hasVisibleToolbar(): boolean {
		return this.currentTrackIndex >= 0 && this.currentClipIndex >= 0;
	}

	/**
	 * Check if an input element is focused (to avoid intercepting typing).
	 */
	private isInputFocused(): boolean {
		const el = document.activeElement;
		return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement)?.isContentEditable;
	}

	/**
	 * Handle backtick (`) key to toggle between asset and clip mode.
	 * Backtick is the video editor convention for mode/view toggling (Premiere, After Effects).
	 */
	private onKeyDown(e: KeyboardEvent): void {
		const isBacktick = e.key === "`" || e.code === "Backquote";
		if (isBacktick && this.hasVisibleToolbar() && !this.isInputFocused()) {
			e.preventDefault();
			const modes = this.modes().map(({ id }) => id);
			const next = modes[(modes.indexOf(this.effectiveMode()) + 1) % modes.length];
			this.setToolbarMode(next ?? "asset");
		}
	}

	// ─── Event Handlers ─────────────────────────────────────────────────────────

	private onModeClick = (event: MouseEvent): void => {
		const btn = (event.target as Element).closest<HTMLElement>(".ss-toolbar-mode-btn");
		const mode = btn?.dataset["mode"];
		if (mode) {
			this.setToolbarMode(mode);
		}
	};

	private onClipSelected = ({ trackIndex, clipIndex }: { trackIndex: number; clipIndex: number }): void => {
		const clip = this.edit.getResolvedClip(trackIndex, clipIndex);
		const assetType = clip?.asset?.type;

		// Track current selection for mode toggle
		this.currentAssetType = assetType ?? null;
		this.currentTrackIndex = trackIndex;
		this.currentClipIndex = clipIndex;

		// A prompt-bearing clip with no output yet opens on generate: until it has been
		// generated there is nothing for the other modes to act on.
		const pending = isPendingAiAsset(clip?.asset);
		this.selectionTool = pending ? "prompt" : null;
		if (pending) {
			this.setToolbarMode("generate");
			return;
		}

		// Update visibility based on mode
		this.syncModes();
		this.updateToolbarVisibility();
	};

	private onSelectionCleared = (): void => {
		// Reset selection state
		this.currentAssetType = null;
		this.currentTrackIndex = -1;
		this.currentClipIndex = -1;

		// Hide all toolbars
		this.hideAllToolbars();
		this.syncLauncher();
	};

	/** Picks the tool before the bars hear the double tap, so a text bar finds its field showing and focuses it. */
	private onClipDoubleClicked = (): void => {
		const { panel } = this;
		// Desktop never attaches the panel and keeps its double click
		if (!panel?.element.isConnected) return;
		this.showTool(this.defaultTool(this.toolRow().map(({ id }) => id)));
		panel.open();
		this.swallowTapEcho();
	};

	/** The tap's compatibility mousedown, click and dblclick follow the double tap, and would blur what it focused or press or edit what the sheet now covers. */
	private swallowTapEcho(): void {
		this.tapEcho?.abort();
		const echo = new AbortController();
		this.tapEcho = echo;
		const options = { capture: true, signal: echo.signal };
		const swallow = (e: Event): void => {
			e.preventDefault();
			e.stopPropagation();
		};
		document.addEventListener("mousedown", e => e.preventDefault(), options);
		document.addEventListener("click", swallow, options);
		document.addEventListener(
			"dblclick",
			e => {
				swallow(e);
				echo.abort();
			},
			options
		);
		// The next gesture or keystroke is the user's own
		for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => echo.abort(), options);
	}
}
