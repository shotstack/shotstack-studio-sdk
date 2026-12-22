import type { PinchTarget } from "@canvas/canvas-gestures";
import type { Tween } from "@schemas";
import { formatClipErrorMessage } from "@timeline/error-messages";
import type { Container } from "pixi.js";

import type { Action, ActionWrapper, Gesture, KeyBinding } from "./actions";
import {
	type AreaButton,
	type AreaChange,
	type AreaCompletion,
	type AreaDecoration,
	type AreaTool,
	type AreaView,
	type AreaItem,
	type ButtonArea,
	type CompletionArea,
	type DecorationItem,
	type FieldArea,
	type PanelItem,
	type ToolArea,
	type ToolItem,
	type ViewArea,
	type ViewItem,
	appliesTo,
	isViewArea,
	toolbarCalls,
	viewCalls
} from "./areas";
import type { DuckLevels } from "./audio/duck-levels";
import { dragClip } from "./clip-drag";
import type { CommandResult } from "./commands/types";
import type { Edit, Transaction } from "./edit-session";
import type { EditorState } from "./editor-state";
import { EditEvent, type EditEventMap, InternalEvent } from "./events/edit-events";
import type { Listener } from "./events/event-emitter";
import type { AssetGeneratorHandler, ClipGenerationState } from "./generation/asset-generator";
import type { GenerationStatus, GenerationStatusProvider } from "./generation/generation-status";
import type { GenerationAssetType, GenerationModelCatalogueResponse, GenerationModelDefinition } from "./generation/model-catalogue";
import type { Placement, PluginLayouts } from "./layouts";
import { Listeners } from "./listeners";
import { Registry } from "./registry";
import { type Clip, ClipSchema, type ResolvedClip } from "./schemas";
import { stripInternalProperties } from "./shared/clip-utils";
import type { InstalledHooks, TransactionHooks } from "./transactions";
import type { ButtonClickPayload, ToolbarButtonConfig } from "./ui/ui-controller";

export interface PluginButton extends ToolbarButtonConfig {
	onClick(payload: ButtonClickPayload): void;
}

// A new public Edit method reaches plugins only once it is listed here.
const EDIT_CALLS = [
	"play",
	"pause",
	"seek",
	"stop",
	"getEdit",
	"getClip",
	"getClipById",
	"getClipPositionById",
	"getTrack",
	"getPendingCaptures",
	"addClip",
	"addClipFromJson",
	"addSvgClip",
	"addTrack",
	"addTracksFromJson",
	"updateClip",
	"updateClipById",
	"moveClipById",
	"splitClip",
	"canSplitClip",
	"deleteClip",
	"deleteClipById",
	"canDeleteClip",
	"deleteTrack",
	"generateClip",
	"undo",
	"redo",
	"addFont",
	"setFonts",
	"setOutput",
	"setOutputSize",
	"getOutputSize",
	"setOutputFps",
	"getOutputFps",
	"setOutputFormat",
	"getOutputFormat",
	"setOutputDestinations",
	"getOutputDestinations",
	"setOutputResolution",
	"getOutputResolution",
	"setOutputAspectRatio",
	"getOutputAspectRatio",
	"setTimelineBackground",
	"getTimelineBackground",
	"refreshMergeFields",
	"captureFrame",
	"captureViewport"
] as const satisfies readonly (keyof Edit)[];
const EDIT_VALUES = ["playbackTime", "totalDuration", "isPlaying", "canUndo", "canRedo"] as const satisfies readonly (keyof Edit)[];

export type PluginEdit = Readonly<Pick<Edit, (typeof EDIT_CALLS)[number] | (typeof EDIT_VALUES)[number]>>;

function publicCalls(edit: Edit): PluginEdit {
	const calls: Record<string, unknown> = {};
	EDIT_CALLS.forEach(name => {
		calls[name] = (edit[name] as (...args: unknown[]) => unknown).bind(edit);
	});
	EDIT_VALUES.forEach(name => Object.defineProperty(calls, name, { get: () => edit[name], enumerable: true }));
	return Object.freeze(calls) as PluginEdit;
}

export interface PluginActions {
	add<Payload = void>(name: string, action: Action<Payload>): void;
	wrap<Payload = void>(name: string, wrapper: ActionWrapper<Payload>): void;
	/** With no bindings, the key does nothing. */
	bindKey(key: string, ...bindings: Array<string | KeyBinding>): void;
	/** With no action, the gesture does nothing. */
	bindGesture(gesture: Gesture, action?: string): void;
	can<Payload = void>(name: string, payload?: Payload): string | void;
	run<Payload = void>(name: string, payload?: Payload): Promise<boolean>;
	/** Runs the action, and resolves to why it changed nothing, worded for people: its refusal, as `can` gives it, or what the edit said. Undefined once it has run. */
	attempt<Payload = void>(name: string, payload?: Payload): Promise<string | undefined>;
}

type Area = ButtonArea | ViewArea | ToolArea | FieldArea | CompletionArea;

const copiedViews = new WeakMap<AreaItem, ViewItem["view"]>();

/** @internal The view behind a copy that `items` returned */
export const viewOf = (copy: AreaItem): ViewItem["view"] | undefined => copiedViews.get(copy);

/** What each plugin's view added to its container as it mounted */
const mountedNodes = new WeakSet<Node>();

/** Where the editor state names what shows in each */
const SHOWN = { modes: "mode", "properties.tools": "tool", panels: "panel" } as const;
type ShownArea = keyof typeof SHOWN;

export interface PluginAreas {
	/** Last, or before the item `before`. The id gets the plugin's name in front, as `name:id`. Each change here returns a call that takes it back. */
	add(area: ButtonArea, item: AreaButton, before?: string): () => void;
	add(area: ViewArea, item: AreaView, before?: string): () => void;
	add(area: ToolArea, item: AreaTool, before?: string): () => void;
	add(area: FieldArea, item: AreaDecoration, before?: string): () => void;
	add(area: CompletionArea, item: AreaCompletion, before?: string): () => void;
	remove(area: Area, id: string): () => void;
	/** Last, or before the item `before`. */
	move(area: Area, id: string, before?: string): () => void;
	/** The new item takes the old one's id and place. */
	replace(area: ButtonArea, id: string, item: Omit<AreaButton, "id">): () => void;
	replace(area: ViewArea, id: string, item: Omit<AreaView, "id">): () => void;
	replace(area: ToolArea, id: string, item: Omit<AreaTool, "id">): () => void;
	replace(area: FieldArea, id: string, item: Omit<AreaDecoration, "id">): () => void;
	replace(area: CompletionArea, id: string, item: Omit<AreaCompletion, "id">): () => void;
	/** The area as it shows on the current tier. `own` is what the area starts from, and `type` keeps to the items that apply to that asset type. `every` reads what plugins bring instead, on any tier and for any clip. The items are frozen copies whose calls reach the plugin's own view: `===` never matches what was passed to `add` or `replace`, but matches the same item from an earlier read. */
	items<Item extends AreaItem = AreaItem>(area: Area | "panels", options?: { own?: readonly AreaItem[]; type?: string; every?: boolean }): Item[];
	/** Called with the name of each area `items` reads that a plugin changes, and `"layout"` when a layout changes. Returns a function that stops listening, and listening ends with the plugin. */
	on(listener: (area: Area | "panels" | "layout") => void): () => void;
	/** For a plugin that draws the modes, the tools or the properties panel itself: the id it shows, as `mode`, `tool` or `panel` in the editor state. Null once it shows none, which clears only what this plugin said last. */
	showing(area: "modes" | "properties.tools", id: string | null): void;
	showing(area: "panels", id: "properties" | null): void;
}

