import type { Tween } from "@schemas";
import type { Container } from "pixi.js";

import type { Action, ActionButton, ActionWrapper, Gesture, KeyBinding } from "./actions";
import type { ChangeGroup } from "./change-group";
import { dragClip } from "./clip-drag";
import type { Edit, Transaction } from "./edit-session";
import type { ClipActionPayloads, ClipRules, Live } from "./editing/clip-changes";
import { type Cut, cutsOf } from "./editing/cuts";
import { type ClipDescription, describeClip } from "./editing/describe";
import type { StudioFiles } from "./editing/files";
import type { Filter } from "./editing/look";
import { type MainTrack, mainTrackOf } from "./editing/main-track";
import { MOTIONS, type StudioMotion } from "./editing/motion";
import type { EditorState } from "./editor-state";
import { EditEvent, type EditEventMap, InternalEvent } from "./events/edit-events";
import type { Listener } from "./events/event-emitter";
import { type FontInfo, GOOGLE_FONTS } from "./fonts/google-fonts";
import type { AssetGeneratorHandler, ClipGenerationState } from "./generation/asset-generator";
import type { GenerationStatus, GenerationStatusProvider } from "./generation/generation-status";
import type { GenerationAssetType, GenerationModelCatalogueResponse, GenerationModelDefinition } from "./generation/model-catalogue";
import { Listeners } from "./listeners";
import { type OfferedPanel, offeredPanel, type PluginPanel } from "./panels";
import { Registry } from "./registry";
import { type Clip, ClipSchema, type ResolvedClip } from "./schemas";
import { stripInternalProperties } from "./shared/clip-utils";
import type { InstalledHooks, TransactionHooks } from "./transactions";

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

export type StudioEdit = Readonly<Pick<Edit, (typeof EDIT_CALLS)[number] | (typeof EDIT_VALUES)[number]>>;

function publicCalls(edit: Edit, as: <T>(call: () => T) => T): StudioEdit {
	const calls: Record<string, unknown> = {};
	EDIT_CALLS.forEach(name => {
		const call = (edit[name] as (...args: unknown[]) => unknown).bind(edit);
		calls[name] = (...args: unknown[]) => as(() => call(...args));
	});
	EDIT_VALUES.forEach(name => Object.defineProperty(calls, name, { get: () => edit[name], enumerable: true }));
	return Object.freeze(calls) as StudioEdit;
}

