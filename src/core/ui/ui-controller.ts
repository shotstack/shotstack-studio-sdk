import { Canvas } from "@canvas/shotstack-canvas";
import type { ViewItem } from "@core/areas";
import type { Edit } from "@core/edit-session";
import type { EditorState } from "@core/editor-state";
import { EventEmitter } from "@core/events/event-emitter";
import { generation } from "@core/generation/generation-plugin";
import { mergeFields } from "@core/merge/merge-fields-plugin";

import { assetButtons } from "./asset-buttons-plugin";
import { canvasSettings } from "./canvas-settings-plugin";
import { canvasZoom } from "./canvas-zoom-plugin";
import { clipToolbars } from "./clip-toolbars-plugin";
import { keyframeMarkers } from "./keyframe-markers-plugin";
import { blurWithin, type LayoutTier, MAX_PASSES } from "./layout-tier";
import { panelDock } from "./panel-dock-plugin";
import { propertiesPanel } from "./properties-panel-plugin";
import { selectionHandles } from "./selection-handles-plugin";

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

/** The UIs on one edit in the order they were made, whose `canvas` views one pass places, so a view leaves one UI before it joins another */
interface EditUIs {
	readonly list: UIController[];
	syncing: boolean;
	stale: boolean;
}
const editUIs = new WeakMap<Edit, EditUIs>();