export interface PluginPanel {
	id: string;
	title: string;
	/** SVG markup, for the button that opens it */
	icon: string;
	/** Runs the first time the panel opens */
	mount(container: HTMLElement): void;
	/** Runs when the plugin goes, or the UI is disposed. A panel that opens again is mounted again. */
	dispose(): void;
}

/** In the canvas container's pixels */
export type Rect = { left: number; top: number; right: number; bottom: number };

/** Where a clip sits, in the edit's pixels at any zoom, with its angles in degrees */
export interface ClipFrame {
	/** Where the pivot lands, which is the point the clip turns and scales about */
	x: number;
	y: number;
	/** The clip's own size, before its scale */
	width: number;
	height: number;
	rotation: number;
	skewX: number;
	skewY: number;
	scaleX: number;
	scaleY: number;
	/** In the clip's own pixels, from its top left */
	pivotX: number;
	pivotY: number;
	/** Whether each side can be dragged on its own */
	resizable: boolean;
	/** Whether the clip shows at the playhead */
	visible: boolean;
}

/** @internal */
export interface RoomClaim {
	side: "left" | "right" | "bottom";
	px: number;
}

export interface PluginCanvasOverlay {
	/** Runs once a canvas has loaded. The layer sits above the frame, in the edit's pixels, and frame captures leave it out. */
	mount?(layer: Container): void;
	/** Runs each frame */
	draw?(): void;
	/** Runs when the plugin goes, or the canvas is disposed */
	dispose?(): void;
}

export interface PluginCanvasTool {
	id: string;
	/** Points are in the edit's pixels. A touch arrives once it moves, or lifts as a tap, so two fingers can still pinch. */
	down?(point: { x: number; y: number }, event: PointerEvent): void;
	move?(point: { x: number; y: number }, event: PointerEvent): void;
	up?(point: { x: number; y: number }, event: PointerEvent): void;
	/** The press ends without an up: a second finger started a pinch, or another tool came into use */
	cancel?(): void;
}

export interface PluginClipRenderer {
	/** Runs when the clip changes. Draw with the element's background or children of your own, and leave ours be. */
	render(clip: ResolvedClip, element: HTMLElement): void;
	/** Undoes `render`: runs when the clip goes, or another renderer takes it over */
	dispose?(element: HTMLElement): void;
	/** Hides our icon and label from view, for a renderer that draws its own. Screen readers still read ours. */
	hideLabel?: boolean;
}

export interface PluginClipDecoration {
	/** Runs when the clip changes. The layer covers the clip's block and lets presses through: give what you can press `pointer-events: auto`. Place along the clip with `left` as a percentage of its length. */
	render(clip: ResolvedClip, layer: HTMLElement): void;
	/** Runs when the clip goes, or the plugin does */
	dispose?(layer: HTMLElement): void;
}

export interface PluginTrackDecoration {
	/** Runs for every row when the zoom, the selection or anything in the edit changes. The layer covers the track's row, above its clips, and lets presses through: give what you can press `pointer-events: auto`. Place by time with `left: calc(<seconds> * var(--ss-timeline-pixels-per-second) * 1px)`. */
	render(track: { index: number; clips: ResolvedClip[] }, layer: HTMLElement): void;
	/** Runs when the track goes, or the plugin does */
	dispose?(layer: HTMLElement): void;
}

export interface PluginTrackHeader {
	/** In pixels, up to a third of the timeline's width. The column is as wide as the widest header, and each cell fills it. */
	width: number;
	/** Runs for every row when the zoom, the selection or anything in the edit changes, so update what the cell holds. The cell belongs to the row's place and stays while the row does. It lets presses through: give what you can press `pointer-events: auto`. */
	render(track: { index: number; clips: ResolvedClip[] }, cell: HTMLElement): void;
	/** Runs when the row goes, or the plugin does */
	dispose?(cell: HTMLElement): void;
}

export interface PluginClipRow {
	/** In pixels */
	height: number;
	/** Runs when the clip changes. Without it, every clip has the row. */
	shows?(clip: ResolvedClip): boolean;
	/** Runs when the clip changes. The row spans the clip's length, so `left` as a percentage places along it at any zoom. A press in the row never selects or drags the clip. */
	render(clip: ResolvedClip, row: HTMLElement): void;
	/** Runs when the row goes: its clip goes or stops showing it, or the plugin goes */
	dispose?(row: HTMLElement): void;
}

export interface PluginEditorState {
	get(): EditorState;
	/** Hears each change until the returned call. */
	on(listener: (state: EditorState) => void): () => void;
}

/** Times are seconds from the clip's start */
export interface PluginKeyframes {
	/** Past a trimmed end too, each with the easing of its curve to the next. Null while the property holds an animation Studio can show but not edit. */
	get(clipId: string, path: string): Array<{ time: number; value: number; easing?: Tween["easing"] }> | null;
	/** Null when the property isn't a number */
	valueAt(clipId: string, path: string, time: number): number | null;
	/** Hears each change to keyframes, a first one waiting outside the edit included, until the returned call */
	on(listener: () => void): () => void;
}

export interface PluginClipStatus {
	generating: boolean;
	/** How far an html5 clip has prepared to play smoothly, from 0 to 1. Null while it isn't preparing. */
	preparing: number | null;
	/** Why the clip can't show, worded for people. Null while it can. */
	error: string | null;
}

export interface PluginFonts {
	/** By URL, the fonts of every edit loaded so far, so look up the ones in `getEdit()`. A font added since the load isn't there. */
	metadata(): ReadonlyMap<string, { baseFamilyName: string; weight: number }>;
	/** Whether the font of a rich text clip has other weights to show. Null for any other clip, and while the clip names no font Studio can find. */
	supportsBold(clipId: string): boolean | null;
	/** Runs once a rich text clip's font is first checked, and after each change that redraws the clip */
	on(listener: () => void): () => void;
}

export interface PluginMergeFields {
	/** The field a property holds, or the first one its text does. Null where `getEdit()` writes no placeholder. */
	forProperty(clipId: string, path: string): string | null;
	/** Puts each field's value in place of its placeholder. One no field answers stays as written. */
	resolve(text: string): string;
}