export interface StudioActions {
	add<Payload = void>(name: string, action: Action<Payload>): void;
	wrap<Payload = void>(name: string, wrapper: ActionWrapper<Payload>): void;
	/** With no bindings, the key does nothing. */
	bindKey(key: string, ...bindings: Array<string | KeyBinding>): void;
	/** With no action, the gesture does nothing. */
	bindGesture(gesture: Gesture, action?: string): void;
	can<Payload = void>(name: string, payload?: Payload): string | void;
	/** Resolves to why nothing changed, worded for people: a refusal, as `can` gives it, or what the edit said. Undefined once it has run. */
	run<Payload = void>(name: string, payload?: Payload): Promise<string | undefined>;
	/** Runs each in turn as one undo step. Resolves to why nothing changed, as `run` does: one refusal takes back what came before it. */
	group(steps: readonly { action: string; payload?: unknown }[]): Promise<string | undefined>;
	onTransaction(hooks: TransactionHooks): void;
	/** For the plugin's own drags. Removing the plugin cancels one still open. */
	beginTransaction(): Transaction;
	/** Has an action follow a control, such as a slider. Removing the plugin cancels one still open. */
	live<Name extends keyof ClipActionPayloads>(name: Name): Live<ClipActionPayloads[Name]>;
	/** Every action, ours included, in the order added */
	list(): readonly {
		name: string;
		button?: ActionButton;
		/** One sentence. Left out by a plugin that gives none. */
		description?: string;
		/** The payload, as a JSON Schema. Left out where there is none, or where a plugin gives none. */
		input?: object;
		/** The keys bound to it now, as `bindKey` takes them */
		keys: readonly string[];
	}[];
	/** Hears each action added or removed, until the returned call */
	on(listener: () => void): () => void;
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

export interface PluginTrackRows {
	/**
	 * In pixels, by the asset type of the track's first clip. `default` is for the types we have no height for. A row the user resized keeps its
	 * height. A function runs for every row of its type when the selection or anything in the edit changes, and undefined leaves the row at our height.
	 */
	heights?: Partial<Record<string, TrackHeight>>;
	/** Where the rows sit while they are shorter than the timeline. `"start"` is the top, as by default. */
	align?: "start" | "center";
	/** Whether the user can drag a row's bottom edge to change its height. True by default. */
	resizable?: boolean;
}

export type TrackHeight = number | ((track: { index: number; clips: readonly ResolvedClip[] }) => number | undefined);

export interface StudioEditorState {
	get(): EditorState;
	/** Hears each change until the returned call. */
	on(listener: (state: EditorState) => void): () => void;
}

/** Times are seconds from the clip's start */
export interface StudioKeyframes {
	/** Past a trimmed end too, each with the easing of its curve to the next. Null while the property holds an animation Studio can show but not edit. */
	get(clipId: string, path: string): Array<{ time: number; value: number; easing?: Tween["easing"] }> | null;
	/** Null when the property isn't a number */
	valueAt(clipId: string, path: string, time: number): number | null;
	/** Hears each change to keyframes, a first one waiting outside the edit included, until the returned call */
	on(listener: () => void): () => void;
}

export interface StudioFonts {
	/** Google's fonts, the most used first. A clip names one by its `filename`, once `addFont` has put its `url` in the edit. */
	list(): readonly FontInfo[];
	/** By URL, the fonts of every edit loaded so far, so look up the ones in `getEdit()`. A font added since the load isn't there. */
	metadata(): ReadonlyMap<string, { baseFamilyName: string; weight: number; italic: boolean }>;
	/** Whether the font of a rich text clip has other weights to show. Null for any other clip, and while the clip names no font Studio can find. */
	supportsBold(clipId: string): boolean | null;
	/** Runs once a rich text clip's font is first checked, and after each change that redraws the clip */
	on(listener: () => void): () => void;
}

export interface StudioMergeFields {
	/** The field a property holds, or the first one its text does. Null where `getEdit()` writes no placeholder. */
	forProperty(clipId: string, path: string): string | null;
	/** Puts each field's value in place of its placeholder. One no field answers stays as written. */
	resolve(text: string): string;
}

export interface PluginGenerator {
	generate: AssetGeneratorHandler;
	/** Each entry needs its option schema: those without one are ignored */
	catalogue?: GenerationModelCatalogueResponse;
	/** True for a generator that runs Shotstack's own models: the prompt, model and options then stay in the edit beside the file */
	keepPrompt?: boolean;
	/** A note on the selected clip, such as its price */
	status?: GenerationStatusProvider;
	/** Runs when something calls `openSettings` for a clip */
	onSettings?: (request: { clipId: string; model: string }) => void;
}

/** Registers the edit's generator, reads what it offers and where each clip's generation stands */
export interface StudioGeneration {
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
	/** One per edit. Removing the plugin cancels the generations under way, which fail. */
	register(generator: PluginGenerator): void;
}

export interface Studio {
	readonly edit: StudioEdit;
	/** Aborted when the plugin is removed or the edit is disposed. */
	readonly signal: AbortSignal;
	/** Until the returned call, or the plugin's removal */
	on<K extends keyof EditEventMap>(event: K, listener: Listener<EditEventMap[K]>): () => void;
	readonly state: StudioEditorState;
	readonly fonts: StudioFonts;
	/** Reads a file by its URL, on a clip or not */
	readonly files: StudioFiles;
	/** The motions there are, for a picker to draw from */
	readonly motion: StudioMotion;
	/** Resolves once every asset has loaded and every resized clip has redrawn, those that start while it waits included */
	whenSettled(): Promise<void>;
	/** `whenSettled()`, pictures and exports each call `wait` and hold until it ends or the plugin goes. It can change the edit, but mustn't wait for any of the three. */
	waitFor(wait: () => Promise<unknown>): void;
	readonly actions: StudioActions;
	/** What plugins offer any layout to show */
	readonly panels: {
		add(panel: PluginPanel): void;
		/** In the order added */
		list(): readonly OfferedPanel[];
		/** Hears each panel added or removed, until the returned call */
		on(listener: () => void): () => void;
	};
	readonly plugins: {
		/** What the plugin's `setup` returned, or resolved to once it has. Undefined when it isn't installed. */
		get<Api>(name: string): Api | undefined;
		/** Runs once a plugin's result is ready, and as a plugin goes, until the returned call */
		on(listener: () => void): () => void;
	};
	readonly clips: {
		/** Each track's clips with start and length worked out, the top track first */
		tracks(): ResolvedClip[][];
		/** Null where no track has a picture that counts */
		mainTrack(): MainTrack | null;
		/** Each place where one clip of the main track meets the next */
		cuts(): Cut[];
		/** With start and length worked out and placeholders filled */
		resolved(clipId: string): ResolvedClip | null;
		/** As `getEdit()` writes it, placeholders included */
		template(clipId: string): Clip | null;
		/** What a toolbar shows of the clip, worked out from its fields and its file. A change still being made counts. */
		describe(clipId: string): ClipDescription | null;
		/** Tells our actions what the edit format can't say. The rules set last hold, until their plugin goes. */
		setRules(rules: ClipRules): void;
		/** Drags `clip` in from your own UI. Call it from an item's `pointerdown` listener, and a copy of the item follows the pointer. Dropped on a timeline track, the clip starts under the pointer, and below the last track it gets a track of its own. Dropped on the canvas, it starts at the playhead, on top. */
		drag(press: PointerEvent, clip: Clip): void;
		readonly keyframes: StudioKeyframes;
		readonly mergeFields: StudioMergeFields;
	};
	readonly canvas: {
		addOverlay(overlay: PluginCanvasOverlay): void;
		/** `canvasTool.use` puts it in use as `name:id`. A tool in use takes the canvas's presses from the select tool. */
		addTool(tool: PluginCanvasTool): void;
		/**
		 * Hears a press once the selection has changed, and a double-click after both its clicks. `clip.open` fires the double-click alone, on a clip
		 * that may not be selected. `clipId` is null on the background.
		 */
		on(event: "clip:click" | "clip:doubleclick" | "background:click", listener: (payload: { clipId: string | null }) => void): () => void;
		/** `frame` is the output on screen, and `stage` the container. Null until the canvas loads. */
		bounds(): { frame: Rect; stage: Rect } | null;
		/** `listener` runs when the frame or the stage moves, as on a zoom, a pan or a resize */
		onBounds(listener: () => void): () => void;
		/** The clip a press at a client point on the canvas would land on */
		clipAt(x: number, y: number): string | null;
		/** In client pixels. Null while the clip draws nothing at the playhead. */
		clipRect(clipId: string): DOMRect | null;
		/** Where the clip sits, a change still to be drawn included. Null for a clip that only makes sound. */
		clipFrame(clipId: string): ClipFrame | null;
		/** Draws the edit at `time` as a data URL, with the playhead left where it is. The canvas holds its last frame meanwhile. */
		thumbnail(time: number, options?: { width?: number; format?: "png" | "jpeg" | "webp"; quality?: number }): Promise<string>;
	};
	readonly timeline: {
		/** Takes the timeline blocks of clips whose asset is of `type` over from ours. The renderer installed last wins. */
		addClipRenderer(type: string, renderer: PluginClipRenderer): void;
		/** Draws on every clip's timeline block. Decorations stack, the plugin installed last on top, and a press on one never drags its clip. */
		addClipDecoration(decoration: PluginClipDecoration): void;
		/** Draws on every track's row. Decorations stack, the plugin installed last on top, and a press on one never reaches the timeline. */
		addTrackDecoration(decoration: PluginTrackDecoration): void;
		/** Heads every track with a cell in a column on the left, which holds still as the tracks scroll sideways. Headers stack in the one column, the plugin installed last on top. */
		addTrackHeader(header: PluginTrackHeader): void;
		/** Labels the timeline's ruler, where it shows seconds. Runs for each label as the ruler is drawn, so keep it cheap. The format set last wins. */
		setRulerFormat(format: (seconds: number, fps: number) => string): void;
		/** Sizes and places the timeline's rows. A height set last for a type wins, and what is left out keeps its value. */
		setTrackRows(rows: PluginTrackRows): void;
		/** The clip whose timeline block shows at a client point. Null where something covers the block, and during a drag never the clip dragged. */
		clipAt(x: number, y: number): string | null;
		/** The time under a client point on a timeline's ruler or tracks, in seconds, without snapping. Null anywhere else, and where something covers the timeline. */
		timeAt(x: number, y: number): number | null;
	};
	readonly generation: StudioGeneration;
}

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
	setup(studio: Studio): Api;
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

/** The topmost element at a client point, past a clip being dragged. That clip lets presses through, but what is drawn on it can still take them. */
function hitAt(x: number, y: number): Element | undefined {
	return document.elementsFromPoint(x, y).find(under => under.closest<HTMLElement>(".ss-clip")?.style.pointerEvents !== "none");
}

/** @internal */
export class PluginHost {
	readonly transactionHooks = new Registry<InstalledHooks>();
	readonly waits = new Registry<() => Promise<void>>();
	/** The plugin whose `clip.focus` highlights a clip, as its signal. The edit clears it at every focus and blur. */
	focusOwner: AbortSignal | null = null;
	private readonly panels = new Registry<OfferedPanel>();
	private readonly installed = new Map<string, AbortController>();
	private readonly apis = new Map<string, unknown>();
	private readonly changes = new Listeners();
	private disposed = false;

