import { Canvas } from "@canvas/shotstack-canvas";
import type { AreaItem, DecorationItem, ToolItem, ViewItem } from "@core/areas";
import { lockReason } from "@core/edit-actions";
import type { Edit } from "@core/edit-session";
import type { EditorState } from "@core/editor-state";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { generation } from "@core/generation/generation-plugin";
import { mergeFields } from "@core/merge/merge-fields-plugin";
import { isPendingAiAsset } from "@core/shared/ai-asset-utils";
import { same } from "@core/transactions";

import { assetButtons } from "./asset-buttons-plugin";
import { BaseToolbar, iconButton } from "./base-toolbar";
import { followLayout } from "./canvas-chrome";
import { canvasSettings } from "./canvas-settings-plugin";
import { canvasZoom } from "./canvas-zoom-plugin";
import { ClipToolbar } from "./clip-toolbar";
import { GenerateToolbar } from "./generate-toolbar";
import { keyframeMarkers } from "./keyframe-markers-plugin";
import { blurWithin, isEditable, type LayoutTier } from "./layout-tier";
import { MediaToolbar } from "./media-toolbar";
import { ModeToolbar } from "./mode-toolbar";
import { panelDock } from "./panel-dock-plugin";
import { propertiesPanel } from "./properties-panel-plugin";
import { RichCaptionToolbar } from "./rich-caption-toolbar";
import { RichTextToolbar } from "./rich-text-toolbar";
import { selectionHandles } from "./selection-handles-plugin";
import { SvgToolbar } from "./svg-toolbar";
import { TextToImageToolbar } from "./text-to-image-toolbar";
import { TextToSpeechToolbar } from "./text-to-speech-toolbar";
import { TextToolbar } from "./text-toolbar";
import { canGenerate, TOOL_ROWS, TOOLS, toolItems, ToolViews } from "./tool-views";

function modeButton({ id, label, icon }: ToolItem): HTMLElement {
	const button = iconButton("ss-toolbar-mode-btn", label, icon);
	button.dataset["mode"] = id;
	button.toggleAttribute("data-plugin-mode", true);
	button.title = label;
	return button;
}