export interface PluginGenerator {
	generate: AssetGeneratorHandler;
	catalogue?: GenerationModelCatalogueResponse;
	/** A note beside Generate on the selected clip, such as its price */
	status?: GenerationStatusProvider;
	/** Runs when Options is picked on the generate bar */
	onSettings?: (request: { clipId: string; model: string }) => void;
}

/** What the edit's generator offers, and where each clip's generation stands */
export interface PluginGeneration {
	hasGenerator(): boolean;
	/** `type` is `"image"`, `"video"` or `"audio"`. Undefined while the generator has no catalogue. Leaves out a model that needs an option Studio can't show, until something registers settings for it. */
	models(type: string): readonly GenerationModelDefinition[] | undefined;
	/** The generator's note on the selected clip, such as its price */
	status(clipId: string): GenerationStatus | undefined;
	/** Undefined unless the clip is generating, or its last generation failed */
	clipState(clipId: string): ClipGenerationState | undefined;
	hasSettings(): boolean;
	/** Opens the generator's own settings on the clip and its model. False when there are none, or the clip has no model. */
	openSettings(clipId: string): boolean;
	/** Runs when any of these may have changed, with the clip's id when only one clip's did. Returns a function that stops it. */
	on(listener: (clipId?: string) => void): () => void;
}

export interface PluginContext {
	readonly edit: PluginEdit;
	/** Aborted when the plugin is removed or the edit is disposed. */
	readonly signal: AbortSignal;
	/** Until the returned call, or the plugin's removal */
	on<K extends keyof EditEventMap>(event: K, listener: Listener<EditEventMap[K]>): () => void;
	registerButton(button: PluginButton): void;
	unstable_onTransaction(hooks: TransactionHooks): void;
	readonly unstable_actions: PluginActions;
	readonly unstable_state: PluginEditorState;
	readonly unstable_keyframes: PluginKeyframes;
	/** For the plugin's own drags. Removing the plugin cancels one still open. */
	readonly unstable_beginTransaction: () => Transaction;
	readonly unstable_areas: PluginAreas;
	/** Adds a button to `canvas.assets` that opens the panel, as `name:id` */
	unstable_registerPanel(panel: PluginPanel): void;
	/** Places the editor's parts on each tier named. A part left out keeps its place, and a later plugin's choice wins. */
	unstable_setLayout(layouts: PluginLayouts): void;
	/** On the current tier, or on desktop before the canvas loads */
	unstable_getLayout(): Placement;
	/** Keeps the stage clear of `px` along one edge until the returned call or the plugin's removal gives it back. Claims on one side add up. */
	unstable_claimRoom(side: "left" | "right" | "bottom", px: number): () => void;
	unstable_registerCanvasOverlay(overlay: PluginCanvasOverlay): void;
	/** `canvasTool.use` puts it in use as `name:id`. A tool in use takes the canvas's presses from the select tool. */
	unstable_registerCanvasTool(tool: PluginCanvasTool): void;
	/** Takes the timeline blocks of clips whose asset is of `type` over from ours. The renderer installed last wins. */
	unstable_registerClipRenderer(type: string, renderer: PluginClipRenderer): void;
	/** Draws on every clip's timeline block. Decorations stack, the plugin installed last on top, and a press on one never drags its clip. */
	unstable_registerClipDecoration(decoration: PluginClipDecoration): void;
	/** Draws on every track's row. Decorations stack, the plugin installed last on top, and a press on one never reaches the timeline. */
	unstable_registerTrackDecoration(decoration: PluginTrackDecoration): void;
	/** Heads every track with a cell in a column on the left, which holds still as the tracks scroll sideways. Headers stack in the one column, the plugin installed last on top. */
	unstable_registerTrackHeader(header: PluginTrackHeader): void;
	/** Adds a row under each clip that shows it. The track grows to fit, and the row added first sits nearest the clip. */
	unstable_registerClipRow(row: PluginClipRow): void;
	/** Drags `clip` in from your own UI. Call it from an item's `pointerdown` listener, and a copy of the item follows the pointer. Dropped on a timeline track, the clip starts under the pointer, and below the last track it gets a track of its own. Dropped on the canvas, it starts at the playhead, on top. */
	unstable_dragClip(press: PointerEvent, clip: Clip): void;
	/** What the setup of plugin `name` returned. Throws if it isn't installed, and removing it removes this plugin first. */
	unstable_plugin<Api = unknown>(name: string): Api;
	/** Installs `plugin` until this one is removed, or shares it if it is installed already. Removing it removes this plugin first. */
	unstable_use<Api>(plugin: StudioPlugin<Api>): Api;
	/** Holds plugin `name` out and installs `plugin` in its place until this one is removed, then puts `name` back. Removing `plugin` removes this one first. */
	unstable_replace<Api>(name: string, plugin: StudioPlugin<Api>): Api;
	/** Resolves once every asset has loaded and every resized clip has redrawn, those that start while it waits included */
	unstable_whenSettled(): Promise<void>;
	/** In client pixels. Null while the clip draws nothing at the playhead. */
	unstable_getClipRect(clipId: string): DOMRect | null;
	/** Where the clip sits, a change still to be drawn included. Null for a clip that only makes sound. */
	unstable_getClipFrame(clipId: string): ClipFrame | null;
	/** The frame of each clip showing at the playhead, the top track first */
	unstable_getClipFrames(): ReadonlyArray<ClipFrame & { clipId: string }>;
	/** Alignment guides, in the edit's pixels over the frame, which captures leave out. Plugins share one set, and removing one that drew clears it. */
	readonly unstable_guides: {
		/** A `canvas` guide crosses the frame, and a `clip` guide is dashed from `bounds.start` to `bounds.end`. An `x` guide runs down the frame at `position`, and a `y` guide across it. */
		show(kind: "canvas" | "clip", axis: "x" | "y", position: number, bounds?: { start: number; end: number }): void;
		clear(): void;
	};
	/** The clip a press at a client point on the canvas would land on */
	unstable_clipAt(x: number, y: number): string | null;
	/** The clip whose timeline block shows at a client point. Null where something covers the block, and during a drag never the clip dragged. */
	unstable_timelineClipAt(x: number, y: number): string | null;
	/** Labels the timeline's ruler, where it shows seconds. Runs for each label as the ruler is drawn, so keep it cheap. The format set last wins. */
	unstable_setRulerFormat(format: (seconds: number, fps: number) => string): void;
	unstable_getCanvasElement(): HTMLCanvasElement | null;
	/** `frame` is the output on screen, and `stage` the container less the room claimed beside it. Null until the canvas loads. */
	unstable_getFrame(): { frame: Rect; stage: Rect } | null;
	/** `listener` runs when the frame or the stage moves, as on a zoom, a pan, a resize or a claim */
	unstable_onFrame(listener: () => void): () => void;
	/**
	 * Hears a press once the selection has changed, and a double-click after both its clicks. `clip.open` fires the double-click alone, on a clip
	 * that may not be selected. `clipId` is null on the background.
	 */
	unstable_onCanvas(
		event: "clip:click" | "clip:doubleclick" | "background:click",
		listener: (payload: { clipId: string | null }) => void
	): () => void;
	/**
	 * `listener` runs as a second finger lands on the canvas. The target it returns takes the pinch, which otherwise zooms the canvas. The listener
	 * added last is asked first, and none after one that takes it.
	 */
	unstable_onPinch(listener: () => PinchTarget | void): () => void;
	/** Draws the edit at `time` as a data URL, with the playhead left where it is. The canvas holds its last frame meanwhile. */
	unstable_thumbnail(time: number, options?: { width?: number; format?: "png" | "jpeg" | "webp"; quality?: number }): Promise<string>;
	/** Each track's clips with start and length worked out, the top track first */
	unstable_getTracks(): ResolvedClip[][];
	/** By track, the top one first, and by place on it. Null where no clip sits. */
	unstable_getClipId(trackIndex: number, clipIndex: number): string | null;
	/** With start and length worked out and placeholders filled */
	unstable_getResolvedClip(clipId: string): ResolvedClip | null;
	/** As `getEdit()` writes it, placeholders included */
	unstable_getTemplateClip(clipId: string): Clip | null;
	/** What our timeline shows on a clip besides its asset. Null for a clip not in the edit. */
	unstable_getClipStatus(clipId: string): PluginClipStatus | null;
	/** Runs when any clip's status may have changed, until the returned call */
	unstable_onClipStatus(listener: () => void): () => void;
	/** Ask once the edit has loaded, as nothing is measured before that. Waits for every file the edit's ducking needs, however long that takes: a plugin that can't wait sets its own limit. Null for a clip with no measured dip, and once the plugin goes. */
	unstable_getDuckLevels(clipId: string): Promise<DuckLevels | null>;
	readonly unstable_fonts: PluginFonts;
	readonly unstable_mergeFields: PluginMergeFields;
	/** One per edit. Removing the plugin cancels the generations under way, which fail. */
	unstable_registerGenerator(generator: PluginGenerator): void;
	readonly unstable_generation: PluginGeneration;
}