	constructor(private readonly edit: Edit) {}

	use<Api>(plugin: StudioPlugin<Api>): Api {
		const { name } = plugin;
		if (this.disposed) throw new Error(`Plugin "${name}" cannot be installed: the edit is disposed`);
		if (this.installed.has(name)) throw new Error(`Plugin "${name}" is already installed`);
		const controller = new AbortController();
		this.installed.set(name, controller);
		const ready = <Made>(api: Made): Made => {
			if (this.installed.get(name) === controller) {
				this.apis.set(name, api);
				this.changes.emit();
			}
			return api;
		};
		const undo = (error: unknown): never => {
			// An async setup can fail after the same name has been removed and installed again
			if (this.installed.get(name) === controller) this.installed.delete(name);
			controller.abort();
			throw error;
		};
		try {
			const api = plugin.setup(this.contextFor(name, controller.signal));
			return api instanceof Promise ? (api.then(ready, undo) as Api) : ready(api);
		} catch (error) {
			return undo(error);
		}
	}

	has(name: string): boolean {
		return this.installed.has(name);
	}

	remove(name: string): void {
		const controller = this.installed.get(name);
		if (!controller) return;
		this.installed.delete(name);
		this.apis.delete(name);
		controller.abort();
		this.changes.emit();
	}

	dispose(): void {
		this.disposed = true;
		[...this.installed.keys()].reverse().forEach(name => this.remove(name));
	}