/** The edit can refuse typed text by throwing, which stops nothing that follows */
function attempt(act: () => void): void {
	try {
		act();
	} catch (error) {
		console.error("[ui-controller]", error);
	}
}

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
	/** Ours in `canvas` */
	private utilities: ViewItem[] = [];
	private container: HTMLElement | null = null;
	private canvas: Canvas | null = null;
	private isDisposed = false;

	/** Whether merge fields UI is enabled (the merge-fields plugin, autocomplete) */
	readonly mergeFieldsEnabled: boolean;
	/** Our plugins that this controller added, which leave with it */
	private readonly installed: string[] = [];
	/** Whether selection handles are enabled for drag/resize/rotate */
	private readonly selectionHandlesEnabled: boolean;

	// Toolbar mode switching
	private clipToolbar: ClipToolbar | null = null;
	private generateToolbar: GenerateToolbar | null = null;
	private modeToolbar: ModeToolbar | null = null;
	private generationListeners: Array<() => void> = [];
	/** Plugins' tools', modes' and sections' views on the canvas */
	private readonly views: ToolViews;
	/** Ours, built once so each tool keeps its view from clip to clip */
	private readonly ownTools: ToolItem[];
	/** Where the panel mounted each of ours */
	private readonly ownContainers = new Map<ToolItem["view"], HTMLElement>();
	/** What takes ours out of `properties.tools`, and stops following the selection for them */
	private stopTools: Array<() => void> = [];
	/** Takes Prompt out of ours while the selected clip can't be generated */
	private hidePrompt: (() => void) | null = null;
	/** Whether the layout the bars follow docks a properties panel, which holds the selected clip's tools in their place */
	private hosted = false;
	/** Whether a redraw was held, so the bars are behind what the areas hold */
	private behind = false;
	/** The bars showing on the canvas */
	private shownBars: UIRegistration[] = [];
	/** The shown toolbars, whose fields' locks follow the edit */
	private fieldRoots: readonly HTMLElement[] = [];
	/** Plugins' decorations on each of our fields, by the item that made them */
	private readonly decorations = new Map<HTMLElement, Map<DecorationItem, { view: ViewItem["view"]; slot: HTMLElement }>>();
	private currentAssetType: string | null = null;
	private currentTrackIndex = -1;
	private currentClipIndex = -1;
	/** The selection those are of */
	private shownFor: readonly string[] = [];
	private onKeyDownBound: (e: KeyboardEvent) => void;

	private stopListening: Array<() => void> = [];
	/** Views that mounted when first shown, each with the area that brought it and the nodes it put in the container */
	private readonly pluginViews = new Map<UIRegistration, { area: string; nodes: Element[] }>();
	/** Views mounted in `canvas`, with the nodes each put in the container */
	private readonly canvasViews = new Map<UIRegistration, Element[]>();
	/** Nodes out of the container while their view is off the tier or removed from ours, each with the comment keeping its place */
	private readonly parked = new Map<Element, Comment>();
	/** `canvas` views told they are hidden, which hear `show` when they come back */
	private readonly hiddenViews = new Set<UIRegistration>();
	private toolbarRoot: HTMLElement | null = null;
	private tier: LayoutTier | null = null;
	private syncingCanvas = false;
	private canvasStale = false;

	/** The host's buttons, each with what undoes its changes to `canvas.buttons` */
	private readonly hostButtons = new Map<string, Array<() => void>>();
	private buttonEvents = new EventEmitter<UIButtonEventMap>();
	private stopWatchingLayout: Array<() => void> = [];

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
		ui.offerTools();
		// A host that installs one of ours itself keeps it
		const ours = [
			ui.mergeFieldsEnabled && mergeFields(),
			keyframeMarkers(),
			generation(),
			ui.selectionHandlesEnabled && selectionHandles(edit),
			assetButtons(edit),
			canvasSettings(edit, { maxPixels: options.maxPixels }),
			canvasZoom(edit, canvas),
			propertiesPanel(edit),
			panelDock(edit)
		];
		ours.forEach(plugin => {
			if (!plugin || edit.plugins.has(plugin.name)) return;
			edit.use(plugin);
			ui.installed.push(plugin.name);
		});
		ui.subscribeToEvents();
		canvas.setUIController(ui);
		ui.registerStandardToolbars();

		// Auto-mount if canvas is already loaded (element exists in DOM)
		// This handles the case where UIController is created after canvas.load()
		const root = document.querySelector<HTMLElement>(Canvas.CanvasSelector);
		if (root && root.querySelector("canvas")) {
			ui.mount(root);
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
		this.views = new ToolViews(edit.areas);
		this.ownTools = toolItems(edit).map(item => ({ ...item, view: this.decorated(item.view) }));
		this.mergeFieldsEnabled = options.mergeFields ?? false;
		this.selectionHandlesEnabled = options.selectionHandles ?? true;
		this.onKeyDownBound = this.onKeyDown.bind(this);
	}

	private readonly edit: Edit;

	/**
	 * Subscribe to edit events. Called by factory methods.
	 */
	private subscribeToEvents(): void {
		this.edit.events.on(EditEvent.ClipSelected, this.onClipSelected);
		this.edit.events.on(EditEvent.SelectionCleared, this.onSelectionCleared);
		this.edit.getInternalEvents().on(EditEvent.EditChanged, this.onEditChanged);
		this.stopListening = [this.edit.areas.on(this.onAreaChanged), this.edit.editorState.on(this.onEditorState), this.followPicks()];
	}

	/**
	 * Shows each mode picked, ours or a plugin's. A pick that comes with a new selection waits for that selection's event, which has its place.
	 * The same clip selected again gives no sign here that it moved, so a pick made then draws at its old place until the event.
	 */
	private followPicks(): () => void {
		let { mode } = this.edit.editorState.get().picked;
		return this.edit.editorState.on(({ picked, selection }) => {
			if (picked.mode === mode) return;
			({ mode } = picked);
			if (same(selection, this.shownFor)) this.redraw();
		});
	}

	/** Ours, first in `properties.tools`, with Prompt while the selected clip can be generated */
	private offerTools(): void {
		const { areas, events } = this.edit;
		// Ahead of our pieces' listeners, so the panel finds Prompt as the new clip has it
		const onSelected = ({ trackIndex, clipIndex }: { trackIndex: number; clipIndex: number }): void => this.syncPrompt(trackIndex, clipIndex);
		const onCleared = (): void => this.syncPrompt(-1, -1);
		events.on(EditEvent.ClipSelected, onSelected);
		events.on(EditEvent.SelectionCleared, onCleared);
		this.stopTools = [
			...this.ownTools.map(item => areas.change("ui", "properties.tools", { kind: "add", item }, true)),
			() => events.off(EditEvent.ClipSelected, onSelected),
			() => events.off(EditEvent.SelectionCleared, onCleared),
			() => this.hidePrompt?.()
		];
		this.syncPrompt();
	}

	private syncPrompt(trackIndex = this.currentTrackIndex, clipIndex = this.currentClipIndex): void {
		if (!this.stopTools.length) return;
		const offered = canGenerate(this.edit, this.edit.getResolvedClip(trackIndex, clipIndex)?.asset);
		if (offered === !this.hidePrompt) return;
		this.hidePrompt?.();
		this.hidePrompt = offered ? null : this.edit.areas.change("ui", "properties.tools", { kind: "remove", id: "prompt" }, true);
	}

	/** Ours show in the panel, whose fields are decorated and locked as each shows */
	private decorated(view: ToolItem["view"]): ToolItem["view"] {
		return {
			mount: container => {
				this.ownContainers.set(view, container);
				view.mount(container);
			},
			show: (trackIndex, clipIndex) => {
				view.show?.(trackIndex, clipIndex);
				this.fieldRoots = [...this.ownContainers.values()];
				this.decorateFields(this.fieldRoots);
				this.lockFields();
			},
			hide: () => view.hide?.(),
			dispose: () => {
				this.ownContainers.delete(view);
				view.dispose();
			}
		};
	}

	/**
	 * Register all standard toolbars. Called by create() factory.
	 */
	private registerStandardToolbars(): void {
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

		this.clipToolbar = new ClipToolbar(this.edit);
		this.generateToolbar = new GenerateToolbar(this.edit);
		this.modeToolbar = new ModeToolbar(this.edit);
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
	 * Utilities are ours in the `canvas` area, mounted but not tied to clip selection.
	 *
	 * @param component - The utility component implementing UIRegistration
	 * @param id - Its id in `canvas`
	 * @returns this (for chaining)
	 * @internal
	 */
	registerUtility(component: UIRegistration, id = `utility-${this.utilities.length}`): this {
		this.utilities.push({ id, view: component });
		this.syncCanvasViews();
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

		this.syncCanvasViews();
		this.followLayout(canvasContainer);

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
			this.syncPrompt();
			this.redraw();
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
	}

	/** The toolbars follow the tier, the orientation and the plugins' layouts. A field in focus holds them until focusout, so nothing comes or goes from under it. */
	private followLayout(root: HTMLElement): void {
		this.stopWatchingLayout.forEach(stop => stop());
		const sync = (): void => {
			if (this.turned || this.behind) {
				this.applyTyped();
				// A plugin that refuses the text can put the focus back in its field
				this.blurBars();
			}
			if (this.takeLayout() || this.behind) this.redraw();
		};
		this.stopWatchingLayout = [
			followLayout(this.edit, sync),
			this.edit.areas.on(area => area === "layout" && !isEditable(document.activeElement) && sync()),
			() => root.removeAttribute("data-ss-toolbars")
		];
	}

	/** Whether the layout docks the panel where the bars show, or the reverse */
	private get turned(): boolean {
		return !!this.edit.areas.layout(this.layoutTier).properties !== this.hosted;
	}

	/** Takes up the layout as it stands. Returns whether the bars and the panel trade places. */
	private takeLayout(): boolean {
		const { turned } = this;
		const { toolbars, properties } = this.edit.areas.layout(this.layoutTier);
		if (toolbars === "bottom") this.toolbarRoot?.setAttribute("data-ss-toolbars", toolbars);
		else this.toolbarRoot?.removeAttribute("data-ss-toolbars");
		this.hosted = !!properties;
		return turned;
	}

	/** While a field has the focus, the bars and the panel don't trade places, so a redraw changes neither */
	private get held(): boolean {
		return !!this.toolbarRoot && this.turned && isEditable(document.activeElement);
	}

	/** Another selection ends the hold. The bars drop their clip before the field blurs, so what it commits can't land on the clip that takes its place. */
	private endHold(): void {
		if (!this.held || same(this.edit.editorState.get().selection, this.shownFor)) return;
		this.hideAllToolbars();
		this.blurBars();
		this.takeLayout();
	}

	/** Ours and plugins', whose typed text waits for a pause */
	private typedBars(): BaseToolbar[] {
		return [...this.toolbars.values(), this.generateToolbar, ...this.pluginViews.keys()].filter(view => view instanceof BaseToolbar);
	}

	/** Applies typed text still waiting, ahead of a redraw or a hide, which drop it */
	private applyTyped(): void {
		this.typedBars().forEach(bar => attempt(() => bar.flushTextEdit()));
	}

	private blurBars(): void {
		blurWithin(
			...[...this.toolbars.values(), this.clipToolbar, this.generateToolbar, this.modeToolbar].map(bar =>
				bar instanceof BaseToolbar ? bar.getContainer() : null
			),
			...[...this.pluginViews.values()].flatMap(view => view.nodes),
			...(this.toolbarRoot?.querySelectorAll(":scope > .ss-plugin-tool") ?? [])
		);
	}

	private redraw(): void {
		this.syncModes();
		this.updateToolbarVisibility();
	}

	private sections(): ToolItem[] {
		return this.edit.areas.items<ToolItem>("sections", [], this.layoutTier, this.currentAssetType ?? "");
	}

	/** Ours for this clip's type, as the plugins leave them, with the plugins' tools for it */
	private tools(): ToolItem[] {
		const type = this.currentAssetType ?? "";
		const own = TOOL_ROWS[type] ?? ["position", "timing"];
		const row = this.isGenerateModeAvailable() ? ["prompt", ...own] : own;
		const items = row.flatMap(id => this.ownTools.filter(tool => tool.id === id));
		return this.edit.areas.items<ToolItem>("properties.tools", items, this.layoutTier, type);
	}

	/** The tier the layout follows */
	private get layoutTier(): LayoutTier {
		return this.canvas?.getLayoutTier()?.tier ?? "desktop";
	}

	private readonly onAreaChanged = (area: string): void => {
		if (area === "canvas") this.syncCanvasViews();
		const holdsTools = area === "properties.tools" || area === "modes" || area === "sections";
		if (area === "modes") this.syncModes();
		if (holdsTools) this.views.keep();
		this.pluginViews.forEach(({ area: from, nodes }, view) => {
			if (from !== area || this.edit.areas.brought<ViewItem>(area).some(item => item.view === view)) return;
			blurWithin(...nodes);
			view.dispose();
			this.pluginViews.delete(view);
			this.shownBars = this.shownBars.filter(bar => bar !== view);
		});
		if (this.toolbarRoot && (holdsTools || area === "fields" || area === "toolbar.clip" || area === `toolbar.${this.currentAssetType}`))
			this.updateToolbarVisibility();
	};

	/** The asset type's toolbars: ours, as the plugins leave it on the tier the panel placement follows */
	private toolbarViews(type: string): UIRegistration[] {
		const ours = type === "clip" ? this.clipToolbar : this.toolbars.get(type);
		const own: ViewItem[] = ours ? [{ id: type, view: ours }] : [];
		return this.edit.areas.items<ViewItem>(`toolbar.${type}`, own, this.layoutTier).map(({ view }) => view);
	}

	/** `canvas` as the plugins leave ours. A view mounts when it first shows and a plugin's is disposed when it leaves; until then, one not shown waits outside the container, told it is hidden. */
	private syncCanvasViews(): void {
		// A view can change what shows while it mounts, shows or hides, as a claim refitting the stage does. Such a change waits for the pass to end, so the nodes a mount adds are its own view's.
		if (this.syncingCanvas) {
			this.canvasStale = true;
			return;
		}
		this.syncingCanvas = true;
		try {
			do {
				this.canvasStale = false;
				this.placeCanvasViews();
			} while (this.canvasStale);
		} finally {
			this.syncingCanvas = false;
		}
	}

	private placeCanvasViews(): void {
		const root = this.toolbarRoot;
		if (!root) return;
		const shown = this.edit.areas.items<ViewItem>("canvas", this.utilities, this.layoutTier).map(({ view }) => view);
		const kept = [...this.utilities, ...this.edit.areas.brought<ViewItem>("canvas")].map(({ view }) => view);
		this.canvasViews.forEach((nodes, view) => {
			if (shown.includes(view)) return;
			blurWithin(...nodes);
			if (!kept.includes(view)) {
				nodes.forEach(node => this.unpark(node));
				view.dispose();
				this.canvasViews.delete(view);
				this.hiddenViews.delete(view);
				return;
			}
			nodes.forEach(node => {
				if (this.parked.has(node) || !node.parentNode) return;
				const mark = document.createComment("");
				node.replaceWith(mark);
				this.parked.set(node, mark);
			});
			if (this.hiddenViews.has(view)) return;
			this.hiddenViews.add(view);
			view.hide?.();
		});
		shown.forEach(view => {
			const nodes = this.canvasViews.get(view);
			if (!nodes) this.canvasViews.set(view, this.mountCanvasView(view, root));
			else nodes.forEach(node => this.unpark(node));
			if (this.hiddenViews.delete(view)) view.show?.(-1, -1);
		});
	}

	// Back in place, so its view finds it there and a disposing one removes it
	private unpark(node: Element): void {
		this.parked.get(node)?.replaceWith(node);
		this.parked.delete(node);
	}

	/** Mounts the view and returns the nodes it put in the container */
	private mountCanvasView(view: UIRegistration, root: HTMLElement): Element[] {
		const before = new Set(root.children);
		view.mount(root);
		return [...root.children].filter(node => !before.has(node));
	}

	/** A view other than ours mounts when first shown */
	private mountedView(view: UIRegistration, area: string): UIRegistration | null {
		if (this.pluginViews.has(view) || view === this.clipToolbar || [...this.toolbars.values()].includes(view)) return view;
		const root = this.toolbarRoot;
		if (!root) return null;
		this.pluginViews.set(view, { area, nodes: this.mountCanvasView(view, root) });
		return view;
	}

	/** Canvas views can keep to some tiers. */
	private readonly onEditorState = ({ tier }: EditorState): void => {
		if (tier === this.tier) return;
		this.tier = tier;
		this.syncCanvasViews();
	};

	/**
	 * Dispose all registered UI components and clean up event listeners.
	 */
	dispose(): void {
		if (this.isDisposed) return;
		this.isDisposed = true;

		this.edit.events.off(EditEvent.ClipSelected, this.onClipSelected);
		this.edit.events.off(EditEvent.SelectionCleared, this.onSelectionCleared);
		this.edit.getInternalEvents().off(EditEvent.EditChanged, this.onEditChanged);
		this.stopListening.forEach(stop => stop());
		this.stopListening = [];
		this.edit.editorState.set({ mode: null });
		this.installed.forEach(name => this.edit.removePlugin(name));

		// Remove keyboard listener
		document.removeEventListener("keydown", this.onKeyDownBound);

		this.toolbarRoot?.removeEventListener("click", this.onModeClick);
		this.stopWatchingLayout.forEach(stop => stop());
		this.stopWatchingLayout = [];

		// Nothing hides first, as a hidden bar drops the text its dispose would apply. The edit can refuse that text by throwing, which keeps none of the others.
		const drop = (view: UIRegistration | null): void => attempt(() => view?.dispose());
		new Set([...this.toolbars.values(), this.clipToolbar, this.generateToolbar, this.modeToolbar]).forEach(drop);
		this.hostButtons.forEach(undo => undo.forEach(change => change()));
		this.hostButtons.clear();

		for (const off of this.generationListeners) off();
		this.generationListeners = [];

		// Parked nodes go back first, so each view's dispose removes its own. Ours go whether shown or not, then plugins' still mounted.
		this.canvasViews.forEach(nodes => nodes.forEach(node => this.unpark(node)));
		const ours = this.utilities.map(({ view }) => view);
		ours.forEach(view => view.dispose());
		this.canvasViews.forEach((_, view) => {
			if (!ours.includes(view)) view.dispose();
		});
		this.canvasViews.clear();
		this.hiddenViews.clear();

		[...this.pluginViews.keys()].forEach(drop);
		this.pluginViews.clear();
		this.views.dispose();
		this.stopTools.forEach(stop => stop());
		this.stopTools = [];
		this.decorations.forEach(made => made.forEach(({ view }) => view.dispose()));
		this.decorations.clear();
		this.toolbarRoot = null;
		this.toolbars.clear();
		this.utilities = [];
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
		if (this.isDisposed) return this;
		const { id, icon, tooltip, dividerBefore } = config;
		const item = {
			id,
			icon,
			label: tooltip,
			dividerBefore,
			onClick: (payload: ButtonClickPayload) => this.buttonEvents.emit(`button:${id}`, payload)
		};
		// Its add, and the replacement showing its latest config, which keeps its place
		const changes = this.hostButtons.get(id);
		const change = this.edit.areas.change("ui", "canvas.buttons", changes ? { kind: "replace", item } : { kind: "add", item });
		changes?.[1]?.();
		this.hostButtons.set(id, changes ? [changes[0], change] : [change]);
		return this;
	}

	/**
	 * Unregister a toolbar button.
	 *
	 * @param id - Button ID to remove
	 * @returns this (for chaining)
	 */
	unregisterButton(id: string): this {
		this.hostButtons.get(id)?.forEach(change => change());
		this.hostButtons.delete(id);
		return this;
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
	 * Get the current playback time in seconds.
	 * @internal
	 */
	getPlaybackTime(): number {
		return this.edit.playbackTime; // playbackTime is in seconds
	}

	/**
	 * Get the currently selected clip info.
	 * @internal
	 */
	getSelectedClip(): { trackIndex: number; clipIndex: number } | null {
		return this.edit.getSelectedClipInfo();
	}

	// ─── Mode Toggle ────────────────────────────────────────────────────────────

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
		this.shownBars = [];
		this.views.show(new Map(), this.currentTrackIndex, this.currentClipIndex);
	}

	/**
	 * Update toolbar visibility based on current mode and selection.
	 */
	private updateToolbarVisibility(): void {
		this.behind = this.held;
		if (this.behind) {
			this.decorateFields(this.fieldRoots);
			this.lockFields();
			// A decoration that left can have taken the field in focus with it
			this.behind = this.held;
			if (this.behind) return;
		}
		if (this.toolbarRoot && this.turned) this.takeLayout();
		this.hideAllToolbars();

		// The panel shows the current tool's view in place of the toolbars, and its fields are ours to decorate and lock
		if (this.hosted) {
			this.fieldRoots = this.hasVisibleToolbar() ? [...this.ownContainers.values()] : [];
			this.decorateFields(this.fieldRoots);
			this.lockFields();
			return;
		}

		// No selection = nothing to show
		if (this.currentTrackIndex < 0 || this.currentClipIndex < 0) {
			this.fieldRoots = [];
			this.decorateFields([]);
			return;
		}

		const modes = this.modes();
		const mode = this.effectiveMode(modes);
		const roots: HTMLElement[] = [];
		const show = (toolbar: UIRegistration | null | undefined): void => {
			toolbar?.show?.(this.currentTrackIndex, this.currentClipIndex);
			if (toolbar) this.shownBars.push(toolbar);
			const root = toolbar instanceof BaseToolbar && toolbar.getContainer();
			if (root) roots.push(root);
		};
		if (mode === "generate") show(this.generateToolbar);
		if (mode === "clip") this.toolbarViews("clip").forEach(view => show(this.mountedView(view, "toolbar.clip")));
		const type = this.currentAssetType;
		const bars = type ? this.toolbarViews(type) : [];
		if (mode === "asset" && type) bars.forEach(view => show(this.mountedView(view, `toolbar.${type}`)));
		const sections = mode === "asset" ? this.sections() : [];
		const views = new Map<ViewItem["view"], HTMLElement>();
		bars.forEach(bar => {
			if (!(bar instanceof BaseToolbar)) return;
			const menus = bar.setSections(sections);
			sections.forEach((section, at) => views.set(section.view, menus[at]!));
		});
		const picked = modes.find(({ id }) => id === mode);
		const modeView = picked && "view" in picked ? picked.view : null;
		if (modeView && this.modeToolbar?.view) {
			show(this.modeToolbar);
			views.set(modeView, this.modeToolbar.view);
		} else if (this.toolbarRoot) {
			// Without the panel our tools are our toolbar's sections, so only the tools plugins add show beside it
			for (const tool of this.tools()) if (!(tool.id in TOOLS)) views.set(tool.view, this.toolbarRoot);
		}
		this.views.show(views, this.currentTrackIndex, this.currentClipIndex);
		this.fieldRoots = roots;
		this.decorateFields(roots);
		this.lockFields();
	}

	private readonly onEditChanged = ({ source }: { source: string }): void => {
		// A held bar applies its text as its field lets go, which can be after an undo the text came before
		if (this.held && /^(undo|redo):/.test(source)) this.typedBars().forEach(bar => bar.cancelTextEdit());
		this.lockFields();
	};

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
				// The blur can redraw the bars, which come back here for the same field
				made.delete(item);
				blurWithin(slot);
				view.dispose();
				slot.remove();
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
		return canGenerate(this.edit, this.edit.getResolvedClip(this.currentTrackIndex, this.currentClipIndex)?.asset);
	}

	/** The selected clip's modes: ours, as the plugins leave them, with the plugins' modes for its type */
	private modes(): Array<AreaItem | ToolItem> {
		const own = ["asset", "clip", ...(this.isGenerateModeAvailable() ? ["generate"] : [])].map(id => ({ id }));
		return this.edit.areas.items<AreaItem | ToolItem>("modes", own, this.layoutTier, this.currentAssetType ?? "");
	}

	/** The mode shown. A pick the clip can't show falls back to its first mode and is kept, so a clip that has it opens on it again. */
	private effectiveMode(modes = this.modes()): string {
		const ids = modes.map(({ id }) => id);
		const { mode } = this.edit.editorState.get().picked;
		return ids.includes(mode) ? mode : (ids[0] ?? "asset");
	}

	/** Queries the document because toolbar mode toggles mount outside this.container. Buttons follow the modes' order, so the indicator slides by index. */
	private syncModes(): void {
		const modes = this.modes();
		const generative = this.isGenerateModeAvailable();
		const mode = this.effectiveMode(modes);
		const clipId = this.edit.getClipId(this.currentTrackIndex, this.currentClipIndex);
		const generating = clipId ? this.edit.getClipGenerationState(clipId)?.status === "generating" : false;
		const { held } = this;
		document.querySelectorAll<HTMLElement>(".ss-toolbar-mode-toggle").forEach(toggle => {
			if (held) return;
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
			});
			toggle.style.setProperty("--ss-mode-index", String(modes.findIndex(({ id }) => id === mode)));
		});
		// A held switch keeps its buttons, while its clip can still start or finish generating
		document.querySelectorAll('.ss-toolbar-mode-btn[data-mode="generate"]').forEach(button => button.classList.toggle("is-generating", generating));
		this.edit.editorState.set({ mode: this.hasVisibleToolbar() ? mode : null });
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
			this.edit.actions.run("toolbar.mode", { mode: next ?? "asset" });
		}
	}

	// ─── Event Handlers ─────────────────────────────────────────────────────────

	private onModeClick = (event: MouseEvent): void => {
		const btn = (event.target as Element).closest<HTMLElement>(".ss-toolbar-mode-btn");
		const mode = btn?.dataset["mode"];
		if (mode) this.edit.actions.run("toolbar.mode", { mode });
	};

	private onClipSelected = ({ trackIndex, clipIndex }: { trackIndex: number; clipIndex: number }): void => {
		this.endHold();
		const moved = this.held && (trackIndex !== this.currentTrackIndex || clipIndex !== this.currentClipIndex);
		const clip = this.edit.getResolvedClip(trackIndex, clipIndex);
		const assetType = clip?.asset?.type;

		// Track current selection for mode toggle
		this.currentAssetType = assetType ?? null;
		this.currentTrackIndex = trackIndex;
		this.currentClipIndex = clipIndex;
		this.shownFor = this.edit.editorState.get().selection;
		if (moved) {
			this.shownBars.forEach(bar => (bar instanceof BaseToolbar ? bar.moveTo(trackIndex, clipIndex) : bar.show?.(trackIndex, clipIndex)));
			this.views.move(trackIndex, clipIndex);
		}

		// A prompt-bearing clip with no output yet opens on generate: until it has been
		// generated there is nothing for the other modes to act on.
		if (isPendingAiAsset(clip?.asset)) {
			this.edit.actions.run("properties.tool", { tool: "prompt", selection: true });
			this.edit.actions.run("toolbar.mode", { mode: "generate" });
		}

		// Drawn here as well, since a pick that changed nothing, or that a plugin refused, draws nothing
		this.redraw();
	};

	private onSelectionCleared = (): void => {
		this.endHold();
		// Reset selection state
		this.currentAssetType = null;
		this.currentTrackIndex = -1;
		this.currentClipIndex = -1;
		this.shownFor = [];

		// Hide all toolbars
		this.hideAllToolbars();
		this.edit.editorState.set({ mode: null });
	};
}