const STATUS_EVENTS = [
	EditEvent.ClipLoadFailed,
	EditEvent.ClipGenerationStarted,
	EditEvent.ClipGenerationCompleted,
	EditEvent.ClipGenerationFailed,
	EditEvent.ClipCaptureStarted,
	EditEvent.ClipCaptureCompleted,
	EditEvent.ClipCaptureFailed
] as const;

const GENERATION_EVENTS = [
	EditEvent.ClipGenerationStarted,
	EditEvent.ClipGenerationCompleted,
	EditEvent.ClipGenerationFailed,
	InternalEvent.GenerationStatusChanged,
	InternalEvent.AssetGeneratorChanged
] as const;

export interface StudioPlugin<Api = void> {
	/** Unique per edit. Prefix it with your package name. */
	name: string;
	setup(context: PluginContext): Api;
}

interface Installed {
	readonly controller: AbortController;
	readonly plugin: StudioPlugin<unknown>;
	api?: unknown;
	/** True while its synchronous setup runs */
	setting: boolean;
	/** The plugins it looked up */
	readonly uses: Set<string>;
}

/** Undoes a plugin's change once: as the signal aborts, or before that by the call returned. A plugin can go while it makes the change. An aborted signal means that it has, and the change is undone at once. */
function undoWith(signal: AbortSignal, undo: () => void): () => void {
	let undone = false;
	const undoOnce = (): void => {
		if (undone) return;
		undone = true;
		signal.removeEventListener("abort", undoOnce);
		undo();
	};
	if (signal.aborted) undoOnce();
	else signal.addEventListener("abort", undoOnce);
	return undoOnce;
}

interface StandIn {
	/** The plugin that installed it */
	readonly kit: string;
	/** Its own name */
	readonly by: string;
	/** The plugin it holds out */
	ours?: StudioPlugin<unknown>;
	/** False while it sets up, when it can install the one it stands in for as part of itself */
	ready: boolean;
}

/** @internal Its listeners hear a plugin installed or removed */
export class PluginHost extends Listeners {
	readonly transactionHooks = new Registry<InstalledHooks>();
	/** The plugin whose `clip.focus` highlights a clip, as its signal. The edit clears it at every focus and blur. */
	focusOwner: AbortSignal | null = null;
	/** What a plugin said last that it shows, with its signal */
	private readonly showing: Partial<Record<"mode" | "tool" | "panel", { by: AbortSignal; id: string }>> = {};
	private readonly installed = new Map<string, Installed>();
	/** By the plugin each stands in for */
	private readonly standIns = new Map<string, StandIn>();
	/** By name, each of our plugins that our UI installed, with how many parts of the UI need it */
	private readonly shared = new Map<string, { users: number }>();
	private readonly calls: PluginEdit;
	private disposed = false;

	constructor(private readonly edit: Edit) {
		super();
		this.calls = publicCalls(edit);
	}

	use<Api>(plugin: StudioPlugin<Api>): Api {
		const { name } = plugin;
		if (this.disposed) throw new Error(`Plugin "${name}" cannot be installed: the edit is disposed`);
		const found = this.standIns.get(name);
		const standIn = found?.ready ? found : undefined;
		if (this.installed.has(name) || standIn?.ours) throw new Error(`Plugin "${name}" is already installed`);
		if (standIn) {
			standIn.ours = plugin;
			return undefined as Api;
		}
		const entry: Installed = { controller: new AbortController(), uses: new Set(), plugin, setting: true };
		this.installed.set(name, entry);
		const undo = (error: unknown): never => {
			// An async setup can fail after the same name has been removed and installed again
			if (this.installed.get(name) === entry) this.remove(name);
			entry.controller.abort();
			throw error;
		};
		try {
			// Only the synchronous part of setup takes the plugin's rank
			const api = plugin.setup(this.contextFor(name, entry.controller.signal, () => entry.setting));
			entry.setting = false;
			entry.api = api;
			this.emit();
			return api instanceof Promise ? (api.catch(undo) as Api) : api;
		} catch (error) {
			entry.setting = false;
			return undo(error);
		}
	}

	has(name: string): boolean {
		return this.installed.has(name);
	}

	/** Whether the plugin is in, or a kit's in its place */
	fills(name: string): boolean {
		return this.installed.has(name) || this.standIns.has(name);
	}