	private contextFor(name: string, signal: AbortSignal): Studio {
		const { edit, transactionHooks, waits, panels } = this;
		const { actions } = edit;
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
					// A step can be what it hears of, and what it changes then is no part of that
					await edit.within(null, () => handler(payload));
				} catch (error) {
					console.error(`[${name}]`, error);
				}
			};
		/** The groups that actions and wrappers of this plugin are running in, one for each run */
		const stepsOf: ChangeGroup[] = [];
		// What one calls through `studio` once it has waited is still part of the step
		const as = <Result>(call: () => Result): Result => edit.within(edit.entered ?? stepsOf.findLast(({ over }) => !over) ?? null, call);
		const inStep = <Payload>(action: Action<Payload>): Action<Payload> => ({
			button: action.button,
			description: action.description,
			input: action.input,
			can: payload => action.can?.(payload),
			run: payload => {
				const group = edit.entered;
				if (!group) return action.run(payload);
				stepsOf.push(group);
				return (async () => action.run(payload))().finally(() => stepsOf.splice(stepsOf.indexOf(group), 1));
			}
		});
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
				// A call made from within this one can have thrown
				broken ||= !made;
				return made?.result;
			};
		};
		const endFocus = (): void => {
			if (this.focusOwner === signal) edit.blurClip();
		};
		whileInstalled(() => endFocus);
		const run = async (action: string, payload: unknown): Promise<string | undefined> => {
			if (action !== "clip.focus") return actions.run(action, payload);
			// Owned as it lands: a wrapper can refuse it, or hold it while another clip takes the focus or the plugin goes
			const off = edit.getInternalEvents().on(InternalEvent.ClipFocused, () => {
				if (edit.editorState.get().focusedClip === (payload as { clipId?: string } | undefined)?.clipId) this.focusOwner = signal;
			});
			try {
				return await actions.run(action, payload);
			} finally {
				off();
				if (signal.aborted) endFocus();
			}
		};

		const beginTransaction = (): Transaction => {
			const transaction = edit.beginTransaction();
			const cancel = undoWith(signal, () => transaction.cancel());
			return {
				...transaction,
				update: (clipId, updates) => {
					const clip = edit.getDocumentClipById(clipId);
					// A plugin can pass on a whole clip it has read, id and all
					const given = stripInternalProperties(updates as Clip);
					if (clip && !edit.check(ClipSchema, { ...stripInternalProperties(clip), ...given }).success) return false;
					return as(() => transaction.update(clipId, given));
				},
				commit: () => {
					const committed = as(() => transaction.commit());
					// A settled transaction holds the clips it began from, so the signal lets it go
					cancel();
					return committed;
				},
				cancel
			};
		};

		return {
			edit: publicCalls(edit, as),
			signal,
			on: (event, listener) => untilGivenBack(() => edit.events.on(event, logged(listener))),
			state: {
				get: () => edit.editorState.get(),
				on: listener => untilGivenBack(() => edit.editorState.on(logged(listener)))
			},
			fonts: {
				list: () => GOOGLE_FONTS.map(font => ({ ...font })),
				metadata: () => structuredClone(edit.getFontMetadata()),
				supportsBold: clipId => edit.supportsBold(clipId),
				on: listener => untilGivenBack(() => edit.getInternalEvents().on(InternalEvent.FontCapabilitiesChanged, logged<void>(listener)))
			},
			files: {
				length: src => edit.files.length(src),
				size: async src => structuredClone(await edit.files.size(src)),
				frame: (src, options) => edit.files.frame(src, options),
				wave: async src => structuredClone(await edit.files.wave(src))
			},
			motion: structuredClone(MOTIONS),
			whenSettled: () => edit.whenSettled(),
			waitFor: wait => {
				// A wait can end on what the plugin hears, and it hears nothing once it has gone
				const gone = new Promise<void>(resolve => {
					signal.addEventListener("abort", () => resolve());
				});
				whileInstalled(() => waits.add(() => Promise.race([logged<void>(wait)(), gone])));
			},
			actions: {
				add: (action, definition) => whileInstalled(() => actions.add(action, inStep(definition))),
				wrap: (action, wrapper) =>
					whileInstalled(() =>
						actions.wrap(action, (given: Parameters<typeof wrapper>[0]) => {
							// It can wait before it runs what it was given
							const resume = edit.resuming();
							return inStep(wrapper({ ...given, run: payload => resume(() => given.run(payload)) }));
						})
					),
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
				run: (action, payload) => as(() => run(action, payload)),
				group: steps => as(() => edit.runGroup(steps)),
				onTransaction: hooks => whileInstalled(() => transactionHooks.add({ plugin: name, hooks })),
				beginTransaction,
				live: action => edit.liveAction(action, beginTransaction),
				list: () => actions.list(),
				on: listener => untilGivenBack(() => actions.on(logged<void>(listener)))
			},
			panels: {
				add: panel =>
					whileInstalled(() => {
						if (panels.items().some(({ plugin, id }) => plugin === name && id === panel.id)) {
							throw new Error(`Plugin "${name}" already has a panel "${panel.id}"`);
						}
						return panels.add(offeredPanel(name, panel, signal));
					}),
				list: () =>
					panels.items().map(panel => ({
						...panel,
						// What a plugin opens goes when that plugin does
						open: (container, options) => untilGivenBack(() => panel.open(container, options))
					})),
				on: listener => untilGivenBack(() => panels.on(logged<void>(listener)))
			},
			plugins: {
				get: <Api>(plugin: string) => this.apis.get(plugin) as Api | undefined,
				on: listener => untilGivenBack(() => this.changes.on(logged<void>(listener)))
			},
			clips: {
				tracks: () => structuredClone(edit.getResolvedEdit().timeline.tracks.map(track => track.clips)),
				mainTrack: () => structuredClone(mainTrackOf(edit)),
				cuts: () => cutsOf(edit),
				resolved: clipId => structuredClone(edit.getResolvedClipById(clipId)),
				template: clipId => edit.getDocument()?.getTemplateClip(clipId) ?? null,
				describe: clipId => describeClip(edit, clipId),
				setRules: rules => {
					const named = untilThrows((filters: readonly Filter[]): number => {
						const count = rules.named ? rules.named(structuredClone(filters)) : 0;
						if (!Number.isInteger(count) || count < 0 || count > filters.length)
							throw new RangeError(`A clip with ${filters.length} filters can't have ${count} in its named look`);
						return count;
					});
					const ignores = untilThrows((clip: ResolvedClip) => rules.ignores?.(structuredClone(clip)));
					const carries = untilThrows(() => rules.carries?.());
					whileInstalled(() =>
						edit.clipRules.add({
							named: filters => named(filters) ?? 0,
							closed: rules.closed,
							ignores: clip => ignores(clip) ?? false,
							carries: () => carries() ?? false
						})
					);
				},
				drag: (press, clip) => dragClip(edit, press, clip, signal),
				keyframes: {
					get: (clipId, path) => edit.keyframes.get(clipId, path),
					valueAt: (clipId, path, time) => edit.keyframes.valueAt(clipId, path, time),
					on: listener => untilGivenBack(() => edit.keyframes.on(logged<void>(listener)))
				},
				mergeFields: {
					forProperty: (clipId, path) => edit.getMergeFieldForProperty(clipId, path),
					resolve: text => edit.resolveMergeFields(text)
				}
			},
			canvas: {
				addOverlay: overlay => {
					const safe: PluginCanvasOverlay = {
						mount: layer => attempt(() => overlay.mount?.(layer)),
						draw: untilThrows(() => overlay.draw?.()),
						dispose: () => attempt(() => overlay.dispose?.())
					};
					whileInstalled(() => edit.canvasOverlays.add(safe));
				},
				addTool: tool => {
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
				on: (event, listener) =>
					untilGivenBack(() => {
						const heard = logged(listener);
						const internal = edit.getInternalEvents();
						return event === "clip:doubleclick"
							? internal.on(InternalEvent.CanvasClipDoubleClicked, ({ player }) => heard({ clipId: player.clipId }))
							: internal.on(InternalEvent.CanvasClicked, ({ clipId }) => {
									if (event === (clipId === null ? "background:click" : "clip:click")) heard({ clipId });
								});
					}),
				bounds: () => edit.getCanvas()?.getFrame() ?? null,
				onBounds: listener => untilGivenBack(() => edit.getInternalEvents().on(InternalEvent.CanvasFrameChanged, logged<void>(listener))),
				clipAt: (x, y) => edit.getClipIdAt(x, y),
				clipRect: clipId => {
					const at = edit.getClipPositionById(clipId);
					const box = at && edit.getClipViewportRect(at.trackIndex, at.clipIndex);
					const canvas = edit.getCanvasElement()?.getBoundingClientRect();
					return box && canvas ? new DOMRect(canvas.left + box.left, canvas.top + box.top, box.width, box.height) : null;
				},
				clipFrame: clipId => edit.getClipFrame(clipId),
				thumbnail: (time, options) => edit.captureThumbnail(time, options)
			},
			timeline: {
				addClipRenderer: (type, renderer) => {
					whileInstalled(() =>
						edit.clipRenderers.add({
							type,
							render: untilThrows((clip, element) => renderer.render(clip, element)),
							dispose: element => attempt(() => renderer.dispose?.(element)),
							hideLabel: renderer.hideLabel === true
						})
					);
				},
				addClipDecoration: decoration => {
					whileInstalled(() =>
						edit.clipDecorations.add({
							render: untilThrows((clip, layer) => decoration.render(clip, layer)),
							dispose: layer => attempt(() => decoration.dispose?.(layer))
						})
					);
				},
				addTrackDecoration: decoration => {
					whileInstalled(() =>
						edit.trackDecorations.add({
							render: untilThrows((track, layer) => decoration.render(track, layer)),
							dispose: layer => attempt(() => decoration.dispose?.(layer))
						})
					);
				},
				addTrackHeader: header => {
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
				setRulerFormat: format => {
					const label = untilThrows((seconds: number, fps: number): string => {
						const made: unknown = format(seconds, fps);
						if (typeof made !== "string") throw new TypeError("A ruler format must return a string");
						return made;
					});
					whileInstalled(() => edit.rulerFormats.add(label));
				},
				setTrackRows: ({ heights = {}, align, resizable }) => {
					const guarded = Object.entries(heights).map(([type, height]) => [
						type,
						typeof height === "function" ? untilThrows((track: Parameters<typeof height>[0]) => height(structuredClone(track))) : height
					]);
					whileInstalled(() => edit.trackRows.add({ heights: Object.fromEntries(guarded), align, resizable }));
				},
				clipAt: (x, y) => {
					const hit = hitAt(x, y);
					const found = hit && edit.zoomTargets.items().map(timeline => timeline.clipAt(hit));
					return found?.find(clipId => clipId !== null) ?? null;
				},
				timeAt: (x, y) => {
					const hit = hitAt(x, y);
					const found = hit && edit.zoomTargets.items().map(timeline => timeline.timeAt(hit, x));
					return found?.find(time => time !== null) ?? null;
				}
			},
			generation: {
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
				},
				register: generator => whileInstalled(() => edit.registerPluginGenerator(name, generator))
			}
		};
	}
}