/** Each registered toolbar's one view, which mounts it once, whatever types show it and however often the bars redraw */
const toolbarViews = new WeakMap<UIRegistration, ViewItem["view"]>();
function toolbarView(toolbar: ViewItem["view"]): ViewItem["view"] {
	const found = toolbarViews.get(toolbar);
	if (found) return found;
	let mounted: HTMLElement | null = null;
	const dispose = (): void => {
		if (mounted) toolbar.dispose();
		mounted = null;
	};
	// Bound to the toolbar, as a spread drops what a class instance inherits
	const view: ViewItem["view"] = {
		mount: container => {
			if (mounted === container) return;
			dispose();
			mounted = container;
			toolbar.mount(container);
		},
		show: toolbar.show?.bind(toolbar),
		hide: toolbar.hide?.bind(toolbar),
		dispose,
		setSections: toolbar.setSections?.bind(toolbar)
	};
	toolbarViews.set(toolbar, view);
	return view;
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
	/** Ours in `canvas` */
	private utilities: ViewItem[] = [];
	private container: HTMLElement | null = null;
	private canvas: Canvas | null = null;
	private isDisposed = false;

	/** Whether merge fields UI is enabled (the merge-fields plugin, autocomplete) */
	readonly mergeFieldsEnabled: boolean;
	/** Lets our plugins go. Null on a minimal UI, which holds none. */
	private release: (() => void) | null = null;
	/** Whether selection handles are enabled for drag/resize/rotate */
	private readonly selectionHandlesEnabled: boolean;

	/** What takes this controller's items out of their areas */
	private uiItems: Array<() => void> = [];

	private stopListening: Array<() => void> = [];
	/** Views mounted in `canvas`, with the nodes each put in the container */
	private readonly canvasViews = new Map<UIRegistration, Element[]>();
	/** Those of their nodes that went in at the container's end */
	private readonly appended = new WeakSet<Element>();
	/** Nodes out of the container while their view is off the tier or removed from ours, each with the comment keeping its place */
	private readonly parked = new Map<Element, Comment>();
	/** `canvas` views told they are hidden, which hear `show` when they come back */
	private readonly hiddenViews = new Set<UIRegistration>();
	private toolbarRoot: HTMLElement | null = null;
	/** The root that the views in `canvasViews` mounted in */
	private viewsRoot: HTMLElement | null = null;
	private tier: LayoutTier | null = null;
	private readonly uis: EditUIs;

	/** The host's buttons, each with what undoes its changes to `canvas.buttons` */
	private readonly hostButtons = new Map<string, Array<() => void>>();
	private buttonEvents = new EventEmitter<UIButtonEventMap>();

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
		const ours = [
			ui.mergeFieldsEnabled && mergeFields(),
			keyframeMarkers(),
			generation(),
			ui.selectionHandlesEnabled && selectionHandles(),
			assetButtons(),
			canvasSettings({ maxPixels: options.maxPixels }),
			canvasZoom(),
			clipToolbars(),
			propertiesPanel(),
			panelDock()
		];
		const releases = ours.flatMap(piece => (piece ? edit.plugins.share(piece) : []));
		// The last installed goes first, so none redraws for one it follows and hides a bar whose typed text is still to apply
		ui.release = () => releases.reverse().forEach(release => release());
		ui.subscribeToEvents();
		canvas.setUIController(ui);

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
		this.mergeFieldsEnabled = options.mergeFields ?? false;
		this.selectionHandlesEnabled = options.selectionHandles ?? true;
		this.uis = editUIs.get(edit) ?? { list: [], syncing: false, stale: false };
		editUIs.set(edit, this.uis);
	}

	private readonly edit: Edit;

	/**
	 * Subscribe to edit events. Called by factory methods.
	 */
	private subscribeToEvents(): void {
		this.uis.list.push(this);
		this.stopListening.push(this.edit.areas.on(this.onAreaChanged), this.edit.editorState.on(this.onEditorState));
	}

	// ─── Public API ─────────────────────────────────────────────────────────────

	/**
	 * Register a toolbar for one or more asset types, in place of ours for that type.
	 * A `text-to-image` or `text-to-speech` clip shows it beside the `generation` plugin's.
	 * When a clip of that type is selected, the toolbar will be shown.
	 *
	 * @param assetTypes - Single type or array of types (e.g., 'text', ['video', 'image'])
	 * @param toolbar - The toolbar component implementing UIRegistration
	 * @returns this (for chaining)
	 * @internal
	 */
	registerToolbar(assetTypes: string | string[], toolbar: UIRegistration): this {
		if (this.isDisposed) return this;
		const types = Array.isArray(assetTypes) ? assetTypes : [assetTypes];
		for (const type of types) {
			const item: ViewItem = { id: type, view: toolbarView(toolbar) };
			this.uiItems.push(this.edit.areas.change("ui", `toolbar.${type}`, { kind: "add", item }, true));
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
		this.toolbarRoot = document.querySelector<HTMLElement>(Canvas.CanvasSelector) ?? container;
		this.syncCanvasViews();
	}

	/** The tier the layout follows */
	private get layoutTier(): LayoutTier {
		return this.canvas?.getLayoutTier()?.tier ?? "desktop";
	}

	private readonly onAreaChanged = (area: string): void => {
		if (area === "canvas") this.syncCanvasViews();
	};

	/** The UI that shows `canvas`: the last made of those mounted. A minimal one has it only while no full one is mounted. */
	private get showing(): UIController | undefined {
		const mounted = this.uis.list.filter(ui => ui.toolbarRoot);
		return mounted.filter(ui => ui.release).at(-1) ?? mounted.at(-1);
	}

	/** Places every UI's views once `change` is made. A view can change what shows while it mounts, shows or hides, as a claim refitting the stage does. Such a change waits for the pass to end, so the nodes a mount adds are its own view's. */
	private syncCanvasViews(change?: () => void): void {
		const { uis } = this;
		uis.stale = true;
		if (uis.syncing) {
			change?.();
			return;
		}
		uis.syncing = true;
		let passes = 0;
		try {
			change?.();
			while (uis.stale && passes < MAX_PASSES) {
				uis.stale = false;
				passes += 1;
				const { showing } = this;
				uis.list.filter(ui => ui !== showing).forEach(ui => ui.placeCanvasViews());
				showing?.placeCanvasViews();
			}
		} finally {
			uis.syncing = false;
		}
		if (uis.stale) console.error("A view changes the `canvas` area each time it mounts, so the area stays as it is");
	}

	/** `canvas` as the plugins leave ours, or ours alone while another UI shows it. A view mounts when it first shows. One not shown waits outside the container, told it is hidden, until a plugin's leaves the area, which disposes it. When the root changes, each is disposed, to mount again in the new one. */
	private placeCanvasViews(): void {
		const root = this.toolbarRoot;
		if (!root) return;
		const { areas } = this.edit;
		const shows = this.showing === this;
		const shown = (shows ? areas.items<ViewItem>("canvas", this.utilities, this.layoutTier) : this.utilities).map(({ view }) => view);
		const kept = [...this.utilities, ...(shows ? areas.brought<ViewItem>("canvas") : [])].map(({ view }) => view);
		const moved = root !== this.viewsRoot;
		this.viewsRoot = root;
		this.canvasViews.forEach((nodes, view) => {
			if (shown.includes(view) && !moved) return;
			blurWithin(...nodes);
			if (moved || !kept.includes(view)) {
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
			// Held under a parent of their own, so one removed while out shows it has none
			nodes.forEach(node => this.parked.has(node) && !node.parentNode && document.createDocumentFragment().append(node));
		});
		shown.forEach((view, at) => {
			const nodes = this.canvasViews.get(view);
			if (!nodes) this.canvasViews.set(view, this.mountCanvasView(view, root, shown.slice(at + 1)));
			else nodes.forEach(node => this.unpark(node));
			if (this.hiddenViews.delete(view)) view.show?.(-1, -1);
		});
	}

	// Back in place, so its view finds it there and a disposing one removes it. One removed or mounted elsewhere meanwhile stays as it is.
	private unpark(node: Element): void {
		const mark = this.parked.get(node);
		if (node.parentNode && !node.isConnected) mark?.replaceWith(node);
		else mark?.remove();
		this.parked.delete(node);
	}

	/** Mounts the view ahead of those that show after it, and returns the nodes it put in the container */
	private mountCanvasView(view: UIRegistration, root: HTMLElement, after: readonly UIRegistration[]): Element[] {
		const before = [...root.children];
		view.mount(root);
		const children = [...root.children];
		const nodes = children.filter(node => !before.includes(node));
		// Our bars go in ahead of the frame, and stay there
		const end = children.indexOf(before[before.length - 1]!);
		const appended = nodes.filter(node => children.indexOf(node) > end);
		appended.forEach(node => this.appended.add(node));
		const next = after.flatMap(other => this.canvasViews.get(other) ?? []).filter(node => this.appended.has(node));
		// A parked node's place is its comment's
		const places = next.map(node => this.parked.get(node) ?? node);
		places.find(({ parentNode }) => parentNode === root)?.before(...appended);
		return nodes;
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
		// The UI that shows `canvas` next takes the views up once all of this one's have gone
		this.syncCanvasViews(() => this.leave());
	}

	private leave(): void {
		this.uis.list.splice(this.uis.list.indexOf(this), 1);
		this.stopListening.forEach(stop => stop());
		this.stopListening = [];
		this.release?.();

		this.hostButtons.forEach(undo => undo.forEach(change => change()));
		this.hostButtons.clear();

		// Parked nodes go back first, so each view's dispose removes its own. Ours go whether shown or not, then plugins' still mounted.
		this.canvasViews.forEach(nodes => nodes.forEach(node => this.unpark(node)));
		const ours = this.utilities.map(({ view }) => view);
		ours.forEach(view => view.dispose());
		this.canvasViews.forEach((_, view) => {
			if (!ours.includes(view)) view.dispose();
		});
		this.canvasViews.clear();
		this.hiddenViews.clear();

		this.uiItems.forEach(undo => undo());
		this.uiItems = [];
		this.toolbarRoot = null;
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
}