	/** Installs one of ours for a part of the UI, unless another part has. The call returned lets it go, and the last to let go removes it. One the host installed or removed is the host's, and a disposed edit takes none. */
	share(plugin: StudioPlugin<unknown>): () => void {
		const { name } = plugin;
		const shared = this.shared.get(name) ?? { users: 0 };
		if (!shared.users) {
			if (this.disposed || this.installed.has(name) || this.standIns.get(name)?.ours) return () => {};
			this.shared.set(name, shared);
			this.use(plugin);
		}
		shared.users += 1;
		return () => {
			if (this.shared.get(name) !== shared) return;
			shared.users -= 1;
			if (!shared.users) this.remove(name);
		};
	}

	remove(name: string): void {
		this.shared.delete(name);
		const entry = this.installed.get(name);
		if (!entry) {
			const held = this.standIns.get(name);
			// Before it is ready, this comes from a plugin its arrival took out, as that one cleans up
			if (!held?.ready || !held.ours) return;
			delete held.ours;
		}
		// Out of the map before its users go, so plugins that use each other stop here
		this.installed.delete(name);
		[...this.installed].forEach(([user, { uses }]) => uses.has(name) && this.remove(user));
		entry?.controller.abort();
		// After the cleanup, as ours can register what its stand-in did
		[...this.standIns].forEach(([other, { by, ready }]) => by === name && ready && this.restore(other));
		this.emit();
	}

	/** Puts back the plugin a stand-in holds out */
	private restore(name: string): void {
		const ours = this.standIns.get(name)?.ours;
		this.standIns.delete(name);
		if (!ours || this.disposed) return;
		// Whoever took the stand-in out has no part in ours, so its throw stops here
		try {
			this.use(ours);
		} catch (error) {
			console.error(`[${name}]`, error);
		}
	}

	dispose(): void {
		this.disposed = true;
		[...this.installed.keys()].reverse().forEach(name => this.remove(name));
	}

	private contextFor(name: string, signal: AbortSignal, setting: () => boolean): PluginContext {
		const { edit, transactionHooks } = this;
		const { actions, areas } = edit;
		const untilGivenBack = (register: () => () => void): (() => void) => (signal.aborted ? () => {} : undoWith(signal, register()));
		const whileInstalled = (register: () => () => void): void => {
			untilGivenBack(register);
		};
		const logged =
			<Payload>(handler: (payload: Payload) => unknown) =>
			async (payload: Payload): Promise<void> => {
				// Removal undoes a plugin's changes one by one, and each can reach a listener of its own that has yet to go
				if (signal.aborted) return;
				try {
					await handler(payload);
				} catch (error) {
					console.error(`[${name}]`, error);
				}
			};
		// An item sorts with its plugin whenever it was added, so a plugin ranked later still changes it
		const change = (area: string, areaChange: AreaChange): (() => void) =>
			untilGivenBack(() => areas.change(name, area, areaChange, areaChange.kind === "add" || setting()));
		const changeArea = (area: string, areaChange: AreaChange): (() => void) => {
			if (area === "panels") throw new Error(`Plugin "${name}" can only read "panels": add one with unstable_registerPanel`);
			return change(area, areaChange);
		};
		const attempt = <Result>(call: () => Result): Result | undefined => {
			try {
				return call();
			} catch (error) {
				console.error(`[${name}]`, error);
				return undefined;
			}
		};
		// A hook that runs every frame reports its first throw, then stops
		const untilThrows = <Args extends unknown[], Result>(call: (...args: Args) => Result) => {
			let broken = false;
			return (...args: Args): Result | undefined => {
				if (broken) return undefined;
				const made = attempt(() => ({ result: call(...args) }));
				broken = !made;
				return made?.result;
			};
		};
		// One copy per item, so the same item reads as the same object until it is replaced, and one reader can't change what another reads
		const copies = new WeakMap<AreaItem, AreaItem>();
		const publicItem = (item: AreaItem): AreaItem => {
			const copied = copies.get(item);
			if (copied) return copied;
			const { view, decorate, ...rest } = item as Partial<ViewItem & DecorationItem> & AreaItem;
			const mine = (theirs: ViewItem["view"]): Omit<AreaView, "id"> => theirs.heldBy?.(signal) ?? viewCalls(theirs);
			const decorated = (path: string): Omit<AreaView, "id"> | null => {
				const decoration = decorate?.(path);
				return decoration ? mine(decoration) : null;
			};
			const made = Object.freeze({ ...rest, ...(view && mine(view)), ...(decorate && { decorate: decorated }) });
			copies.set(item, made);
			if (view) copiedViews.set(made, view);
			return made;
		};
		// One view in two areas mounts once
		const views = new WeakMap<Omit<AreaView, "id">, ViewItem["view"]>();
		const guarded = (view: Omit<AreaView, "id">): ViewItem["view"] => {
			const found = views.get(view);
			if (found) return found;
			// Where it is mounted, and the copy that holds it there
			let at: { container: HTMLElement; by: object; leave: () => void } | null = null;
			const held = (by?: AbortSignal): ViewItem["view"] => {
				const copy = {};
				const holds = (): boolean => at?.by === copy;
				return {
					mount: container => {
						if (signal.aborted || by?.aborted || (holds() && at?.container === container)) return;
						at?.leave();
						const before = new Set<Node>(container.childNodes);
						const added: ChildNode[] = [];
						// Several views share a container, so only its own go
						const clear = (): void =>
							added.forEach(node => {
								mountedNodes.delete(node);
								if (node.parentNode === container) node.remove();
							});
						const drop = (): void => {
							at = null;
							attempt(() => view.dispose());
							clear();
						};
						const here = { container, by: copy, leave: by ? undoWith(by, drop) : drop };
						at = here;
						attempt(() => view.mount(container));
						// A node some other view mounted meanwhile is that view's
						added.push(...[...container.childNodes].filter(node => !before.has(node) && !mountedNodes.has(node)));
						added.forEach(node => mountedNodes.add(node));
						// It can leave, or the plugin that brought it can go, half way through
						if (at !== here) clear();
						else if (signal.aborted) here.leave();
					},
					show: view.show && ((trackIndex, clipIndex) => holds() && attempt(() => view.show?.(trackIndex, clipIndex))),
					hide: view.hide && (() => holds() && attempt(() => view.hide?.())),
					dispose: () => {
						if (holds()) at?.leave();
					},
					setSections: view.setSections && (sections => (holds() && attempt(() => view.setSections?.(sections.map(publicItem) as AreaTool[]))) || [])
				};
			};
			// Our toolbars' calls are unguarded, as whoever applies waiting text reports what the edit refuses
			const made = { ...held(), ...toolbarCalls(view), heldBy: held };
			views.set(view, made);
			return made;
		};
		const button = <Item extends Omit<AreaButton, "id">>(item: Item, id: string): Item & AreaButton => ({
			...item,
			id,
			onClick: logged(payload => item.onClick(payload))
		});
		const lookup = <Api>(other: string): Api => {
			const used = this.installed.get(other);
			if (!used) throw new Error(`Plugin "${name}" needs "${other}", which is not installed`);
			if (!signal.aborted) this.installed.get(name)?.uses.add(other);
			return used.api as Api;
		};
		type Entry = Omit<AreaButton, "id"> | Omit<AreaView, "id"> | Omit<AreaTool, "id"> | Omit<AreaDecoration, "id"> | Omit<AreaCompletion, "id">;
		const areaItem = (area: Area, entry: Entry, id: string): AreaButton | ViewItem | ToolItem | DecorationItem | AreaCompletion => {
			if (area === "completions") {
				const { trigger, tiers, suggest } = entry as AreaCompletion;
				return { id, tiers, trigger, suggest: (query: string) => attempt(() => suggest(query)) ?? [] };
			}
			if (area === "fields") {
				const { paths, tiers, decorate } = entry as AreaDecoration;
				return { id, tiers, paths, decorate: (path: string) => attempt(() => guarded(decorate(path))) ?? null };
			}
			if (area === "properties.tools" || area === "modes" || area === "sections" || area === "canvas.settings") {
				const { label, icon, types, tiers, docked, except } = entry as AreaTool;
				return { id, tiers, label, icon, types, docked, except, view: guarded(entry as AreaView) };
			}
			return isViewArea(area) ? { id, tiers: entry.tiers, view: guarded(entry as AreaView) } : button(entry as AreaButton, id);
		};

		const clearGuides = (): void => edit.getCanvas()?.clearAlignmentGuides();
		let guided: (() => void) | undefined;
		const showing = (area: ShownArea, id: string | null): void => {
			const field = SHOWN[area];
			const said = this.showing[field];
			if (id === null ? said?.by !== signal : signal.aborted) return;
			this.showing[field] = id === null ? undefined : { by: signal, id };
			// A plugin's panel opened since keeps its place
			if (id !== null || edit.editorState.get()[field] === said?.id) edit.editorState.set({ [field]: id });
		};
		whileInstalled(() => () => (Object.keys(SHOWN) as ShownArea[]).forEach(area => showing(area, null)));
		const endFocus = (): void => {
			if (this.focusOwner === signal) edit.blurClip();
		};
		whileInstalled(() => endFocus);
		const sent = async <Result>(action: string, payload: unknown, send: () => Promise<Result>): Promise<Result> => {
			if (action !== "clip.focus") return send();
			// Owned as it lands: a wrapper can refuse it, or hold it while another clip takes the focus or the plugin goes
			const off = edit.getInternalEvents().on(InternalEvent.ClipFocused, () => {
				if (edit.editorState.get().focusedClip === (payload as { clipId?: string } | undefined)?.clipId) this.focusOwner = signal;
			});
			try {
				return await send();
			} finally {
				off();
				if (signal.aborted) endFocus();
			}
		};

		return {
			edit: this.calls,
			signal,
			on: (event, listener) => untilGivenBack(() => edit.events.on(event, logged(listener))),
			registerButton: item => {
				change("canvas.assets", { kind: "add", item: button({ ...item, label: item.tooltip }, `${name}:${item.id}`) });
			},
			unstable_onTransaction: hooks => whileInstalled(() => transactionHooks.add({ plugin: name, hooks })),
			unstable_actions: {
				add: (action, definition) => whileInstalled(() => actions.add(action, definition)),
				wrap: (action, wrapper) => whileInstalled(() => actions.wrap(action, wrapper)),
				bindKey: (key, ...bindings) =>
					whileInstalled(() =>
						actions.bindKey(
							name,
							key,
							bindings.map(binding => (typeof binding === "string" ? { action: binding } : binding))
						)
					),
				bindGesture: (gesture, action) => whileInstalled(() => actions.bindGesture(name, gesture, action)),
				can: (action, payload) => actions.can(action, payload),
				run: (action, payload) => sent(action, payload, () => actions.run(action, payload)),
				attempt: async (action, payload) => {
					const outcome = await sent(action, payload, () => actions.attempt(action, payload));
					if ("refused" in outcome) return outcome.refused;
					const { status, message } = (outcome.returned ?? {}) as Partial<CommandResult>;
					return status === "noop" ? (message ?? "Nothing changed") : undefined;
				}
			},
			unstable_state: {
				get: () => edit.editorState.get(),
				on: listener => untilGivenBack(() => edit.editorState.on(logged(listener)))
			},
			unstable_beginTransaction: () => {
				const transaction = edit.beginTransaction();
				const cancel = undoWith(signal, () => transaction.cancel());
				return {
					...transaction,
					update: (clipId, updates) => {
						const clip = edit.getDocumentClipById(clipId);
						// A plugin can pass on a whole clip it has read, id and all
						const given = stripInternalProperties(updates as Clip);
						if (clip && !ClipSchema.safeParse({ ...stripInternalProperties(clip), ...given }).success) return false;
						return transaction.update(clipId, given);
					},
					commit: () => {
						const committed = transaction.commit();
						// A settled transaction holds the clips it began from, so the signal lets it go
						cancel();
						return committed;
					},
					cancel
				};
			},
			unstable_keyframes: {
				get: (clipId, path) => edit.keyframes.get(clipId, path),
				valueAt: (clipId, path, time) => edit.keyframes.valueAt(clipId, path, time),
				on: listener => untilGivenBack(() => edit.keyframes.on(logged<void>(listener)))
			},
			unstable_areas: {
				add: (area: Area, entry: AreaButton | AreaView | AreaTool | AreaDecoration | AreaCompletion, before?: string) =>
					changeArea(area, { kind: "add", item: areaItem(area, entry, `${name}:${entry.id}`), before }),
				remove: (area, id) => changeArea(area, { kind: "remove", id }),
				move: (area, id, before) => changeArea(area, { kind: "move", id, before }),
				replace: (area: Area, id: string, entry: Entry) => changeArea(area, { kind: "replace", item: areaItem(area, entry, id) }),
				items: <Item extends AreaItem = AreaItem>(area: string, { own = [], type, every }: Parameters<PluginAreas["items"]>[1] = {}): Item[] => {
					if (every) return areas.brought(area).map(publicItem) as Item[];
					const { tier } = edit.editorState.get();
					// `areas.items` keeps ours whatever their tier, so a plugin's item can anchor on one
					return areas
						.items(area, own, tier, type)
						.filter(item => !own.includes(item) || appliesTo(item, tier, type))
						.map(publicItem) as Item[];
				},
				on: listener => untilGivenBack(() => areas.on(logged(listener as (area: string) => void))),
				showing
			},
			unstable_registerPanel: panel => {
				const id = `${name}:${panel.id}`;
				const item: PanelItem = { id, title: panel.title, view: guarded(panel) };
				change("panels", { kind: "add", item });
				const onClick = () => actions.run(edit.editorState.get().panel === id ? "panel.close" : "panel.open", { id });
				change("canvas.assets", { kind: "add", item: button({ label: panel.title, icon: panel.icon, onClick }, id) });
				whileInstalled(() => () => {
					if (edit.editorState.get().panel === id) edit.editorState.set({ panel: null });
				});
			},
			unstable_setLayout: layouts => whileInstalled(() => edit.areas.setLayout(layouts)),
			unstable_getLayout: () => areas.layout(edit.editorState.get().tier ?? "desktop"),
			unstable_claimRoom: (side, px) => {
				// Anything else would leave the stage a size it can't take
				if (!["left", "right", "bottom"].includes(side) || !Number.isFinite(px) || px < 0) {
					throw new RangeError(`Plugin "${name}" can't claim ${px}px on "${side}"`);
				}
				return untilGivenBack(() => edit.roomClaims.add({ side, px }));
			},
			unstable_registerCanvasOverlay: overlay => {
				const safe: PluginCanvasOverlay = {
					mount: layer => attempt(() => overlay.mount?.(layer)),
					draw: untilThrows(() => overlay.draw?.()),
					dispose: () => attempt(() => overlay.dispose?.())
				};
				whileInstalled(() => edit.canvasOverlays.add(safe));
			},
			unstable_registerCanvasTool: tool => {
				const id = `${name}:${tool.id}`;
				whileInstalled(() =>
					edit.canvasTools.add({
						id,
						down: (point, event) => attempt(() => tool.down?.(point, event)),
						move: (point, event) => attempt(() => tool.move?.(point, event)),
						up: (point, event) => attempt(() => tool.up?.(point, event)),
						cancel: () => attempt(() => tool.cancel?.())
					})
				);
				whileInstalled(() => () => {
					if (edit.editorState.get().canvasTool === id) edit.editorState.set({ canvasTool: null });
				});
			},
			unstable_registerClipRenderer: (type, renderer) => {
				whileInstalled(() =>
					edit.clipRenderers.add({
						type,
						render: untilThrows((clip, element) => renderer.render(clip, element)),
						dispose: element => attempt(() => renderer.dispose?.(element)),
						hideLabel: renderer.hideLabel === true
					})
				);
			},
			unstable_registerClipDecoration: decoration => {
				whileInstalled(() =>
					edit.clipDecorations.add({
						render: untilThrows((clip, layer) => decoration.render(clip, layer)),
						dispose: layer => attempt(() => decoration.dispose?.(layer))
					})
				);
			},
			unstable_registerTrackDecoration: decoration => {
				whileInstalled(() =>
					edit.trackDecorations.add({
						render: untilThrows((track, layer) => decoration.render(track, layer)),
						dispose: layer => attempt(() => decoration.dispose?.(layer))
					})
				);
			},
			unstable_registerTrackHeader: header => {
				const { width } = header;
				// Anything else would leave the timeline an origin it can't draw from
				if (!Number.isFinite(width) || width < 0) throw new RangeError(`Plugin "${name}" can't head the tracks at a width of ${width}`);
				whileInstalled(() =>
					edit.trackHeaders.add({
						width,
						render: untilThrows((track, cell) => header.render(track, cell)),
						dispose: cell => attempt(() => header.dispose?.(cell))
					})
				);
			},
			unstable_dragClip: (press, clip) => dragClip(edit, press, clip, signal),
			unstable_whenSettled: () => edit.whenSettled(),
			unstable_getClipRect: clipId => {
				const at = edit.getClipPositionById(clipId);
				const box = at && edit.getClipViewportRect(at.trackIndex, at.clipIndex);
				const canvas = edit.getCanvasElement()?.getBoundingClientRect();
				return box && canvas ? new DOMRect(canvas.left + box.left, canvas.top + box.top, box.width, box.height) : null;
			},
			unstable_getClipFrame: clipId => edit.getClipFrame(clipId),
			unstable_getClipFrames: () =>
				edit.getTracks().flatMap(track =>
					track.flatMap(({ clipId }) => {
						const frame = clipId && edit.getClipFrame(clipId);
						return frame && frame.visible ? [{ ...frame, clipId }] : [];
					})
				),
			unstable_guides: {
				show: (kind, axis, position, bounds) => {
					if (signal.aborted || !Number.isFinite(position)) return;
					// One undo for them all, as a drag shows many
					guided ??= untilGivenBack(() => clearGuides);
					edit.getCanvas()?.showAlignmentGuide(kind, axis, position, bounds);
				},
				clear: clearGuides
			},
			unstable_clipAt: (x, y) => edit.getClipIdAt(x, y),
			unstable_timelineClipAt: (x, y) => {
				// A dragged clip lets presses through, but what is drawn on it can still take them
				const hit = document.elementsFromPoint(x, y).find(under => under.closest<HTMLElement>(".ss-clip")?.style.pointerEvents !== "none");
				const found = hit && edit.zoomTargets.items().map(timeline => timeline.clipAt(hit));
				return found?.find(clipId => clipId !== null) ?? null;
			},
			unstable_setRulerFormat: format => {
				const label = untilThrows((seconds: number, fps: number): string => {
					const made: unknown = format(seconds, fps);
					if (typeof made !== "string") throw new TypeError("A ruler format must return a string");
					return made;
				});
				whileInstalled(() => edit.rulerFormats.add(label));
			},
			unstable_getCanvasElement: () => edit.getCanvasElement(),
			unstable_getFrame: () => edit.getCanvas()?.getFrame() ?? null,
			unstable_onFrame: listener => untilGivenBack(() => edit.getInternalEvents().on(InternalEvent.CanvasFrameChanged, logged<void>(listener))),
			unstable_onCanvas: (event, listener) =>
				untilGivenBack(() => {
					const heard = logged(listener);
					const internal = edit.getInternalEvents();
					return event === "clip:doubleclick"
						? internal.on(InternalEvent.CanvasClipDoubleClicked, ({ player }) => heard({ clipId: player.clipId }))
						: internal.on(InternalEvent.CanvasClicked, ({ clipId }) => {
								if (event === (clipId === null ? "background:click" : "clip:click")) heard({ clipId });
							});
				}),
			unstable_onPinch: listener => {
				const ask = (): PinchTarget | undefined => {
					// A plugin can go while one added later is asked, or as it answers itself
					if (signal.aborted) return undefined;
					let target = attempt(listener) ?? null;
					if (!target) return undefined;
					const settle = (how: "end" | "cancel"): void => {
						const settled = target;
						target = null;
						attempt(() => settled?.[how]());
					};
					// The claim outlives the plugin, so the canvas doesn't zoom under fingers still down
					const cancel = undoWith(signal, () => settle("cancel"));
					const end = (): void => {
						settle("end");
						cancel();
					};
					return target ? { move: untilThrows((landed, now) => target?.move(landed, now)), end, cancel } : undefined;
				};
				return untilGivenBack(() => edit.getInternalEvents().on(InternalEvent.CanvasGestureStarted, ({ claim }) => claim(ask)));
			},
			unstable_thumbnail: (time, options) => edit.captureThumbnail(time, options),
			unstable_getTracks: () => structuredClone(edit.getResolvedEdit().timeline.tracks.map(track => track.clips)),
			unstable_getClipId: (trackIndex, clipIndex) => edit.getClipId(trackIndex, clipIndex),
			unstable_getResolvedClip: clipId => structuredClone(edit.getResolvedClipById(clipId)),
			unstable_getTemplateClip: clipId => edit.getDocument()?.getTemplateClip(clipId) ?? null,
			unstable_getClipStatus: clipId => {
				const at = edit.getClipPositionById(clipId);
				if (!at) return null;
				const generation = edit.getClipGenerationState(clipId);
				const failed = edit.getClipError(at.trackIndex, at.clipIndex);
				return {
					generating: generation?.status === "generating",
					preparing: edit.getClipCaptureProgress(clipId),
					error: generation?.error ?? (failed && formatClipErrorMessage(failed.error, failed.assetType))
				};
			},
			unstable_onClipStatus: listener => {
				const heard = logged(listener);
				const { loadTracker } = edit.assetLoader;
				return untilGivenBack(() => {
					const offs = [...STATUS_EVENTS, InternalEvent.CaptureProgressChanged].map(event => edit.getInternalEvents().on(event, heard));
					loadTracker.on("onAssetLoadInfoUpdated", heard);
					return () => {
						offs.forEach(off => off());
						loadTracker.off("onAssetLoadInfoUpdated", heard);
					};
				});
			},
			unstable_getDuckLevels: clipId =>
				new Promise(resolve => {
					const levels = edit.getDuckLevels();
					const settle = undoWith(signal, () => {
						const measured = signal.aborted ? undefined : levels.levelsFor(clipId);
						resolve(measured ? new Map(measured) : null);
					});
					levels.whenSettled().then(settle);
				}),
			unstable_fonts: {
				metadata: () => structuredClone(edit.getFontMetadata()),
				supportsBold: clipId => edit.supportsBold(clipId),
				on: listener => untilGivenBack(() => edit.getInternalEvents().on(InternalEvent.FontCapabilitiesChanged, logged<void>(listener)))
			},
			unstable_mergeFields: {
				forProperty: (clipId, path) => edit.getMergeFieldForProperty(clipId, path),
				resolve: text => edit.resolveMergeFields(text)
			},
			unstable_registerClipRow: row => {
				// One latch for both calls: a row that throws stops showing, so it takes no room
				const safely = untilThrows((call: () => unknown) => call());
				whileInstalled(() =>
					edit.clipRows.add({
						height: row.height,
						shows: clip => Boolean(safely(() => row.shows?.(clip) ?? true)),
						render: (clip, element) => safely(() => row.render(clip, element)),
						dispose: element => attempt(() => row.dispose?.(element))
					})
				);
			},
			unstable_registerGenerator: generator => whileInstalled(() => edit.registerPluginGenerator(name, generator)),
			unstable_generation: {
				hasGenerator: () => edit.hasAssetGenerator(),
				// By hand, as a host's reactive catalogue leaves proxies here that structuredClone refuses
				models: type =>
					edit.getGenerationModels(type as GenerationAssetType)?.map(model => ({
						...model,
						optionNames: [...model.optionNames],
						options: model.options.map(option => ({ ...option, ...(option.values && { values: [...option.values] }) })),
						unsupported: model.unsupported.map(option => ({ ...option }))
					})),
				status: clipId => {
					// A deleted clip keeps its note until the selection catches up
					const status = edit.getClipPositionById(clipId) ? edit.getGenerationStatus(clipId) : undefined;
					return (
						status && {
							text: status.text,
							pending: status.pending,
							tone: status.tone,
							onActivate: status.onActivate && (() => status.onActivate?.())
						}
					);
				},
				clipState: clipId => {
					const state = edit.getClipPositionById(clipId) ? edit.getClipGenerationState(clipId) : undefined;
					return state && { ...state };
				},
				hasSettings: () => edit.generationSettings !== undefined,
				openSettings: clipId => {
					const { model } = (edit.getResolvedClipById(clipId)?.asset ?? {}) as { model?: unknown };
					if (!edit.generationSettings || typeof model !== "string") return false;
					edit.generationSettings({ clipId, model });
					return true;
				},
				on: listener => {
					const heard = logged((payload: { clipId: string } | void) => listener(payload?.clipId));
					return untilGivenBack(() => {
						const offs = GENERATION_EVENTS.map(event => edit.getInternalEvents().on(event, heard));
						return () => offs.forEach(off => off());
					});
				}
			},
			unstable_plugin: lookup,
			unstable_use: <Api>(plugin: StudioPlugin<Api>): Api => {
				if (signal.aborted) throw new Error(`Plugin "${name}" is removed`);
				if (this.installed.has(plugin.name)) return lookup<Api>(plugin.name);
				this.use(plugin);
				try {
					return lookup<Api>(plugin.name);
				} finally {
					undoWith(signal, () => this.remove(plugin.name));
				}
			},
			unstable_replace: <Api>(other: string, plugin: StudioPlugin<Api>): Api => {
				if (signal.aborted) throw new Error(`Plugin "${name}" is removed`);
				// The held name stays ours, for `use` to park ours behind the stand-in and `remove` to drop it
				if (plugin.name === other) throw new Error(`Plugin "${name}" can't name its stand-in "${other}": give it a name of its own`);
				const held = this.standIns.get(other);
				if (held) throw new Error(`Plugin "${held.kit}" stands in for "${other}"`);
				// Another kit's stand-in goes with its kit, so it doesn't come back
				const theirs = [...this.standIns.values()].some(({ by }) => by === other);
				const standIn: StandIn = { kit: name, by: plugin.name, ours: theirs ? undefined : this.installed.get(other)?.plugin, ready: false };
				const shared = this.shared.get(other);
				// Ahead of the removal, so what asks whether the place is filled never sees it empty
				this.standIns.set(other, standIn);
				this.remove(other);
				// Held out, ours still leaves with the last part of the UI that needs it
				if (shared) this.shared.set(other, shared);
				let api: Api;
				try {
					api = this.use(plugin);
				} catch (error) {
					this.restore(other);
					// With none of ours to put back, nothing else says the place is empty
					this.emit();
					throw error;
				}
				standIn.ready = true;
				const arrived = this.installed.get(plugin.name);
				const heldOut = this.standIns.get(plugin.name)?.ours === plugin;
				// One gone as it arrived takes the kit with it, as it does later. One that another kit holds out is still to come.
				if (arrived || heldOut) this.installed.get(name)?.uses.add(plugin.name);
				else {
					this.remove(name);
					this.restore(other);
				}
				undoWith(signal, () => this.remove(plugin.name));
				return api;
			}
		};
	}
}
