/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first -- the mocks must be registered before the modules that use them */

jest.mock("pixi.js", () => ({
	Container: jest.fn().mockImplementation(() => ({ children: [], parent: null, addChild: jest.fn(), removeChild: jest.fn(), destroy: jest.fn() })),
	Sprite: jest.fn(),
	Texture: jest.fn()
}));
jest.mock("../src/components/canvas/players/player", () => ({ Player: jest.fn(), PlayerType: {} }));
jest.mock("../src/components/canvas/shotstack-canvas", () => ({ Canvas: Object.assign(jest.fn(), { CanvasSelector: "[data-shotstack-studio]" }) }));
jest.mock("../src/core/edit-session", () => ({}));

import { Areas } from "../src/core/areas";
import { EditorStateStore } from "../src/core/editor-state";
import { Actions } from "../src/core/actions";
import { addEditActions, DELETE_DISABLED_REASON } from "../src/core/edit-actions";
import { EditEvent, InternalEvent } from "../src/core/events/edit-events";
import { EventEmitter } from "../src/core/events/event-emitter";
import { GOOGLE_FONTS } from "../src/core/fonts/google-fonts";
import { type PluginAreas, type PluginContext, PluginHost, type RoomClaim, type StudioPlugin } from "../src/core/plugins";
import { Registry } from "../src/core/registry";
import { LayoutTierObserver } from "../src/core/ui/layout-tier";
import { UIController } from "../src/core/ui/ui-controller";
import uncalled from "./helpers/uncalled";

const POINTER = "(pointer: coarse)";
const ORIENTATION = "(orientation: landscape)";
// Offsets are fractions of the 1920 px output width, so X reads 192 and 480
const OFFSETS: Record<string, number> = { "clip-0": 0.1, "clip-1": 0.25 };
const MEDIA = ["video", "image", "audio", "image-to-video"];
const TEXT = ["text", "rich-text", "rich-caption"];
const GENERATED = ["svg", "text-to-image", "text-to-speech"];
const ROWS: Record<string, string[]> = {
	video: ["Volume", "Fit", "Animate", "Position", "Timing"],
	image: ["Fit", "Animate", "Position", "Timing"],
	"image-to-video": ["Prompt", "|", "Fit", "Animate", "Position", "Timing"],
	audio: ["Volume", "Fade", "Duck", "Timing"],
	text: ["Edit text", "Style", "Animate", "Position", "Timing"],
	"rich-text": ["Edit text", "Style", "Animate", "Position", "Timing"],
	"rich-caption": ["Style", "Animate", "Source", "Position", "Timing"],
	svg: ["Style", "Animate", "Position", "Timing"],
	"text-to-image": ["Prompt", "|", "Fit", "Animate", "Position", "Timing"],
	"text-to-speech": ["Prompt", "|", "Volume", "Fade", "Timing"],
	html: ["Position", "Timing"]
};
// Audio has no position, and the deprecated types' own prompt fields give way to the generate bar's
const UNREACHABLE: Record<string, string> = {
	audio: "[data-transform-mount]",
	"text-to-image": ".ss-tti-prompt-section",
	"text-to-speech": "[data-transform-mount], .ss-tts-text-btn, .ss-tts-text-popup"
};
const svg = (fill: string, rx: number) =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" rx="${rx}" fill="${fill}"/></svg>`;
// The two clips differ in every value these sections show
const GENERATED_CLIP: Record<string, Record<string, { asset: object; [key: string]: unknown }>> = {
	svg: {
		"clip-0": { asset: { src: svg("#ff0000", 12) }, opacity: 0.5, transition: { in: "fade" } },
		"clip-1": { asset: { src: svg("#00ff00", 4) }, effect: "zoomIn" }
	},
	"text-to-image": {
		"clip-0": { asset: { prompt: "A red fox", width: 1024, height: 768 }, fit: "cover", opacity: 0.5 },
		"clip-1": { asset: { prompt: "A blue whale", width: 512, height: 512 }, fit: "contain" }
	},
	"text-to-speech": {
		"clip-0": { asset: { text: "Hello", voice: "Hala", effect: "fadeIn" } },
		"clip-1": { asset: { text: "World", voice: "Lucia", volume: 0.5 } }
	}
};
// The two clips differ in every value a text section shows, so a section still showing the other clip's fails
const TEXT_ASSET: Record<string, object> = {
	"clip-0": { text: "Hello", src: "alias://interview", font: { family: "Brand Sans", weight: 700, size: 48, color: "#ff0000" } },
	"clip-1": { text: "World", font: { family: "Brand Serif", weight: 300, size: 72, color: "#00ff00" } }
};
const SOURCE = { id: "source", alias: "interview", asset: { type: "video", src: "https://cdn.example/interview.mp4" } };
// The stylesheet hides a locked section with this selector, which jsdom matches but doesn't apply
const LOCKED = ".ss-properties .ss-media-toolbar-btn:disabled + .ss-media-toolbar-popup";
// A generated clip's own bar on the canvas, once the pointer is a mouse
const CANVAS_ASSET_BAR = ":scope > .ss-svg-toolbar.visible, :scope > .ss-tti-toolbar.visible, :scope > .ss-tts-toolbar.visible";

describe("properties sheet", () => {
	let coarse: boolean;
	let rootWidth: number;
	let viewportHeight: number;
	let landscape: boolean;
	let mediaListeners: Map<string, Set<() => void>>;
	let root: HTMLDivElement;
	let observer: LayoutTierObserver;
	let events: EventEmitter;
	let ui: UIController;
	let editorState: EditorStateStore;
	// A new UI over the same edit and canvas
	let remount: () => void;
	let host: PluginHost;
	let roomClaims: Registry<RoomClaim>;
	// How often the docked pane's room changed, which moves the stage
	let paneMoves: number;
	let setOutputSize: jest.Mock;
	let updateClip: jest.Mock;
	let transaction: Record<"update" | "commit" | "cancel", jest.Mock>;
	let output: { width: number; height: number };
	let assetType: string;
	let duck: unknown;
	// What each text clip holds now, which a test changes as an undo or the host would
	let texts: Record<string, object>;
	// What each SVG or generated clip holds now
	let clips: Record<string, { asset?: object; offset?: object }>;
	let sources: { id: string; [key: string]: unknown }[];
	let history: { canUndo: boolean; canRedo: boolean };
	let undo: jest.Mock;
	let redo: jest.Mock;
	let deletable: boolean;
	let deleteClip: jest.Mock;
	// What the host's generator reports for the selected clip
	let generator: boolean;
	let models: object[] | undefined;
	let generation: { status: string; error?: string } | undefined;
	let status: { text: string; pending?: boolean } | undefined;
	let generationSettings: jest.Mock;
	let generateClip: jest.Mock;

	const sheet = () => root.querySelector<HTMLElement>(".ss-properties");
	const launcher = () => root.querySelector<HTMLElement>(".ss-properties-launcher");
	const toolRow = () => root.querySelector<HTMLElement>(".ss-properties-tools")!;
	const tools = () => [...toolRow().querySelectorAll<HTMLButtonElement>(".ss-properties-tool")];
	const tool = (label: string) => tools().find(button => button.textContent === label)!;
	const currentTool = () => tools().find(button => button.getAttribute("aria-current") === "true")?.textContent;
	const rowOf = () => [...toolRow().children].map(child => child.textContent || "|");
	const done = () => sheet()!.querySelector<HTMLButtonElement>(".ss-properties-done")!;
	// The current tool's view in the panel
	const VIEW = ".ss-properties-body > .ss-plugin-tool:not([hidden])";
	/** A bar in the current tool's view, or on the canvas without the panel */
	const shownBar = (bar: string) => sheet()?.querySelector<HTMLElement>(`${VIEW} > ${bar}`) ?? root.querySelector<HTMLElement>(`:scope > ${bar}`);
	const inView = <T extends Element = HTMLElement>(selector: string) => sheet()?.querySelector<T>(`${VIEW} > .visible ${selector}`) ?? null;
	const clipBar = () => shownBar(".ss-clip-toolbar")!;
	const generateBar = () => shownBar(".ss-generate-toolbar")!;
	const inGenerateBar = <T extends HTMLElement = HTMLElement>(selector: string) => generateBar().querySelector<T>(selector)!;
	const xField = () => inView<HTMLInputElement>(".ss-value-field__input")!;
	// Stands in for the canvas, which publishes its tier observer's tier and orientation. A turn resizes the viewport, which the observer hears.
	const publish = () => editorState.set({ tier: observer.tier, orientation: observer.orientation });
	const changed = (media: string) => {
		if (media === ORIENTATION) window.dispatchEvent(new Event("resize"));
		mediaListeners.get(media)?.forEach(listener => listener());
	};
	// The edit writes the selection, ending any held tool, before it tells anyone
	const select = (clipIndex: number) => {
		editorState.set({ selection: [`clip-${clipIndex}`], heldTool: null });
		events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex });
	};
	const doubleTap = () => events.emit(InternalEvent.CanvasClipDoubleClicked, { player: { clipId: "clip" } as never });
	// The strip claims 62px, and a docked pane 296px or more
	const paneRoom = () => roomClaims.items().find(({ px }) => px > 62);
	const docked = () => paneRoom() !== undefined;
	const header = () => sheet()!.querySelector<HTMLElement>(".ss-properties-header")!;
	const title = () => header().querySelector<HTMLElement>(".ss-properties-title")!;
	const actions = () => [...header().querySelectorAll<HTMLButtonElement>(".ss-properties-action")];
	const headerButton = (name: string) => header().querySelector<HTMLButtonElement>(`.ss-properties-action[data-action="${name}"]`)!;
	const canvasSettings = () => sheet()!.querySelector<HTMLElement>(".ss-canvas-settings")!;
	const stripSettings = () =>
		["resolution", "background", "fps"].filter(action => !root.querySelector<HTMLElement>(`.ss-canvas-toolbar [data-action="${action}"]`)!.hidden);
	const turn = (width: number, height: number) => {
		rootWidth = width;
		viewportHeight = height;
		landscape = width > height;
		window.dispatchEvent(new Event("resize"));
		changed(ORIENTATION);
	};
	const modeTab = (scope: Element, mode: string) => scope.querySelector<HTMLButtonElement>(`.ss-toolbar-mode-btn[data-mode="${mode}"]`)!;
	const mediaBar = () => shownBar(".ss-media-toolbar.visible");
	const textBar = () => shownBar(".ss-toolbar.visible");
	const assetBar = () => sheet()?.querySelector<HTMLElement>(`${VIEW} > .visible:not(.ss-clip-toolbar, .ss-generate-toolbar)`) ?? null;
	// What the stylesheet hides, which jsdom matches but doesn't apply
	const HIDDEN = "[hidden], .hidden, [style*='display: none'], .ss-toolbar-mode-toggle, .ss-toolbar-drag-handle, .ss-toolbar-delete-wrap";
	const showing = (el: Element) => !!el.closest(`${VIEW} > .visible`) && !el.closest(HIDDEN);
	/** Whether any of the sheet's controls matching the selector shows */
	const showsAny = (selector: string) => [...(sheet()?.querySelectorAll(selector) ?? [])].some(showing);
	/** The control in the current tool's view, or else in the first of the row's tools whose view holds it, switching to that tool */
	const reach = <T extends Element = HTMLElement>(selector: string): T => {
		tools().some(({ textContent: label }) => {
			if (inView(selector)) return true;
			if (currentTool() !== label) tool(label!).click();
			return false;
		});
		return inView<T>(selector)!;
	};
	// Text typed in the edit tool stays in its field through a switch to another tool
	const textField = () => sheet()!.querySelector<HTMLTextAreaElement>(".ss-properties-body .ss-toolbar.visible [data-text-edit-area]")!;
	/** Each trigger that only labels its section in the panel, with the popup after it. */
	const textSections = () =>
		[...textBar()!.querySelectorAll<HTMLButtonElement>('[data-action$="-toggle"]')].map(label => [label, label.nextElementSibling!] as const);

	function start(options: {
		coarse: boolean;
		width?: number;
		height?: number;
		maxPixels?: number;
		mergeFields?: boolean;
		selection?: string[];
	}): void {
		coarse = options.coarse;
		rootWidth = options.width ?? 390;
		viewportHeight = options.height ?? 844;
		observer = new LayoutTierObserver(root, root);
		roomClaims = new Registry<RoomClaim>();
		paneMoves = 0;
		let pane = paneRoom();
		roomClaims.on(() => {
			if (paneRoom() === pane) return;
			pane = paneRoom();
			paneMoves += 1;
		});
		const canvas = {
			setUIController: jest.fn(),
			getContentBounds: () => ({ left: 100, right: 500, top: 50, bottom: 350 }),
			getLayoutTier: () => observer,
			zoomBy: jest.fn(),
			zoomToFit: jest.fn(),
			overlayContainer: {}
		};
		events = new EventEmitter();
		setOutputSize = jest.fn();
		// The session applies each write to the clip and echoes it back as an edit
		updateClip = jest.fn((_track: number, clipIndex: number, update: { asset?: { font?: object } }) => {
			const id = `clip-${clipIndex}`;
			const { asset } = update;
			if (TEXT.includes(assetType)) texts[id] = { ...texts[id], ...asset, font: { ...(texts[id] as { font?: object }).font, ...asset?.font } };
			if (GENERATED.includes(assetType)) clips[id] = { ...clips[id], ...update, asset: { ...clips[id].asset, ...asset } };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });
		});
		// A history step reaches the bars as an edit named for it
		undo = jest.fn(async () => events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" }));
		redo = jest.fn(async () => events.emit(EditEvent.EditChanged, { source: "redo:setUpdatedClip" }));
		generationSettings = jest.fn();
		generateClip = jest.fn(async () => {});
		// The delete command clears the selection before it removes the clip
		deleteClip = jest.fn(async () => {
			editorState.set({ selection: [], heldTool: null });
			events.emit(EditEvent.SelectionCleared);
		});
		// The open drag's or field's transaction, whose cancel puts back what its first preview found
		let found: typeof clips = {};
		transaction = {
			update: jest.fn((id: string, update: object) => {
				found[id] ??= clips[id];
				if (GENERATED.includes(assetType)) clips[id] = { ...clips[id], ...update };
				return true;
			}),
			commit: jest.fn(async () => ({ status: "success" })),
			cancel: jest.fn(() => Object.assign(clips, found))
		};
		const beginTransaction = jest.fn(() => {
			found = {};
			return transaction;
		});
		output = { width: 1920, height: 1080 };
		const clip = (id: string) => ({
			start: 0,
			length: 4,
			offset: { x: OFFSETS[id], y: 0 },
			...clips[id],
			asset: { type: assetType, src: "https://cdn.example/a.png", duck, ...(TEXT.includes(assetType) ? texts[id] : {}), ...clips[id]?.asset }
		});
		editorState = new EditorStateStore();
		editorState.set({ selection: options.selection ?? [] });
		publish();
		observer.subscribe(publish);
		const ours = ["generation", "canvas-settings", "clip-toolbars", "properties-panel", "panel-dock"];
		const edit = {
			...uncalled(),
			actions: new Actions(),
			editorState,
			events,
			getInternalEvents: () => events,
			areas: new Areas(),
			getOutputSize: () => output,
			getOutputFps: () => 25,
			getTimelineBackground: () => "#000000",
			keyframes: { get: () => [], on: () => () => {} },
			get canUndo() {
				return history.canUndo;
			},
			get canRedo() {
				return history.canRedo;
			},
			undo,
			redo,
			playbackTime: 0,
			setOutputSize,
			setOutputFps: jest.fn(),
			setTimelineBackground: jest.fn(),
			getResolvedClipById: clip,
			getEdit: () => ({ timeline: { tracks: [{ clips: [] }, { clips: sources }] } }),
			getClipById: (id: string) => sources.find(source => source.id === id) ?? clip(id),
			// These clips hold what the sheet shows, which their schema doesn't take
			getDocumentClipById: () => null,
			getClipId: (_track: number, clipIndex: number) => `clip-${clipIndex}`,
			getClipPositionById: (clipId: string) => ({ trackIndex: 0, clipIndex: Number(clipId.replace("clip-", "")) }),
			getClipGenerationState: () => generation,
			getPlayerClip: () => null,
			getClip: () => null,
			// No frame to place a sidebar beside
			getCanvas: () => null,
			getDocument: () => ({ getTemplateClip: clip }),
			getResolvedEdit: () => ({ timeline: { tracks: [] } }),
			getDuckLevels: () => ({ whenSettled: async () => {}, levelsFor: () => undefined }),
			getGenerationModels: () => models,
			getGenerationStatus: () => status,
			generationSettings,
			generateClip,
			resolveMergeFields: (text: string) => text,
			updateClip,
			updateClipTemplate: (track: number, index: number, path: string, text: string) =>
				updateClip(track, index, { asset: { [path.replace("asset.", "")]: text } }),
			resolveClip: jest.fn(),
			beginTransaction,
			isPlaying: false,
			getFontMetadata: () => new Map(),
			addFont: jest.fn(async () => {}),
			pruneUnusedFonts: jest.fn(),
			getMergeFieldForProperty: () => null,
			hasAssetGenerator: () => generator,
			roomClaims,
			// Our canvas settings, toolbars and panels set up. Our other plugins stay out: the merge-fields plugin adds only to the canvas toolbar, which this sheet never holds
			plugins: {
				share: (piece: StudioPlugin) => (ours.includes(piece.name) ? host.share(piece) : () => {}),
				on: () => () => {},
				fills: (name: string) => host.fills(name)
			},
			canDeleteClip: () => deletable,
			deleteClip,
			deleteClipById: deleteClip
		};
		addEditActions(edit as never);
		edit.actions.wrap("clip.template", action => ({ ...action, can: () => undefined }));
		host = new PluginHost(edit as never);
		const create = () =>
			UIController.create(edit as never, canvas as never, {
				selectionHandles: false,
				maxPixels: options.maxPixels,
				mergeFields: options.mergeFields
			});
		ui = create();
		remount = () => {
			ui.dispose();
			ui = create();
		};
	}

	/** Select an image on its Position tool, or with a mouse in clip mode from the asset bar's own tabs. A tool opens the sheet, so Done shuts it again. */
	function selectInClipMode(): void {
		select(0);
		if (!sheet()) {
			modeTab(root.querySelector(".ss-media-toolbar.visible")!, "clip").click();
			return;
		}
		tool("Position").click();
		if (launcher()) done().click();
	}

	/** Select a clip of this type. With a mouse a clip still to generate opens on generate, so take the asset tab, as selectInClipMode does. */
	function selectAsset(type: string, clipIndex = 0): void {
		assetType = type;
		clips = { ...GENERATED_CLIP[type] };
		select(clipIndex);
		if (sheet() || !["image-to-video", "text-to-image", "text-to-speech"].includes(type)) return;
		modeTab(root.querySelector(".ss-generate-toolbar.visible")!, "asset").click();
	}

	beforeEach(() => {
		landscape = false;
		assetType = "image";
		duck = undefined;
		texts = { ...TEXT_ASSET };
		clips = {};
		sources = [SOURCE];
		history = { canUndo: false, canRedo: false };
		deletable = true;
		generator = false;
		models = undefined;
		generation = undefined;
		status = undefined;
		mediaListeners = new Map();
		window.matchMedia = jest.fn(
			(media: string) =>
				({
					media,
					get matches() {
						return media === POINTER ? coarse : media === ORIENTATION && landscape;
					},
					addEventListener: (_: string, listener: () => void) => mediaListeners.set(media, (mediaListeners.get(media) ?? new Set()).add(listener)),
					removeEventListener: (_: string, listener: () => void) => mediaListeners.get(media)?.delete(listener)
				}) as unknown as MediaQueryList
		);
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => viewportHeight });
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		root = document.querySelector<HTMLDivElement>("[data-shotstack-studio]")!;
		root.getBoundingClientRect = () => ({ width: rootWidth, height: 340 }) as DOMRect;
	});

	afterEach(() => {
		ui.dispose();
		observer.dispose();
		document.body.innerHTML = "";
		jest.useRealTimers();
	});

	describe("on a phone", () => {
		it("tells the editor state the open panel and its tool", () => {
			start({ coarse: true });
			select(0);
			tool("Position").click();
			const opened = editorState.get();

			done().click();

			expect([opened.panel, opened.tool, editorState.get().panel]).toEqual(["properties", "clip-toolbars:position", null]);
		});

		it("shows the row for a selected image, and a tool opens the sheet on that tool's sections, titled as the tool", () => {
			start({ coarse: true });
			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);

			select(0);
			expect([launcher()?.hidden, sheet()?.hidden, toolRow().getAttribute("role"), toolRow().getAttribute("aria-label")]).toEqual([
				false,
				true,
				"group",
				"Properties"
			]);
			expect(tools().map(button => [button.type, button.querySelector("svg")?.getAttribute("aria-hidden")])).toEqual(
				rowOf().map(() => ["button", "true"])
			);

			tool("Position").click();

			expect(sheet()?.hidden).toBe(false);
			expect([showing(xField()), showsAny('[data-action="fit"]')]).toEqual([true, false]);
			expect([sheet()?.getAttribute("role"), sheet()?.getAttribute("aria-label"), title().textContent, currentTool()]).toEqual([
				"region",
				"Position",
				"Position",
				"Position"
			]);
			expect(document.activeElement).toBe(sheet());
		});

		it.each(Object.entries(ROWS))("shows %s's tools in order", (type, row) => {
			start({ coarse: true });
			selectAsset(type);

			expect(rowOf()).toEqual(row);
		});

		it.each(["video", "image", "audio", "text"])("puts Prompt first on %s, set apart, only once a generator that can fill it connects", type => {
			start({ coarse: true });
			selectAsset(type);
			expect(rowOf()).toEqual(ROWS[type]);

			generator = true;
			events.emit(InternalEvent.AssetGeneratorChanged);

			expect(rowOf()).toEqual(type === "text" ? ROWS[type] : ["Prompt", "|", ...ROWS[type]]);
		});

		it("shows only the tapped tool's sections, Timing holding a video's start, length and speed", () => {
			start({ coarse: true });
			selectAsset("video");

			tool("Timing").click();

			const clipSections = [...clipBar().querySelectorAll(".ss-clip-toolbar-section")]
				.filter(showing)
				.map(section => Object.keys((section as HTMLElement).dataset).filter(key => key !== "tool"));
			expect(clipSections).toEqual([["startMount"], ["lengthMount"]]);
			expect([...mediaBar()!.querySelectorAll<HTMLElement>("[data-action]")].filter(showing).map(button => button.dataset["action"])).toEqual([
				"speed"
			]);
			expect([title().textContent, sheet()?.getAttribute("aria-label"), currentTool()]).toEqual(["Timing", "Timing", "Timing"]);
		});

		it("switches the sections in place on another tool, the sheet open and focus on that tool", () => {
			start({ coarse: true });
			selectAsset("video");
			tool("Volume").click();
			mediaBar()!.querySelector<HTMLInputElement>("[data-volume-slider]")!.focus();

			tool("Fit").click();

			expect([sheet()?.hidden, title().textContent, currentTool(), document.activeElement]).toEqual([false, "Fit", "Fit", tool("Fit")]);
			expect([showsAny('[data-action="fit"]'), showsAny('[data-action="volume"]')]).toEqual([true, false]);
		});

		it.each([
			["the current tool", () => tool("Fit").click()],
			["Done", () => done().click()],
			["Esc", () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))]
		])("closes on %s, handing focus back to the tool, which opens it again", (_, close) => {
			start({ coarse: true });
			select(0);
			tool("Fit").click();

			close();

			expect([sheet()?.hidden, currentTool(), document.activeElement]).toEqual([true, undefined, tool("Fit")]);
			tool("Fit").click();
			expect([sheet()?.hidden, currentTool()]).toEqual([false, "Fit"]);
		});

		it.each(["text", "rich-text"])("keeps %s typed in the field through a tool switch, saving it once the wait ends", type => {
			jest.useFakeTimers();
			start({ coarse: true });
			selectAsset(type);
			tool("Edit text").click();
			textField().value = "Hello there";
			textField().dispatchEvent(new Event("input"));

			tool("Style").click();

			expect(textField().value).toBe("Hello there");
			jest.runOnlyPendingTimers();
			expect(updateClip).toHaveBeenLastCalledWith(0, 0, expect.objectContaining({ asset: expect.objectContaining({ text: "Hello there" }) }));
		});

		it("keeps the tool across a selection while the new row has it, and otherwise opens the default without forgetting it", () => {
			start({ coarse: true });
			selectAsset("video");
			tool("Volume").click();

			selectAsset("image", 1);
			expect([sheet()?.hidden, currentTool()]).toEqual([false, "Fit"]);

			selectAsset("video");
			expect(currentTool()).toBe("Volume");
		});

		it("closes with Esc, but not on the Esc a field takes to revert its value", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();

			xField().focus();
			xField().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			expect(sheet()?.hidden).toBe(false);

			document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			expect(sheet()?.hidden).toBe(true);
		});

		it("stays open on another clip, showing that clip's values", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			expect(xField().value).toBe("192");

			select(1);

			expect(sheet()?.hidden).toBe(false);
			expect(xField().value).toBe("480");
		});

		it("closes when the clip is deselected", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();

			events.emit(EditEvent.SelectionCleared);

			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);
		});

		it("deletes the selected clip from the header's Delete, which closes the sheet, leaving no stale content", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();

			headerButton("delete").click();

			expect(deleteClip).toHaveBeenCalledWith("clip-0");
			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);
			expect(root.querySelector(".ss-clip-toolbar.visible")).toBeNull();
		});

		it("dims Delete for the only clip, giving a screen reader the reason, following a new selection, and deletes nothing", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			expect([headerButton("delete").getAttribute("aria-disabled"), headerButton("delete").hasAttribute("aria-describedby")]).toEqual([
				"false",
				false
			]);

			// A new selection changes nothing in the edit, so no edit event follows it
			deletable = false;
			select(1);

			const reason = document.getElementById(headerButton("delete").getAttribute("aria-describedby")!);
			expect([headerButton("delete").getAttribute("aria-disabled"), reason?.textContent, reason?.hidden]).toEqual([
				"true",
				DELETE_DISABLED_REASON,
				true
			]);
			headerButton("delete").click();
			expect(deleteClip).not.toHaveBeenCalled();
			expect(sheet()?.hidden).toBe(false);
		});

		it("puts Undo, Redo and Delete between the sheet's title and Done, each named by its label", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();

			expect([...header().children].map(child => child.className)).toEqual(["ss-properties-title", "ss-properties-actions", "ss-properties-done"]);
			expect(actions().map(button => [button.type, button.textContent, button.querySelector("svg")?.getAttribute("aria-hidden")])).toEqual([
				["button", "Undo", "true"],
				["button", "Redo", "true"],
				["button", "Delete", "true"]
			]);
		});

		it("dims Undo and Redo while there is nothing to undo or redo, following each edit, and a dimmed tap does nothing", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			const dimmed = () => [headerButton("undo"), headerButton("redo")].map(button => [button.getAttribute("aria-disabled"), button.disabled]);
			expect(dimmed()).toEqual([
				["true", false],
				["true", false]
			]);
			headerButton("undo").click();
			headerButton("redo").click();
			expect([undo.mock.calls.length, redo.mock.calls.length]).toEqual([0, 0]);

			history = { canUndo: true, canRedo: false };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });

			expect(dimmed()).toEqual([
				["false", false],
				["true", false]
			]);
		});

		it("runs the edit's undo and redo from the header without taking focus from the text field, which refills from each", () => {
			start({ coarse: true });
			selectAsset("text");
			tool("Edit text").click();
			history = { canUndo: true, canRedo: true };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });
			textField().focus();
			// Android focuses a tapped button in its compatibility mousedown's default action, which drops the keyboard; jsdom has no default action, so the tap plays it
			const tap = (name: string, text: string) => {
				texts["clip-0"] = { ...TEXT_ASSET["clip-0"], text };
				const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
				if (headerButton(name).dispatchEvent(down)) headerButton(name).focus();
				headerButton(name).click();
			};

			tap("undo", "Hi");
			expect([undo.mock.calls.length, document.activeElement, textField().value]).toEqual([1, textField(), "Hi"]);

			tap("redo", "Hello");
			expect([redo.mock.calls.length, document.activeElement, textField().value]).toEqual([1, textField(), "Hello"]);
		});

		it("drops X's typed text when the header's Undo lands, so leaving the field records nothing and Redo stays", () => {
			start({ coarse: true });
			// A commit lands in the clip and, as a new history step, clears Redo
			transaction.update.mockImplementation((id: string, update: object) => {
				clips[id] = { ...clips[id], ...update };
				return true;
			});
			transaction.commit.mockImplementation(async () => {
				history = { canUndo: true, canRedo: false };
				events.emit(EditEvent.EditChanged, { source: "commit:setUpdatedClip" });
			});
			selectInClipMode();
			tool("Position").click();
			history = { canUndo: true, canRedo: false };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });
			xField().focus();
			xField().value = "120";
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });
			expect(xField().value).toBe("120");

			// The undo moves the clip back to 480 px
			clips["clip-0"] = { offset: { x: 0.25, y: 0 } };
			history = { canUndo: false, canRedo: true };
			headerButton("undo").click();
			expect([document.activeElement, xField().value]).toEqual([xField(), "480"]);

			xField().blur();
			expect([
				transaction.update.mock.calls,
				transaction.commit.mock.calls,
				xField().value,
				headerButton("redo").getAttribute("aria-disabled")
			]).toEqual([[], [], "480", "false"]);
		});

		it("keeps the sheet open when the edit refuses the delete", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			deleteClip.mockImplementationOnce(async () => ({ status: "noop", message: "Can't delete" }));

			headerButton("delete").click();

			expect(deleteClip).toHaveBeenCalledWith("clip-0");
			expect([sheet()?.hidden, headerButton("delete").hidden]).toEqual([false, false]);
		});

		it("stops following the edit once disposed", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			const undoButton = headerButton("undo");

			ui.dispose();
			history = { canUndo: true, canRedo: true };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });

			expect(undoButton.getAttribute("aria-disabled")).toBe("true");
		});

		it.each(["text", "rich-text"])(
			"opens Edit text on a double tap on the %s, even from Style, its text field taking focus with the clip's text",
			type => {
				start({ coarse: true });
				selectAsset(type);
				tool("Style").click();
				done().click();

				doubleTap();

				expect([sheet()?.hidden, title().textContent, showing(textField())]).toEqual([false, "Edit text", true]);
				expect([document.activeElement, textField().value]).toEqual([textField(), "Hello"]);
			}
		);

		it.each([
			["image", "Fit"],
			["audio", "Volume"],
			["svg", "Style"],
			["html", "Position"]
		])("opens the %s's first own tool on a double tap, even from Timing", (type, first) => {
			start({ coarse: true });
			selectAsset(type);
			tool("Timing").click();
			done().click();

			doubleTap();

			expect([sheet()?.hidden, title().textContent, currentTool(), document.activeElement]).toEqual([false, first, first, sheet()]);
		});

		it.each([
			["an image with a prompt", "image", { "clip-1": { asset: { prompt: "A red fox" } } }, "Prompt"],
			["a text clip", "text", {}, "Edit text"]
		])("keeps a double tap on %s to that selection, so the next video opens on the tool picked last", (_, type, clipsOf, target) => {
			generator = true;
			start({ coarse: true });
			selectAsset("video");
			tool("Timing").click();
			done().click();
			assetType = type;
			clips = { ...clipsOf };
			select(1);

			doubleTap();
			expect(title().textContent).toBe(target);

			selectAsset("video");
			expect(currentTool()).toBe("Timing");
		});

		it.each([
			["an image with a prompt", "image", { "clip-0": { asset: { prompt: "A red fox" } } }, "Prompt"],
			["an image without one", "image", {}, "Fit"],
			["a text to image clip", "text-to-image", GENERATED_CLIP["text-to-image"], "Prompt"],
			["a text to speech clip", "text-to-speech", GENERATED_CLIP["text-to-speech"], "Prompt"],
			["a text to speech clip with no text", "text-to-speech", { "clip-0": { asset: { text: " " } } }, "Volume"]
		])("opens %s on %s on a double tap with a generator connected", (_, type, clipsOf, expected) => {
			generator = true;
			start({ coarse: true });
			assetType = type;
			clips = { ...clipsOf };
			select(0);
			tool("Timing").click();
			done().click();

			doubleTap();

			expect([sheet()?.hidden, title().textContent]).toEqual([false, expected]);
		});

		it.each([...MEDIA, ...TEXT, ...GENERATED, "html"].flatMap(type => [false, true].map(mergeFields => [type, mergeFields] as const)))(
			"shows each control the %s's bars hold on the canvas under exactly one of its tools with merge fields %s",
			(type, mergeFields) => {
				generator = true;
				start({ coarse: true, mergeFields });
				selectAsset(type);
				tools()[0].click();
				const BAR = ":is(.ss-clip-toolbar, .ss-generate-toolbar, .ss-media-toolbar, .ss-toolbar, .ss-tti-toolbar, .ss-tts-toolbar)";
				const CONTROL = ":is(button, input, textarea)";
				const data = (el: Element) => [...el.attributes].filter(({ name }) => name.startsWith("data-")).map(({ name, value }) => `${name}=${value}`);
				// Each view builds its own bars, so a control is known by its bar and the data on it and on the sections round it
				const within = (el: Element): string =>
					el.matches(`.ss-plugin-tool > ${BAR}, [data-shotstack-studio] > ${BAR}`)
						? [...el.classList].filter(name => name !== "visible").join(".")
						: [within(el.parentElement!), ...data(el)].join(" ");
				const key = (control: Element) => `${within(control)} ${control.tagName}`;
				const shownUnder = new Map<string, Set<string>>();
				tools().forEach(({ textContent: label }) => {
					if (currentTool() !== label) tool(label!).click();
					[...sheet()!.querySelectorAll(`${VIEW} ${CONTROL}`)]
						.filter(showing)
						.forEach(control => shownUnder.set(key(control), (shownUnder.get(key(control)) ?? new Set()).add(label!)));
				});

				// The canvas's bars hold every section, so each control a mode shows there is one the tools must cover
				coarse = false;
				changed(POINTER);
				// The duck popup fills its options as it opens
				if (type === "audio") root.querySelector<HTMLButtonElement>(':scope > .ss-media-toolbar.visible [data-action="duck"]')!.click();
				const onCanvas = new Map<string, boolean>();
				// The clip bar's tabs pick each mode, as an HTML clip has no bar of its own and a text-to-image bar has no tabs
				["asset", "clip", "generate"].forEach(mode => {
					modeTab(root.querySelector(":scope > .ss-clip-toolbar")!, mode).click();
					[...root.querySelectorAll(`:scope > ${BAR}.visible ${CONTROL}`)]
						.filter(control => !control.closest(HIDDEN))
						.forEach(control => onCanvas.set(key(control), !!UNREACHABLE[type] && !!control.closest(UNREACHABLE[type])));
				});

				expect(onCanvas.size).toBeGreaterThan(0);
				expect(
					[...new Set([...onCanvas.keys(), ...shownUnder.keys()])]
						.map(control => ({ control, unreachable: onCanvas.get(control), tools: [...(shownUnder.get(control) ?? [])] }))
						.filter(({ unreachable, tools: shown }) => shown.length !== (unreachable ? 0 : 1))
				).toEqual([]);
			}
		);

		const mousedown = () => {
			const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
			root.querySelector("canvas")!.dispatchEvent(event);
			return event.defaultPrevented;
		};

		it.each(["dblclick", "pointerdown", "keydown"])(
			"keeps the text field's focus through the double tap's mousedown, its click pressing nothing under the sheet, until a %s",
			type => {
				start({ coarse: true });
				selectAsset("text");

				doubleTap();
				expect(mousedown()).toBe(true);
				done().click();
				expect([sheet()?.hidden, document.activeElement]).toEqual([false, textField()]);
				expect(mousedown()).toBe(true);

				document.body.dispatchEvent(new Event(type, { bubbles: true }));
				expect(mousedown()).toBe(false);
				done().click();
				expect(sheet()?.hidden).toBe(true);
			}
		);

		it("swallows the double tap's dblclick, so a timing field under the finger doesn't start editing", () => {
			start({ coarse: true });
			selectAsset("html");
			const heard = jest.fn();
			clipBar().addEventListener("dblclick", heard);

			doubleTap();
			clipBar().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
			expect(heard).not.toHaveBeenCalled();

			clipBar().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
			expect(heard).toHaveBeenCalledTimes(1);
		});

		it("cancels the double tap's click, so a checkbox under the finger doesn't toggle", () => {
			start({ coarse: true });
			selectAsset("image");
			const box = root.appendChild(Object.assign(document.createElement("input"), { type: "checkbox" }));

			doubleTap();
			box.click();

			expect(box.checked).toBe(false);
		});

		it("keeps one guard at a time, so dispose drops the guard of every double tap", () => {
			start({ coarse: true });
			selectAsset("image");

			doubleTap();
			doubleTap();
			ui.dispose();

			expect(mousedown()).toBe(false);
		});

		it.each(TEXT)(
			"takes each %s section's label out of the tab order and the accessibility tree in the sheet, naming the section for it, and drops all of it with a mouse",
			type => {
				start({ coarse: true });
				selectAsset(type);
				const labelled = tools().flatMap(({ textContent: label }) => {
					if (currentTool() !== label) tool(label!).click();
					return textBar() ? textSections() : [];
				});
				expect(labelled.length).toBeGreaterThan(0);
				expect(
					labelled.filter(
						([label, popup]) =>
							label.getAttribute("tabindex") !== "-1" ||
							label.getAttribute("aria-hidden") !== "true" ||
							popup.getAttribute("role") !== "group" ||
							popup.getAttribute("aria-label") !== label.title
					)
				).toEqual([]);

				coarse = false;
				changed(POINTER);

				const named = ["tabindex", "aria-hidden", "role", "aria-label"];
				const unlabelled = textSections();
				expect(unlabelled.length).toBeGreaterThan(0);
				expect(unlabelled.flat().filter(el => named.some(name => el.hasAttribute(name)))).toEqual([]);
			}
		);

		it("takes each section's label out of the tab order and the accessibility tree in the sheet, and gives both back with a mouse", () => {
			start({ coarse: true });
			selectAsset("video");
			const labels = () => [...root.querySelectorAll<HTMLButtonElement>(".ss-media-toolbar.visible .ss-media-toolbar-btn")];
			expect(labels().length).toBeGreaterThan(0);
			expect(labels().every(label => label.getAttribute("tabindex") === "-1" && label.getAttribute("aria-hidden") === "true")).toBe(true);

			coarse = false;
			changed(POINTER);

			expect(labels().length).toBeGreaterThan(0);
			expect(labels().some(label => label.hasAttribute("tabindex") || label.hasAttribute("aria-hidden"))).toBe(false);
		});

		it("makes each section a group named for what it controls in the sheet, never for its value, and drops both with a mouse", () => {
			start({ coarse: true });
			const sections = () =>
				[...(mediaBar()?.querySelectorAll<HTMLElement>(".ss-media-toolbar-popup") ?? [])].map(popup => [
					popup.dataset["popup"],
					popup.getAttribute("role"),
					popup.getAttribute("aria-label")
				]);
			const named = new Map<unknown, unknown[]>();
			["video", "audio"].forEach(type => {
				selectAsset(type);
				tools().forEach(({ textContent: label }) => {
					if (currentTool() !== label) tool(label!).click();
					sections().forEach(section => named.set(section[0], section));
				});
			});
			expect([...named.values()]).toEqual([
				["volume", "group", "Volume"],
				["fit", "group", "Fit"],
				["opacity", "group", "Opacity"],
				["transition", "group", "Transition"],
				["effect", "group", "Effect"],
				["speed", "group", "Speed"],
				["audio-fade", "group", "Fade"],
				["duck", "group", "Duck"]
			]);

			coarse = false;
			changed(POINTER);

			expect(sections()).toHaveLength(8);
			expect(sections().filter(([, role, name]) => role !== null || name !== null)).toEqual([]);
		});

		it("marks the current fit for a screen reader in the sheet, whose label showing it is hidden, and drops the mark with a mouse", () => {
			start({ coarse: true });
			selectAsset("video");
			tool("Fit").click();
			const marked = () =>
				[...root.querySelectorAll<HTMLElement>(".ss-media-toolbar [aria-current]")].map(item => [
					item.dataset["fit"],
					item.getAttribute("aria-current")
				]);
			expect(marked()).toEqual([["crop", "true"]]);

			coarse = false;
			changed(POINTER);

			expect(marked()).toEqual([]);
		});

		it("rebuilds an audio clip's duck list on an edit but not on a seek, which a scrub sends every frame, even with the sheet closed", () => {
			sources = [];
			start({ coarse: true });
			selectAsset("audio");
			tool("Duck").click();
			done().click();
			const list = () => root.querySelector(".ss-properties-body .ss-media-toolbar.visible .ss-duck-empty");
			const shown = list();
			expect([sheet()?.hidden, shown?.textContent]).toEqual([true, "No other audio or video clips"]);

			events.emit(EditEvent.PlaybackPause);
			expect(list()).toBe(shown);

			events.emit(EditEvent.EditChanged, { source: "test" });
			expect(list()).not.toBe(shown);
			expect(list()?.textContent).toBe("No other audio or video clips");
		});

		it("shows the mode's bar on the canvas with all its sections when the pointer becomes a mouse, whatever tool the sheet had open", () => {
			generator = true;
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			expect(showsAny('[data-action="fit"]')).toBe(false);

			coarse = false;
			changed(POINTER);

			expect([sheet(), launcher(), clipBar().classList.contains("visible")]).toEqual([null, null, false]);
			const bar = root.querySelector(":scope > .ss-media-toolbar.visible");
			expect(
				["fit", "transition", "effect"].map(action => {
					const control = bar?.querySelector(`[data-action="${action}"]`);
					return !!control && !control.closest(HIDDEN);
				})
			).toEqual([true, true, true]);
			const bars = [...root.querySelectorAll(":scope > .ss-clip-toolbar, :scope > .ss-media-toolbar, :scope > .ss-generate-toolbar")];
			expect(bars.filter(each => each.classList.contains("visible")).length).toBe(1);
		});

		it("stays open with the bar in place when the phone turns", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			const bar = clipBar();

			landscape = true;
			changed(ORIENTATION);

			expect(sheet()?.hidden).toBe(false);
			expect(clipBar()).toBe(bar);
			expect(bar.closest(".ss-properties-body")).not.toBeNull();
		});

		it("docks the same sheet to the side when the phone turns and back to the bottom, while a field keeps its focus", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			const pane = sheet();
			xField().focus();
			expect([pane?.dataset["position"], docked()]).toEqual(["bottom", false]);

			turn(844, 390);

			expect(sheet()).toBe(pane);
			expect([pane?.dataset["position"], pane?.hidden, docked()]).toEqual(["side", false, true]);
			expect(document.activeElement).toBe(xField());

			turn(390, 844);

			expect(sheet()).toBe(pane);
			expect([pane?.dataset["position"], pane?.hidden, docked()]).toEqual(["bottom", false, false]);
			expect(document.activeElement).toBe(xField());
		});

		// Typing holds the tier's short-height verdict, so an 844 px phone reads as touch-wide until the field lets go
		it("settles a phone turned mid-edit back into the compact sheet once the field loses focus", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			xField().focus();
			turn(844, 390);

			expect(root.dataset["ssTier"]).toBe("touch-wide");
			expect(done().hidden).toBe(true);

			xField().blur();

			expect(root.dataset["ssTier"]).toBe("compact");
			expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), done().hidden]).toEqual(["side", false, true, false]);
			expect([toolRow().parentElement, currentTool()]).toEqual([launcher(), "Position"]);
		});

		it("docks a compact sheet to the side when a small phone turns mid-edit, keeping the field's focus", () => {
			start({ coarse: true, width: 320, height: 568 });
			selectInClipMode();
			tool("Position").click();
			const pane = sheet();
			xField().focus();

			turn(568, 320);

			expect(root.dataset["ssTier"]).toBe("compact");
			expect(sheet()).toBe(pane);
			expect([pane?.dataset["position"], pane?.hidden, docked(), done().hidden]).toEqual(["side", false, true, false]);
			expect(launcher()).not.toBeNull();
			expect(document.activeElement).toBe(xField());

			turn(320, 568);

			expect(sheet()).toBe(pane);
			expect([pane?.dataset["position"], pane?.hidden, docked()]).toEqual(["bottom", false, false]);
			expect(document.activeElement).toBe(xField());
		});

		it("keeps the sheet at the bottom when a keyboard leaves the viewport wider than tall, because the width is unchanged", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			xField().focus();

			turn(390, 380);

			expect([sheet()?.dataset["position"], docked()]).toEqual(["bottom", false]);
			expect(document.activeElement).toBe(xField());
		});

		it("docks the open sheet to the side on a landscape phone, and closing it gives the stage back", () => {
			landscape = true;
			start({ coarse: true, width: 844, height: 390 });
			selectInClipMode();
			expect([launcher()?.hidden, sheet()?.hidden, sheet()?.dataset["position"]]).toEqual([false, true, "side"]);

			tool("Position").click();
			expect([sheet()?.hidden, docked(), document.activeElement]).toEqual([false, true, sheet()]);

			done().click();
			expect([sheet()?.hidden, docked()]).toEqual([true, false]);
		});

		it("becomes the docked pane when unfolded mid-edit, keeping the field's focus and the bar in place", () => {
			start({ coarse: true });
			selectInClipMode();
			tool("Position").click();
			xField().focus();

			turn(820, 1180);

			expect(root.dataset["ssTier"]).toBe("touch-wide");
			expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), launcher()]).toEqual(["side", false, true, null]);
			expect([toolRow().parentElement, currentTool()]).toEqual([header(), "Position"]);
			expect(document.activeElement).toBe(xField());

			xField().blur();

			expect(clipBar().closest(".ss-properties-body")).not.toBeNull();
			expect(sheet()?.hidden).toBe(false);
		});

		it("leaves nothing behind once disposed", () => {
			start({ coarse: true });

			ui.dispose();

			expect(root.querySelector(".ss-properties, .ss-properties-launcher")).toBeNull();
		});

		it.each([
			[
				"a remount",
				() => {
					start({ coarse: true });
					select(0);
					remount();
				}
			],
			[
				"a selection made with no UI",
				() => {
					start({ coarse: true, selection: ["clip-0"] });
				}
			]
		])("shows the selected clip's tools after %s, and a double tap opens them", (_, mount) => {
			mount();
			expect([launcher()?.hidden, rowOf()]).toEqual([false, ROWS["image"]]);

			doubleTap();

			expect([sheet()?.hidden, title().textContent, currentTool()]).toEqual([false, "Fit", "Fit"]);
		});
	});

	describe("on a tablet", () => {
		it("puts the tool row above the title and actions, keeping Undo and Redo while nothing is selected and Delete only while a clip is", () => {
			start({ coarse: true, width: 1180, height: 820 });
			const shown = () => actions().map(button => !button.hidden);
			expect([title().textContent, shown()]).toEqual(["Canvas settings", [true, true, false]]);

			selectInClipMode();
			expect([...header().children].map(child => child.classList[0])).toEqual([
				"ss-properties-tools",
				"ss-properties-title",
				"ss-properties-actions",
				"ss-properties-done"
			]);
			expect(shown()).toEqual([true, true, true]);

			events.emit(EditEvent.SelectionCleared);
			expect(shown()).toEqual([true, true, false]);
		});

		it("hands focus from a focused Delete to Undo as the selection clears, so it isn't lost", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectInClipMode();
			headerButton("delete").focus();

			headerButton("delete").click();

			expect(document.activeElement).toBe(headerButton("undo"));
		});

		it.each([
			[1180, 820],
			[820, 1180]
		])(
			"docks the pane at %i px wide while a clip is selected, the tool row in its header, its tool always marked, and no launcher",
			(width, height) => {
				start({ coarse: true, width, height });
				select(0);

				expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), launcher()]).toEqual(["side", false, true, null]);
				expect([toolRow().parentElement, toolRow().hidden, currentTool(), title().textContent, title().hidden, done().hidden]).toEqual([
					header(),
					false,
					"Fit",
					"Fit",
					false,
					true
				]);
				expect(document.activeElement).toBe(document.body);

				tool("Position").click();
				expect([sheet()?.hidden, currentTool(), showing(xField())]).toEqual([false, "Position", true]);
				tool("Position").click();
				expect([sheet()?.hidden, currentTool()]).toEqual([false, "Position"]);
			}
		);

		it("shows the edit's size, background and frame rate in the docked pane while nothing is selected, titled in place of the tools", () => {
			start({ coarse: true, width: 1180, height: 820 });

			expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), canvasSettings().hidden]).toEqual(["side", false, true, false]);
			expect([...canvasSettings().querySelectorAll<HTMLInputElement>("input:checked")].map(input => input.value)).toEqual([
				"1920x1080",
				"#000000",
				"25"
			]);
			expect([toolRow().hidden, title().hidden, title().textContent, sheet()?.getAttribute("aria-label")]).toEqual([
				true,
				false,
				"Canvas settings",
				"Canvas settings"
			]);
			expect(stripSettings()).toEqual([]);
		});

		it("swaps the settings for the clip's tools while a clip is selected, giving the strip its settings back, and swaps back on deselect", () => {
			start({ coarse: true, width: 1180, height: 820 });

			selectInClipMode();
			expect([canvasSettings().hidden, clipBar().classList.contains("visible"), toolRow().hidden, title().hidden]).toEqual([
				true,
				true,
				false,
				false
			]);
			expect(sheet()?.getAttribute("aria-label")).toBe("Position");
			expect(stripSettings()).toEqual(["resolution", "background", "fps"]);

			events.emit(EditEvent.SelectionCleared);
			expect([canvasSettings().hidden, clipBar().classList.contains("visible"), toolRow().hidden]).toEqual([false, false, true]);
			expect(stripSettings()).toEqual([]);
		});

		it("keeps the pane docked on deselect and on another tool, so the stage never moves", () => {
			start({ coarse: true, width: 1180, height: 820 });
			expect(docked()).toBe(true);
			const moves = paneMoves;
			selectInClipMode();

			events.emit(EditEvent.SelectionCleared);
			expect([sheet()?.hidden, canvasSettings().hidden]).toEqual([false, false]);

			select(0);
			expect([sheet()?.hidden, canvasSettings().hidden]).toEqual([false, true]);

			tool("Fit").click();
			expect([sheet()?.hidden, canvasSettings().hidden, title().hidden, sheet()?.getAttribute("aria-label")]).toEqual([false, true, false, "Fit"]);
			expect(showing(mediaBar()!.querySelector('[data-action="fit"]')!)).toBe(true);
			expect(paneMoves).toBe(moves);
		});

		it.each([...MEDIA, ...TEXT, ...GENERATED])(
			"swaps the edit's settings for %s properties in the docked pane, and back on deselect, with the stage held",
			type => {
				start({ coarse: true, width: 1180, height: 820 });
				const moves = paneMoves;

				selectAsset(type);
				expect([canvasSettings().hidden, toolRow().hidden, title().hidden, sheet()?.getAttribute("aria-label")]).toEqual([
					true,
					false,
					false,
					currentTool()
				]);
				const properties = () => sheet()!.querySelector(`${VIEW} > .visible`);
				expect(properties()).not.toBeNull();

				events.emit(EditEvent.SelectionCleared);
				expect([canvasSettings().hidden, properties()]).toEqual([false, null]);
				expect(paneMoves).toBe(moves);
			}
		);

		it("lays every section open, so tapping a section's label opens or closes nothing", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("video");

			mediaBar()!
				.querySelectorAll<HTMLButtonElement>(".ss-media-toolbar-btn")
				.forEach(label => label.click());

			expect(mediaBar()!.querySelectorAll(".ss-media-toolbar-popup.visible").length).toBe(0);
		});

		it.each(TEXT)("lays every %s section open, so tapping a section's label opens or closes nothing", type => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset(type);

			textSections().forEach(([label]) => label.click());

			expect(textBar()!.querySelectorAll(".ss-toolbar-popup.visible").length).toBe(0);
		});

		it.each(GENERATED)(
			"names each %s section in the pane for what it controls, its label inert and out of the tab order and the accessibility tree, and drops all of it with a mouse",
			async type => {
				start({ coarse: true, width: 1180, height: 820 });
				selectAsset(type);
				const popups = () => [...(assetBar()?.querySelectorAll<HTMLElement>("[data-popup]") ?? [])];
				const names = {
					svg: ["Opacity", "Transition", "Effect"],
					"text-to-image": ["Generation width", "Generation height", "Fit", "Opacity", "Transition", "Effect"],
					"text-to-speech": ["Voice", "Volume", "Fade"]
				}[type]!;
				const named = tools().flatMap(({ textContent: label }) => {
					if (currentTool() !== label) tool(label!).click();
					const sections = popups().map(popup => [
						popup.getAttribute("role"),
						popup.getAttribute("aria-label"),
						popup.previousElementSibling!.getAttribute("tabindex"),
						popup.previousElementSibling!.getAttribute("aria-hidden")
					]);
					// Switching tools focuses the tool's button
					(document.activeElement as HTMLElement).blur();
					popups().forEach(popup => (popup.previousElementSibling as HTMLElement).click());
					return sections;
				});
				expect(named).toEqual(names.map(name => ["group", name, "-1", "true"]));

				await new Promise(requestAnimationFrame);
				const opened = [...sheet()!.querySelectorAll("[data-popup].visible, [data-action].active")].filter(el =>
					el.closest(".ss-plugin-tool > :not(.ss-clip-toolbar, .ss-generate-toolbar)")
				);
				expect([opened.length, document.activeElement]).toEqual([0, document.body]);

				coarse = false;
				changed(POINTER);
				// A mouse opens a clip still to generate on generate, and the asset tab brings this bar back
				modeTab(root, "asset").click();
				const bar = root.querySelector(CANVAS_ASSET_BAR)!;
				expect(bar.querySelectorAll("[data-popup]").length).toBeGreaterThan(0);
				expect(bar.querySelectorAll("[role], [aria-label], [tabindex], [aria-hidden]")).toHaveLength(0);
			}
		);

		it.each(GENERATED)(
			"follows an undo and a redo of the selected %s clip in the pane, each list keeping its nodes and the user's own edits their tab and marks",
			type => {
				start({ coarse: true, width: 1180, height: 820 });
				selectAsset(type, 1);
				// Each tool's view shows once, and keeps following the clip from then on
				tools().forEach(({ textContent: label }) => {
					if (currentTool() !== label) tool(label!).click();
				});
				const inBars = <T extends Element = HTMLElement>(selector: string) =>
					[...sheet()!.querySelectorAll<T>(selector)].filter(el =>
						el.closest(".ss-plugin-tool > .visible:not(.ss-clip-toolbar, .ss-generate-toolbar)")
					);
				const value = (selector: string) => inBars<HTMLInputElement>(selector)[0]!.value;
				const OPTION_KEYS = ["tab", "effect", "effectType", "dimWidth", "dimHeight", "fit", "value", "audioFade"];
				const marked = (selector: string) => inBars(selector).map(el => OPTION_KEYS.map(key => el.dataset[key]).find(option => option !== undefined));
				const opacity = '[data-popup="opacity"] input[type="range"]';
				// What the sections show, a list's item, the clip's two states, what the picks leave, and a range
				const [view, item, shown, undone, picks, picked, range] = (
					{
						svg: [
							() => [
								value("[data-fill-color]"),
								value("[data-corner-radius-input]"),
								value(opacity),
								marked(".ss-transition-tab.active, .ss-transition-effect.active, .ss-effect-type.active")
							],
							".ss-transition-effect",
							["#00ff00", "4", "100", ["in", "", "zoom"]],
							["#ff0000", "12", "50", ["in", "fade", ""]],
							['[data-tab="out"]', '[data-effect="wipe"]'],
							["#00ff00", "4", "100", ["out", "wipe", "zoom"]],
							opacity
						],
						"text-to-image": [
							() => [value(opacity), marked('[aria-current="true"]')],
							"[data-fit]",
							["100", ["512", "512", "contain"]],
							["50", ["1024", "768", "cover"]],
							['[data-fit="none"]', '[data-dim-width="256"]'],
							["100", ["256", "512", "none"]],
							opacity
						],
						"text-to-speech": [
							() => [value("[data-volume-slider]"), marked('[aria-current="true"]')],
							".ss-scrollable-list-item",
							["50", ["Lucia", ""]],
							["100", ["Hala", "fadeIn"]],
							['[data-value="Hala"]', '[data-audio-fade="fadeOut"]'],
							["50", ["Hala", "fadeOut"]],
							"[data-volume-slider]"
						]
					} as Record<string, [() => unknown[], string, unknown[], unknown[], string[], unknown[], string]>
				)[type]!;
				const listed = inBars(item)[0];
				expect(view()).toEqual(shown);

				clips["clip-1"] = GENERATED_CLIP[type]["clip-0"];
				events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
				expect(view()).toEqual(undone);
				clips["clip-1"] = GENERATED_CLIP[type]["clip-1"];
				events.emit(EditEvent.EditChanged, { source: "redo:setUpdatedClip" });
				expect(view()).toEqual(shown);

				picks.forEach(pick => reach(pick).click());
				expect(view()).toEqual(picked);
				const slider = reach<HTMLInputElement>(range);
				const edits = updateClip.mock.calls.length;
				slider.value = "30";
				slider.dispatchEvent(new Event("input"));
				expect(updateClip).toHaveBeenCalledTimes(edits + 1);
				expect(inBars(item)[0]).toBe(listed);

				coarse = false;
				changed(POINTER);
				modeTab(root, "asset").click();
				expect(root.querySelector(CANVAS_ASSET_BAR)!.querySelectorAll("[aria-current]")).toHaveLength(0);
			}
		);

		it.each(["text", "rich-text"])("keeps the %s field on each selected clip as it changes elsewhere, never losing what the user typed", type => {
			jest.useFakeTimers();
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset(type);
			expect(textField().value).toBe("Hello");
			select(1);
			expect(textField().value).toBe("World");
			const typeIn = (text: string) => {
				textField().value = text;
				textField().dispatchEvent(new Event("input"));
			};
			const change = (text: string, source: string) => {
				texts["clip-1"] = { ...TEXT_ASSET["clip-1"], text };
				events.emit(EditEvent.EditChanged, { source });
			};

			change("Hi", "updateTextContent");
			expect(textField().value).toBe("Hi");

			// A tap that takes focus, as on Android, makes an edit whose echo lands while the typing waits to apply
			typeIn("Hi!");
			reach<HTMLButtonElement>('[data-action="size-up"]').click();
			expect(textField().value).toBe("Hi!");
			jest.runOnlyPendingTimers();
			expect(updateClip).toHaveBeenLastCalledWith(0, 1, expect.objectContaining({ asset: expect.objectContaining({ text: "Hi!" }) }));

			tool("Edit text").click();
			textField().focus();
			change("Hi", "setUpdatedClip");
			expect(textField().value).toBe("Hi!");

			// iOS keeps focus in the field through a tap on Undo, which drops the typing still waiting, or it would land after and clear the redo
			typeIn("Hi!?");
			updateClip.mockClear();
			change("Hello", "undo:setUpdatedClip");
			jest.runOnlyPendingTimers();
			expect([textField().value, updateClip.mock.calls]).toEqual(["Hello", []]);
			expect(document.activeElement).toBe(textField());
		});

		it("marks an undone weight and colour in the pane, keeping the colour tab the user chose until the clip gains or loses a gradient or another shows, and rebuilding the font list only for a font it doesn't mark", () => {
			const gradient = { style: { gradient: { type: "linear", angle: 0, stops: [] } } };
			texts = { "clip-0": { ...TEXT_ASSET["clip-0"], ...gradient }, "clip-1": { ...TEXT_ASSET["clip-1"], ...gradient } };
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-text");
			tool("Style").click();
			const bar = textBar()!;
			const marked = () => [...bar.querySelectorAll<HTMLElement>(".ss-toolbar-weight-item.active")].map(item => item.dataset["weight"]);
			const colour = () => bar.querySelector<HTMLInputElement>("[data-font-color-popup] [data-color-input]")!.value;
			const tab = () => bar.querySelector<HTMLElement>(".ss-font-color-tab.active")!.dataset["tab"];
			const picker = () => bar.querySelector("[data-font-popup] .ss-font-picker");
			const built = picker();
			expect(tab()).toBe("gradient");

			bar.querySelector<HTMLButtonElement>('[data-tab="color"]')!.click();
			const highlight = bar.querySelector<HTMLInputElement>("[data-highlight-toggle]")!;
			highlight.checked = true;
			highlight.dispatchEvent(new Event("change"));
			expect([updateClip.mock.calls.length, tab()]).toEqual([1, "color"]);
			expect(picker()).toBe(built);

			select(1);
			const shown = picker();
			expect(tab()).toBe("gradient");

			texts["clip-1"] = TEXT_ASSET["clip-0"];
			events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });

			expect([marked(), colour(), tab()]).toEqual([["700"], "#ff0000", "color"]);
			expect(picker()).not.toBe(shown);
		});

		it("rebuilds a caption's source list in the pane only as its sources change, never on a slider's step", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-caption");
			tool("Source").click();
			const sourceBar = textBar()!;
			const item = () => sourceBar.querySelector(".ss-source-item");
			const listed = item();
			const slider = reach<HTMLInputElement>("[data-active-font-opacity]");

			slider.value = "50";
			slider.dispatchEvent(new Event("input"));
			expect(updateClip).toHaveBeenCalledTimes(1);
			expect(item()).toBe(listed);

			texts["clip-0"] = { ...TEXT_ASSET["clip-0"], src: undefined };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });
			const unlinked = item();
			expect(unlinked).not.toBe(listed);

			sources.push({ id: "speech", asset: { type: "text-to-speech" } });
			events.emit(EditEvent.EditChanged, { source: "addClip" });
			expect(item()).not.toBe(unlinked);
		});

		it("marks the current weight, font and source for a screen reader in the pane, the font's mark following its row as the list recycles, and drops them with a mouse", async () => {
			const [first, second] = GOOGLE_FONTS;
			texts["clip-0"] = { ...TEXT_ASSET["clip-0"], font: { family: first.filename, weight: 700 } };
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-caption");
			tool("Source").click();
			tool("Style").click();
			await new Promise(requestAnimationFrame);
			const bar = textBar()!;
			const current = (selector: string) => [
				...sheet()!.querySelectorAll<HTMLElement>(`.ss-properties-body .ss-toolbar.visible ${selector}[aria-current="true"]`)
			];
			const font = () => current(".ss-font-item").map(row => row.dataset["fontFamily"]);
			expect(current(".ss-toolbar-weight-item").map(item => item.dataset["weight"])).toEqual(["700"]);
			expect(current(".ss-source-item").map(item => item.textContent)).toEqual(["interview · Video · Track 2 · Clip 1"]);
			expect(font()).toEqual([first.displayName]);

			bar.querySelector<HTMLElement>('.ss-font-item[data-index="1"]')!.click();
			expect(font()).toEqual([second.displayName]);

			const viewport = bar.querySelector<HTMLElement>(".ss-font-list-viewport")!;
			viewport.scrollTop = 4000;
			viewport.dispatchEvent(new Event("scroll"));
			expect(bar.querySelector('.ss-font-item[data-index="1"]')).toBeNull();
			viewport.scrollTop = 0;
			viewport.dispatchEvent(new Event("scroll"));
			expect(font()).toEqual([second.displayName]);

			coarse = false;
			changed(POINTER);
			const canvasBar = textBar()!;
			["weight-toggle", "caption-source-toggle", "font-toggle"].forEach(action =>
				canvasBar.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click()
			);
			await new Promise(requestAnimationFrame);

			expect(canvasBar.querySelectorAll(".ss-font-item")).not.toHaveLength(0);
			expect(canvasBar.querySelectorAll("[aria-current]")).toHaveLength(0);
		});

		it("fills each selected caption's weight, size, sources, font list and colour in the pane without opening them, focusing none", async () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-caption");
			const bar = textBar()!;
			// The sources are a tool of their own, which a user opens to see them
			const linked = () => [...reach(".ss-source-item").parentElement!.querySelectorAll(".ss-source-item.active")].map(item => item.textContent);
			const shown = () => {
				const [weights, size, colour] = [
					[...bar.querySelectorAll<HTMLElement>(".ss-toolbar-weight-item.active")].map(item => item.dataset["weight"]),
					bar.querySelector<HTMLInputElement>("[data-size-input]")!.value,
					bar.querySelector<HTMLInputElement>("[data-font-color-popup] [data-color-input]")!.value
				];
				return [weights, size, linked(), colour];
			};
			expect(bar.querySelector("[data-font-popup] .ss-font-picker")).not.toBeNull();
			expect(shown()).toEqual([["700"], "48", ["interview · Video · Track 2 · Clip 1"], "#ff0000"]);
			tool("Style").click();
			(document.activeElement as HTMLElement).blur();

			select(1);
			await new Promise(requestAnimationFrame);

			expect(document.activeElement).toBe(document.body);
			expect(shown()).toEqual([["300"], "72", ["None (placeholder)"], "#00ff00"]);
		});

		it("holds the pane docked and the text field's focus while a keyboard shortens the viewport", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-text");
			textField().focus();

			turn(1180, 400);

			expect([sheet()?.dataset["position"], docked(), document.activeElement]).toEqual(["side", true, textField()]);
		});

		it.each([
			["image", "opacity"],
			["svg", "opacity"],
			["text-to-image", "opacity"],
			["text-to-speech", "volume"]
		])("commits a %s clip's %s drag in the pane as one history entry", (type, popup) => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset(type);
			const range = reach<HTMLInputElement>(`[data-popup="${popup}"] input[type="range"]`);

			range.dispatchEvent(new Event("pointerdown"));
			["40", "60"].forEach(value => {
				range.value = value;
				range.dispatchEvent(new Event("input"));
			});
			range.dispatchEvent(new Event("change"));

			expect(transaction.commit).toHaveBeenCalledTimes(1);
			expect(updateClip).not.toHaveBeenCalled();
		});

		it("drops an SVG corner radius being typed when an undo lands in the pane, showing the undone radius and committing nothing on blur", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("svg", 1);
			const radius = assetBar()!.querySelector<HTMLInputElement>("[data-corner-radius-input]")!;

			radius.focus();
			radius.value = "30";
			radius.dispatchEvent(new Event("input"));
			clips["clip-1"] = GENERATED_CLIP["svg"]["clip-0"];
			events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
			radius.blur();

			expect([radius.value, transaction.commit.mock.calls]).toEqual(["12", []]);
		});

		it("puts back an SVG corner radius being typed when an undo of another clip lands in the pane, committing nothing on blur", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("svg", 1);
			const radius = assetBar()!.querySelector<HTMLInputElement>("[data-corner-radius-input]")!;

			radius.focus();
			radius.value = "30";
			radius.dispatchEvent(new Event("input"));
			events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
			radius.blur();

			expect([clips["clip-1"].asset, radius.value, transaction.commit.mock.calls]).toEqual([
				expect.objectContaining({ src: svg("#00ff00", 4) }),
				"4",
				[]
			]);
		});

		it("keeps an audio clip's duck section current in the pane without opening it", () => {
			sources = [];
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("audio");

			expect(reach(".ss-duck-empty").textContent).toBe("No other audio or video clips");
		});

		it("hides speed while the audio ducks, giving a screen reader the reason on its label, and shows it again once ducking stops", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("audio");
			const locked = () => [...root.querySelectorAll<HTMLElement>(LOCKED)].map(section => section.dataset["popup"]);
			const speed = () => reach<HTMLButtonElement>('[data-action="speed"]');
			expect([locked(), speed().getAttribute("aria-hidden")]).toEqual([[], "true"]);

			duck = { under: ["alias://voice"] };
			events.emit(EditEvent.EditChanged, { source: "test" });
			expect([locked(), speed().getAttribute("aria-hidden")]).toEqual([["speed"], null]);
			expect(speed().title).toBe("Turn off ducking to change speed");

			duck = undefined;
			events.emit(EditEvent.EditChanged, { source: "test" });
			expect([locked(), speed().getAttribute("aria-hidden")]).toEqual([[], "true"]);
		});

		it("gives the strip its settings and the stage its room back when the tablet narrows to a phone's layout", () => {
			start({ coarse: true, width: 820, height: 1180 });

			turn(600, 1180);

			expect(root.dataset["ssTier"]).toBe("compact");
			expect([sheet()?.hidden, docked(), canvasSettings().hidden]).toEqual([true, false, true]);
			expect(stripSettings()).toEqual(["resolution", "background", "fps"]);
		});

		it.each([
			["a phone's layout", [820, 1180], [600, 1180]],
			["a tablet's", [600, 1180], [820, 1180]]
		])("keeps the focus on a tool's button as the row moves into %s", (_, [width, height], [toWidth, toHeight]) => {
			start({ coarse: true, width, height });
			select(0);
			const { prepend } = Element.prototype;
			// Chrome sends focusout as a row holding the focus moves, and the move throws where a listener has moved the row meanwhile
			const moves = jest.spyOn(Element.prototype, "prepend").mockImplementation(function move(this: Element, ...nodes) {
				const [row] = nodes as Element[];
				const { parentNode } = row;
				if (row.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
				if (row.parentNode !== parentNode) throw new DOMException("The node to insert has moved", "NotFoundError");
				prepend.apply(this, nodes);
			});
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			tool("Position").focus();

			turn(toWidth, toHeight);

			const errors = error.mock.calls.map(([, thrown]) => String(thrown));
			error.mockRestore();
			moves.mockRestore();
			expect(errors).toEqual([]);
			expect(document.activeElement).toBe(tool("Position"));
		});

		it("commits a size typed in the pane through the strip's custom-size check, marking both fields when it's over the pixel limit", () => {
			start({ coarse: true, width: 1180, height: 820, maxPixels: 1920 * 1080 });
			const [width, height] = canvasSettings().querySelectorAll<HTMLInputElement>('input[type="number"]');

			width.value = "1280";
			height.value = "720";
			height.dispatchEvent(new Event("change", { bubbles: true }));
			expect(setOutputSize).toHaveBeenCalledWith(1280, 720);

			setOutputSize.mockClear();
			width.value = "4096";
			width.dispatchEvent(new Event("change", { bubbles: true }));
			expect(setOutputSize).not.toHaveBeenCalled();
			[width, height].forEach(field => {
				expect(field.classList.contains("error")).toBe(true);
				expect(field.title).toMatch(/^Exceeds limit/);
			});
		});

		it("stops the pane's settings following the edit once disposed", () => {
			start({ coarse: true, width: 1180, height: 820 });
			const width = canvasSettings().querySelector<HTMLInputElement>('input[aria-label="Width"]')!;

			ui.dispose();
			output = { width: 1080, height: 1920 };
			events.emit(EditEvent.OutputResized, output);

			expect(width.value).toBe("1920");
		});

		it("stays docked on Esc", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectInClipMode();

			document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

			expect(sheet()?.hidden).toBe(false);
		});

		it("switches the docked pane to the clip's first own tool on a double tap, leaving focus where it was", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectInClipMode();

			doubleTap();

			expect([sheet()?.hidden, currentTool(), document.activeElement]).toEqual([false, "Fit", tool("Position")]);
		});
	});

	describe("with a generator connected", () => {
		const model = (name: string) => ({ model: name.toLowerCase(), name, type: "image", optionNames: [], options: [], unsupported: [] });
		const modelList = () => inGenerateBar("[data-model-popup]");
		const modelButton = () => inGenerateBar<HTMLButtonElement>("[data-model-picker]");
		const disclosure = () => [modelList().classList.contains("visible"), modelButton().getAttribute("aria-expanded")];
		const body = () => sheet()!.querySelector(".ss-properties-body");

		beforeEach(() => {
			generator = true;
			models = [model("Fast"), model("Fine")];
			clips = { "clip-0": { asset: { prompt: "A red fox", model: "fast" } } };
		});

		it("opens the generate bar in the sheet from Prompt, alone and titled Prompt, with the launcher still up", () => {
			start({ coarse: true });
			select(0);
			tool("Fit").click();

			tool("Prompt").click();

			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([false, false]);
			expect([generateBar().closest(".ss-properties-body"), showing(generateBar()), showsAny('[data-action="fit"]')]).toEqual([body(), true, false]);
			expect([title().textContent, sheet()?.getAttribute("aria-label")]).toEqual(["Prompt", "Prompt"]);
			expect(inGenerateBar<HTMLInputElement>("[data-prompt-input]").value).toBe("A red fox");
			expect(document.activeElement).toBe(tool("Prompt"));
		});

		it("opens a clip still to generate on Prompt without forgetting the tool picked last, which the next clip opens on", () => {
			start({ coarse: true });
			selectAsset("video");
			tool("Timing").click();

			selectAsset("image-to-video", 1);
			expect(currentTool()).toBe("Prompt");

			selectAsset("video");
			expect(currentTool()).toBe("Timing");
		});

		it("lists the models under the model button in the sheet, a tap opening and closing the list and a pick or another tool closing it", () => {
			start({ coarse: true });
			select(0);
			tool("Prompt").click();
			expect(disclosure()).toEqual([false, "false"]);
			expect([modelButton().getAttribute("aria-haspopup"), modelList().getAttribute("role")]).toEqual([null, "group"]);

			modelButton().click();
			expect(disclosure()).toEqual([true, "true"]);
			modelButton().click();
			expect(disclosure()).toEqual([false, "false"]);

			modelButton().click();
			modelList().querySelector<HTMLButtonElement>('[data-model-value="fine"]')!.click();
			expect(updateClip).toHaveBeenLastCalledWith(0, 0, { asset: expect.objectContaining({ model: "fine" }) });
			expect(disclosure()).toEqual([false, "false"]);

			modelButton().click();
			tool("Fit").click();
			tool("Prompt").click();
			expect(disclosure()).toEqual([false, "false"]);
		});

		it("brings the model list into view as a tap opens it, since a landscape phone's short sheet would open it below the fold", () => {
			const scrollIntoView = jest.spyOn(HTMLElement.prototype, "scrollIntoView");
			start({ coarse: true });
			select(0);
			tool("Prompt").click();
			scrollIntoView.mockClear();

			modelButton().click();
			expect(scrollIntoView.mock.contexts).toEqual([modelList()]);
			expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

			modelButton().click();
			expect(scrollIntoView).toHaveBeenCalledTimes(1);
			scrollIntoView.mockRestore();
		});

		it("drops a prompt still waiting to apply when an undo or redo lands in the sheet, showing the clip's prompt and committing nothing", () => {
			jest.useFakeTimers();
			start({ coarse: true });
			select(0);
			tool("Prompt").click();
			const prompt = inGenerateBar<HTMLInputElement>("[data-prompt-input]");
			const typeIn = (text: string) => {
				prompt.value = text;
				prompt.dispatchEvent(new Event("input"));
			};
			prompt.focus();

			["undo:setUpdatedClip", "redo:setUpdatedClip"].forEach(source => {
				typeIn("A red fox at dusk");
				events.emit(EditEvent.EditChanged, { source });
				jest.runOnlyPendingTimers();
				expect([prompt.value, updateClip.mock.calls]).toEqual(["A red fox", []]);
			});
			expect(document.activeElement).toBe(prompt);
		});

		it("opens a generating clip on its generate bar on a double tap, the tap's click starting no generation", () => {
			start({ coarse: true });
			generation = { status: "generating" };
			select(0);
			tool("Fit").click();
			done().click();

			doubleTap();

			const generate = inGenerateBar<HTMLButtonElement>('[data-action="generate"]');
			expect([sheet()?.hidden, title().textContent, generate.disabled, generate.textContent?.trim()]).toEqual([false, "Prompt", true, "Generating…"]);
			generate.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
			expect(generateClip).not.toHaveBeenCalled();
		});

		it("hands Options to the host from the sheet", () => {
			start({ coarse: true });
			select(0);
			tool("Prompt").click();

			inGenerateBar<HTMLButtonElement>("[data-options-picker]").click();

			expect(generationSettings).toHaveBeenCalledWith({ clipId: "clip-0", model: "fast" });
		});

		it.each([
			["generating", EditEvent.ClipGenerationStarted, { status: "generating" }, undefined, [true, "Generating…", true, ""]],
			["failed", EditEvent.ClipGenerationFailed, { status: "failed", error: "The model timed out" }, undefined, [false, "Retry", false, ""]],
			["pending", InternalEvent.GenerationStatusChanged, undefined, { text: "Uploading", pending: true }, [true, "Generate", true, "Uploading"]]
		] as const)("shows a %s generation in the sheet as it changes", (_, event, state, pendingStatus, expected) => {
			start({ coarse: true });
			select(0);
			tool("Prompt").click();
			const generate = inGenerateBar<HTMLButtonElement>('[data-action="generate"]');
			expect(generate.disabled).toBe(false);

			generation = state;
			status = pendingStatus;
			events.emit(event, { clipId: "clip-0" });

			const error = inGenerateBar("[data-generate-error]");
			expect([generate.disabled, generate.textContent?.trim(), error.hidden, inGenerateBar("[data-generate-note]").textContent]).toEqual(expected);
			// Prompt pulses while its clip generates, as the generate tab does
			expect(toolRow().hasAttribute("data-generating")).toBe(state?.status === "generating");
			if (!error.hidden) expect(error.textContent).toBe("The model timed out");
		});

		it("shows the generate bar in the docked pane on Prompt, which a clip with a prompt opens on", () => {
			start({ coarse: true, width: 1180, height: 820 });
			select(0);
			expect(currentTool()).toBe("Prompt");

			tool("Fit").click();
			tool("Prompt").click();

			expect([sheet()?.hidden, docked(), launcher()]).toEqual([false, true, null]);
			expect([generateBar().closest(".ss-properties-body"), showing(generateBar()), currentTool()]).toEqual([body(), true, "Prompt"]);
		});

		it("with a mouse, floats the generate bar in the canvas, its model list toggling with no disclosure state, and drops a prompt still waiting for an undo", () => {
			jest.useFakeTimers();
			start({ coarse: false, height: 900 });
			select(0);

			modeTab(root.querySelector(".ss-media-toolbar.visible")!, "generate").click();
			expect([generateBar().parentElement, generateBar().classList.contains("visible")]).toEqual([root, true]);
			expect([modelButton().getAttribute("aria-haspopup"), modelList().getAttribute("role")]).toEqual(["menu", "menu"]);

			modelButton().click();
			expect(modelList().classList.contains("visible")).toBe(true);
			document.body.click();
			expect(modelList().classList.contains("visible")).toBe(false);
			expect(modelButton().hasAttribute("aria-expanded")).toBe(false);

			const prompt = inGenerateBar<HTMLInputElement>("[data-prompt-input]");
			prompt.value = "A red fox at dusk";
			prompt.dispatchEvent(new Event("input"));
			events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
			jest.runOnlyPendingTimers();
			expect(updateClip).not.toHaveBeenCalled();
		});
	});

	it("with a mouse, adds no header actions and keeps each bar's own trash", () => {
		start({ coarse: false, height: 900 });
		selectInClipMode();

		expect(document.querySelector(".ss-properties-action")).toBeNull();
		root.querySelector<HTMLButtonElement>(".ss-clip-toolbar.visible .ss-toolbar-delete-btn")!.click();
		expect(deleteClip).toHaveBeenCalledWith("clip-0");
	});

	it("with a mouse, keeps X's typed text through an undo and commits it on blur", () => {
		start({ coarse: false, height: 900 });
		selectInClipMode();
		const x = root.querySelector<HTMLInputElement>(".ss-clip-toolbar.visible .ss-value-field__input")!;
		x.focus();
		x.value = "120";

		clips["clip-0"] = { offset: { x: 0.25, y: 0 } };
		events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
		expect(x.value).toBe("120");

		x.blur();
		expect(transaction.update).toHaveBeenCalledWith("clip-0", { offset: { x: 120 / 1920, y: 0 } });
		expect(transaction.commit).toHaveBeenCalledTimes(1);
	});

	it("with a mouse, keeps the media bar in the canvas, its popups toggling as before", () => {
		start({ coarse: false, height: 900 });
		select(0);
		const bar = root.querySelector<HTMLElement>(".ss-media-toolbar.visible")!;
		const fit = bar.querySelector<HTMLButtonElement>('[data-action="fit"]')!;
		const popup = bar.querySelector<HTMLElement>('[data-popup="fit"]')!;
		expect(bar.parentElement).toBe(root);

		fit.click();
		expect(popup.classList.contains("visible")).toBe(true);
		document.body.click();
		expect(popup.classList.contains("visible")).toBe(false);
		expect(fit.hasAttribute("tabindex")).toBe(false);
	});

	it("with a mouse, keeps the rich text bar in the canvas, filling the text field and building the font list only as each opens", () => {
		start({ coarse: false, height: 900 });
		selectAsset("rich-text");
		const bar = root.querySelector<HTMLElement>(".ss-toolbar.visible")!;
		const fonts = bar.querySelector<HTMLElement>("[data-font-popup]")!;
		const field = bar.querySelector<HTMLTextAreaElement>("[data-text-edit-area]")!;
		expect([bar.parentElement, field.value, fonts.childElementCount]).toEqual([root, "", 0]);

		bar.querySelector<HTMLButtonElement>('[data-action="text-edit-toggle"]')!.click();
		bar.querySelector<HTMLButtonElement>('[data-action="font-toggle"]')!.click();

		expect([field.value, fonts.querySelectorAll(".ss-font-picker").length]).toEqual(["Hello", 1]);
	});

	it.each([
		["svg", "opacity"],
		["text-to-image", "prompt"],
		["text-to-speech", "text"]
	])(
		"with a mouse, keeps the %s bar in the canvas, its %s popup toggling as before, with nothing of the panel's and no refill on an undo",
		async (type, name) => {
			start({ coarse: false, height: 900 });
			selectAsset(type);
			const bar = root.querySelector<HTMLElement>(".ss-svg-toolbar.visible, .ss-tti-toolbar.visible, .ss-tts-toolbar.visible")!;
			const trigger = bar.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
			const popup = bar.querySelector<HTMLElement>(`[data-popup="${name}"]`)!;
			const values = () => [...bar.querySelectorAll<HTMLInputElement>("input, textarea")].map(field => field.value);
			expect(bar.parentElement).toBe(root);

			trigger.click();
			await new Promise(requestAnimationFrame);
			expect([popup.classList.contains("visible"), trigger.classList.contains("active")]).toEqual([true, true]);
			expect(document.activeElement).toBe(popup.querySelector("textarea") ?? document.body);

			const shown = values();
			clips["clip-0"] = GENERATED_CLIP[type]["clip-1"];
			events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
			expect(values()).toEqual(shown);

			document.body.click();
			expect(popup.classList.contains("visible")).toBe(false);
			expect(bar.querySelectorAll("[role], [aria-label], [tabindex], [aria-hidden], [aria-current]")).toHaveLength(0);
		}
	);

	it("with a mouse, floats the clip bar in the canvas with no panel, launcher or section left off", () => {
		start({ coarse: false, height: 900 });
		selectInClipMode();

		expect(root.querySelector(".ss-properties, .ss-properties-launcher, [data-ss-off]")).toBeNull();
		expect(clipBar().parentElement).toBe(root);
		expect(clipBar().classList.contains("visible")).toBe(true);
		expect(paneMoves).toBe(0);
	});

	it("with a mouse, leaves no section off once a touch screen picked a tool, even with nothing selected", () => {
		start({ coarse: true });
		select(0);
		tool("Timing").click();
		editorState.set({ selection: [], heldTool: null });
		events.emit(EditEvent.SelectionCleared);

		coarse = false;
		changed(POINTER);

		expect(root.querySelectorAll("[data-ss-off]").length).toBe(0);
	});

	/** One of ours leaves for a kit's, and comes back once the kit goes, hearing everything after our others */
	const restore = (piece = "properties-panel"): void => {
		host.use({ name: "acme-kit", setup: ({ unstable_replace }) => unstable_replace(piece, { name: "acme-piece", setup: () => {} }) });
		host.remove("acme-kit");
	};

	describe("as a plugin", () => {
		it.each(["properties-panel", "clip-toolbars"])(
			"mounts each plugin view once per place after %s comes back, as a tablet turns to a mouse and back",
			piece => {
				start({ coarse: true, width: 1180, height: 820 });
				const log: string[] = [];
				const view = (id: string) => ({
					id,
					label: id,
					icon: "<svg></svg>",
					types: ["image"],
					mount: () => log.push(`${id}:mount`),
					dispose: () => log.push(`${id}:dispose`)
				});
				host.use({
					name: "acme-views",
					setup: ({ unstable_areas: areas }) => {
						areas.add("properties.tools", view("tune"));
						areas.add("modes", view("grade"));
						areas.add("sections", view("more"));
					}
				});
				restore(piece);
				select(0);
				const pickEach = () => ["tune", "grade", "more"].forEach(label => tool(label).click());

				pickEach();
				coarse = false;
				changed(POINTER);
				modeTab(root.querySelector(".ss-media-toolbar.visible")!, "acme-views:grade").click();
				coarse = true;
				changed(POINTER);
				pickEach();

				const places = (id: string) => log.filter(entry => entry.startsWith(`${id}:`)).map(entry => entry.slice(id.length + 1));
				expect(["tune", "grade", "more"].map(places)).toEqual(["tune", "grade", "more"].map(() => ["mount", "dispose", "mount", "dispose", "mount"]));
			}
		);

		it("shows the clip's prompt and that it is generating once our panel comes back", () => {
			generator = true;
			models = [{ model: "fast", name: "Fast", type: "image", optionNames: [], options: [], unsupported: [] }];
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("text-to-image");
			generation = { status: "generating" };
			events.emit(EditEvent.ClipGenerationStarted, { clipId: "clip-0" });

			restore();

			const generate = inGenerateBar<HTMLButtonElement>('[data-action="generate"]');
			expect([currentTool(), inGenerateBar<HTMLInputElement>("[data-prompt-input]").value, generate.textContent?.trim()]).toEqual([
				"Prompt",
				"A red fox",
				"Generating…"
			]);
			expect(toolRow().hasAttribute("data-generating")).toBe(true);
		});

		it("follows the root's width with the docked pane's room, while a field keeps its focus", () => {
			const resized: Array<() => void> = [];
			const { ResizeObserver } = globalThis;
			globalThis.ResizeObserver = jest.fn((callback: () => void) => {
				resized.push(callback);
				return { observe: () => {}, disconnect: () => {} };
			}) as unknown as typeof ResizeObserver;
			try {
				start({ coarse: true, width: 1180, height: 820 });
				selectInClipMode();
				xField().focus();
				const wide = [paneRoom()?.px, root.style.getPropertyValue("--ss-properties-right")];

				rootWidth = 820;
				resized.forEach(callback => callback());

				expect([wide, [paneRoom()?.px, root.style.getPropertyValue("--ss-properties-right")]]).toEqual([
					[370, "370px"],
					[296, "296px"]
				]);
				expect(document.activeElement).toBe(xField());
			} finally {
				globalThis.ResizeObserver = ResizeObserver;
			}
		});

		it.each(["text", "rich-text"])("opens Edit text on the first double tap on the %s once our panel comes back, even from Style", type => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset(type);
			restore();
			tool("Style").click();
			const field = textField();
			// jsdom focuses a field in a hidden wrapper, which a browser doesn't, so the field must show by the time it takes the focus
			let showingOnFocus = false;
			field.addEventListener("focus", () => {
				showingOnFocus = showing(field);
			});

			doubleTap();

			expect([currentTool(), document.activeElement, showingOnFocus]).toEqual(["Edit text", field, true]);
		});
	});

	describe("a pane whose layout stops docking it while a field has the focus", () => {
		const held = ["Fit", "Animate", "Position", "Timing"];
		const toMouse = (restored?: string): void => {
			start({ coarse: true, width: 1180, height: 820 });
			if (restored) restore(restored);
			selectInClipMode();
			xField().focus();
			coarse = false;
			changed(POINTER);
		};

		it("keeps our tools and the field's view as a plugin adds a section, then goes as the field lets go", () => {
			toMouse();
			const field = xField();

			host.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) => areas.add("sections", { id: "z", label: "z", icon: "<svg></svg>", mount: () => {}, dispose: () => {} })
			});

			expect([rowOf(), currentTool(), showing(field), document.activeElement === field]).toEqual([held, "Position", true, true]);
			field.blur();
			expect([sheet(), mediaBar() !== null]).toEqual([null, true]);
		});

		it.each(["properties-panel", "clip-toolbars"])("gives way to the canvas's bars as the field lets go, once %s has come back", piece => {
			toMouse(piece);
			const whileFocused = [showing(xField()), mediaBar() !== null];

			xField().blur();

			expect([whileFocused, sheet(), mediaBar() !== null]).toEqual([[true, false], null, true]);
		});

		it("keeps them as the same clip is selected again", () => {
			toMouse();
			const field = xField();

			select(0);

			expect([rowOf(), currentTool(), showing(field), document.activeElement === field]).toEqual([held, "Position", true, true]);
		});

		it("goes at once as another clip is selected, whose bar shows, and what was typed lands on the field's own clip", () => {
			toMouse();
			const field = xField();
			field.value = "960";
			// A browser fires no focusout from a field already hidden, which the canvas's bars wait for, so it must blur while the pane shows
			let openOnBlur: boolean | undefined;
			field.addEventListener("blur", () => {
				openOnBlur = sheet()?.hidden === false;
			});

			select(1);

			expect([sheet(), docked(), mediaBar() !== null, openOnBlur]).toEqual([null, false, true, true]);
			expect(transaction.update.mock.calls).toEqual([["clip-0", { offset: { x: 0.5, y: 0 } }]]);
		});

		it("goes at once as the selection clears", () => {
			toMouse();

			editorState.set({ selection: [], heldTool: null });
			events.emit(EditEvent.SelectionCleared);

			expect([sheet(), docked(), root.querySelector(":scope > .visible")]).toEqual([null, false, null]);
		});
	});

	describe("the canvas's bars while a field has the focus and the layout turns", () => {
		// Everything over the stage: bars, and tools' views beside them
		const onCanvas = () => [...root.querySelectorAll(":scope > .visible, :scope > .ss-plugin-tool:not([hidden])")].map(({ className }) => className);
		const section = { id: "z", label: "z", icon: "<svg></svg>", mount: () => {}, dispose: () => {} };
		const addSection = () => host.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("sections", section) });
		const toTouch = (): void => {
			coarse = true;
			changed(POINTER);
		};
		const clear = (): void => {
			editorState.set({ selection: [], heldTool: null });
			events.emit(EditEvent.SelectionCleared);
		};
		const hostField = (): HTMLInputElement => {
			const field = document.body.appendChild(document.createElement("input"));
			field.focus();
			return field;
		};
		/** With a mouse, on a text clip's bar */
		const onTextBar = (): HTMLTextAreaElement => {
			start({ coarse: false, width: 1180, height: 820 });
			selectAsset("text");
			return root.querySelector<HTMLTextAreaElement>(":scope > .ss-text-toolbar [data-text-edit-area]")!;
		};
		/** With a mouse, on the generate bar */
		const onGenerateBar = (): HTMLInputElement => {
			start({ coarse: false, width: 1180, height: 820 });
			assetType = "text-to-image";
			clips = { ...GENERATED_CLIP[assetType] };
			select(0);
			return root.querySelector<HTMLInputElement>(":scope > .ss-generate-toolbar [data-prompt-input]")!;
		};

		beforeEach(() => jest.useFakeTimers());
		afterEach(() => jest.useRealTimers());

		describe.each([
			["a text bar", onTextBar, "ss-toolbar ss-text-toolbar visible", "text"],
			["the generate bar", onGenerateBar, "ss-generate-toolbar visible", "prompt"]
		])("%s as a panel docks", (_, open, bar, property) => {
			const type = (): HTMLElement => {
				const field = open();
				field.focus();
				field.value = "Typed";
				field.dispatchEvent(new Event("input", { bubbles: true }));
				return field;
			};

			it.each([
				["a plugin adds a section on a tablet", () => [toTouch, addSection].forEach(act => act())],
				[
					"a kit docks the panel on desktop and adds a section",
					() =>
						host.use({
							name: "acme",
							setup: ({ unstable_areas: areas, unstable_setLayout: setLayout }) => {
								setLayout({ desktop: { properties: "right" } });
								areas.add("sections", section);
							}
						})
				],
				["the same clip is selected again", () => [toTouch, () => select(0)].forEach(act => act())]
			])("stays alone over the stage, and what was typed lands, as %s", (__, act) => {
				const field = type();

				act();

				expect([onCanvas(), docked(), document.activeElement === field]).toEqual([[bar], false, true]);
				jest.advanceTimersByTime(1000);
				expect(updateClip.mock.calls).toEqual([[0, 0, { asset: { [property]: "Typed" } }]]);
			});

			it.each([
				["another clip is selected", () => select(1)],
				["the selection clears", clear],
				["the field lets go", () => (document.activeElement as HTMLElement).blur()]
			])("gives way to the panel at once as %s, and what was typed lands on its own clip", (__, act) => {
				const field = type();
				toTouch();

				act();

				expect([onCanvas(), docked(), document.activeElement === field]).toEqual([[], true, false]);
				jest.advanceTimersByTime(1000);
				expect(updateClip.mock.calls).toEqual([[0, 0, { asset: { [property]: "Typed" } }]]);
			});
		});

		it.each([
			["another clip is selected", () => select(1), ["ss-media-toolbar visible"]],
			["the selection clears", clear, []]
		])("trade places with the panel at once as %s from a host's own field, which keeps the focus", (_, act, bars) => {
			start({ coarse: false, width: 1180, height: 820 });
			select(0);
			const field = hostField();
			toTouch();
			act();
			const docks = [onCanvas(), docked(), document.activeElement === field];
			select(0);
			coarse = false;
			changed(POINTER);
			act();

			expect([docks, [onCanvas(), docked(), document.activeElement === field]]).toEqual([
				[[], true, true],
				[bars, false, true]
			]);
		});

		it("a plugin's own bar and a tool beside it blur their field as another clip is selected", () => {
			start({ coarse: false, width: 1180, height: 820 });
			const field = document.createElement("input");
			const view = { mount: (container: HTMLElement) => container.prepend(field), dispose: () => field.remove() };
			const held = (use: () => void): boolean => {
				use();
				select(0);
				field.focus();
				toTouch();
				select(1);
				const focused = document.activeElement === field;
				host.remove("acme");
				coarse = false;
				changed(POINTER);
				return focused;
			};

			expect([
				held(() => host.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.replace("toolbar.image", "image", view) })),
				held(() =>
					host.use({
						name: "acme",
						setup: ({ unstable_areas: areas }) => areas.add("properties.tools", { id: "own", label: "Own", icon: "", ...view })
					})
				)
			]).toEqual([false, false]);
		});

		it("follow the layout at the next redraw once the field has gone with its plugin", () => {
			start({ coarse: false, width: 1180, height: 820 });
			const field = document.createElement("input");
			host.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) =>
					areas.add("properties.tools", { id: "own", label: "Own", icon: "", mount: body => body.append(field), dispose: () => {} })
			});
			select(0);
			field.focus();
			toTouch();
			const held = onCanvas();

			host.remove("acme");

			expect([held, onCanvas()]).toEqual([["ss-media-toolbar visible", "ss-plugin-tool"], []]);
		});

		it.each([
			["bars, with a tool and a section", "desktop", "asset", ["bar", "section", "tool"]],
			["bars, in a plugin's mode", "desktop", "acme:mode", ["mode"]],
			["panel", "touch-wide", "asset", ["tool"]]
		])("give each view showing its clip's new place as that clip moves, once, while a field holds the %s", (_, tier, mode, views) => {
			start({ coarse: tier !== "desktop", width: 1180, height: 820 });
			const heard: unknown[] = [];
			const view = (id: string) => ({
				id,
				label: id,
				icon: "",
				mount: () => {},
				show: (...at: number[]) => heard.push([id, ...at]),
				hide: () => heard.push([id, "hides"]),
				dispose: () => {}
			});
			let run!: PluginContext["unstable_actions"]["run"];
			host.use({
				name: "acme",
				setup: ({ unstable_areas: areas, unstable_actions }) => {
					({ run } = unstable_actions);
					areas.add("toolbar.text", view("bar"));
					areas.add("properties.tools", view("tool"));
					areas.add("sections", view("section"));
					areas.add("modes", view("mode"));
				}
			});
			selectAsset("text");
			run("toolbar.mode", { mode });
			if (tier !== "desktop") run("properties.tool", { tool: "acme:tool" });
			hostField();
			coarse = tier === "desktop";
			changed(POINTER);
			heard.length = 0;
			const moved = () => events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex: 2 });

			moved();
			moved();

			expect(heard).toEqual(views.map(id => [id, 0, 2]));
		});

		it("tell a plugin's bar nothing once it has left, though they are held and the clip moves", () => {
			start({ coarse: false, width: 1180, height: 820 });
			const heard: string[] = [];
			const own = { id: "own", mount: () => {}, show: () => heard.push("show"), dispose: () => heard.push("dispose") };
			host.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("toolbar.image", own) });
			select(0);
			hostField();
			toTouch();

			host.remove("acme");
			events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex: 2 });

			expect(heard.slice(heard.indexOf("dispose"))).toEqual(["dispose"]);
		});

		it("leave a size typed as it is while held, as the same clip is selected again in its place", () => {
			onTextBar();
			const size = root.querySelector<HTMLInputElement>(":scope > .ss-text-toolbar [data-size-input]")!;
			size.focus();
			size.value = "99";
			toTouch();

			select(0);

			expect([size.value, document.activeElement === size]).toEqual(["99", true]);
		});

		describe("give way at once as the field leaves with its plugin", () => {
			let field: HTMLInputElement;
			let dispose: jest.Mock;
			const view = () => ({ id: "own", label: "Own", icon: "", mount: (to: HTMLElement) => to.append(field), dispose });

			beforeEach(() => {
				field = document.createElement("input");
				dispose = jest.fn(() => field.remove());
			});

			it.each<[string, (areas: PluginAreas) => void]>([
				["in its own bar", areas => areas.replace("toolbar.image", "image", view())],
				["in a tool beside our bar", areas => areas.add("properties.tools", view())],
				["on one of our fields", areas => areas.add("fields", { id: "own", paths: ["asset.volume"], decorate: view })]
			])("%s, to the panel", (_, add) => {
				start({ coarse: false, width: 1180, height: 820 });
				host.use({ name: "acme", setup: ({ unstable_areas: areas }) => add(areas) });
				select(0);
				field.focus();
				toTouch();
				const held = [docked(), document.activeElement === field];

				host.remove("acme");

				expect([held, onCanvas(), docked(), dispose.mock.calls.length]).toEqual([[false, true], [], true, 1]);
			});

			it("on one of our fields, where another plugin's decoration hides with the bar", () => {
				start({ coarse: false, width: 1180, height: 820 });
				const heard: [HTMLElement, string][] = [];
				const decorate = () => {
					let at!: HTMLElement;
					return {
						mount: (to: HTMLElement) => {
							at = to;
						},
						show: () => heard.push([at, "shows"]),
						hide: () => heard.push([at, "hides"]),
						dispose: () => {}
					};
				};
				host.use({
					name: "acme",
					setup: ({ unstable_areas: areas }) => areas.add("fields", { id: "own", paths: ["asset.volume"], decorate: view })
				});
				host.use({ name: "other", setup: ({ unstable_areas: areas }) => areas.add("fields", { id: "mark", decorate }) });
				select(0);
				field.focus();
				toTouch();

				host.remove("acme");

				const inBar = heard.filter(([at]) => at.closest(".ss-media-toolbar")?.parentElement === root);
				expect(inBar.map(([, what]) => what).at(-1)).toBe("hides");
			});

			it("in the panel, to our bar", () => {
				start({ coarse: true, width: 1180, height: 820 });
				host.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("properties.tools", view()) });
				select(0);
				tool("Own").click();
				field.focus();
				coarse = false;
				changed(POINTER);
				const held = [docked(), document.activeElement === field];

				host.remove("acme");

				expect([held, onCanvas(), docked(), dispose.mock.calls.length]).toEqual([[true, true], ["ss-media-toolbar visible"], false, 1]);
			});
		});

		it("let a plugin that leaves take its decorations, while they are held", () => {
			const field = onTextBar();
			const marks = () => root.querySelectorAll(":scope > .ss-text-toolbar .ss-field-decoration").length;
			host.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) => areas.add("fields", { id: "mark", decorate: () => ({ mount: () => {}, dispose: () => {} }) })
			});
			const marked = marks();
			field.focus();
			toTouch();

			host.remove("acme");

			expect([marked > 0, marks(), onCanvas()]).toEqual([true, 0, ["ss-toolbar ss-text-toolbar visible"]]);
		});

		it("catch up with a mode and a section added while they were held, once the layout turns back", () => {
			const field = onTextBar();
			const added = () =>
				["acme:ease", "acme:z"].map(id => root.querySelectorAll(`:scope > .ss-text-toolbar :is([data-mode="${id}"], [data-section="${id}"])`).length);
			field.focus();
			toTouch();
			host.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) => {
					areas.add("modes", { ...section, id: "ease" });
					areas.add("sections", section);
				}
			});
			const held = added();
			coarse = false;
			changed(POINTER);
			field.blur();

			expect([held, added()]).toEqual([
				[0, 0],
				[1, 1]
			]);
		});

		it("mark their generate tab while held, as their clip starts to generate", () => {
			const field = onGenerateBar();
			field.focus();
			toTouch();

			generation = { status: "generating" };
			events.emit(EditEvent.ClipGenerationStarted, { clipId: "clip-0" } as never);

			expect(root.querySelector(':scope > .ss-generate-toolbar [data-mode="generate"].is-generating')).not.toBeNull();
		});

		it("don't keep a settings view that leaves while a field holds the panel out", () => {
			start({ coarse: true, width: 1180, height: 820 });
			const dispose = jest.fn();
			host.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) => areas.add("properties.settings", { id: "own", mount: () => {}, dispose })
			});
			coarse = false;
			changed(POINTER);
			hostField();
			toTouch();

			host.remove("acme");

			expect([docked(), dispose.mock.calls.length]).toEqual([false, 1]);
		});

		it("stay out while a field in the panel holds it, whatever redraws them", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectInClipMode();
			xField().focus();
			coarse = false;
			changed(POINTER);

			addSection();
			select(0);

			expect([onCanvas(), showing(xField())]).toEqual([[], true]);
		});
	});

	it("draws only the clip just selected as one still to generate opens on Prompt", () => {
		start({ coarse: true, width: 1180, height: 820 });
		const show = jest.fn();
		host.use({
			name: "acme",
			setup: ({ unstable_areas: areas }) =>
				areas.replace("properties.tools", "generation:prompt", { label: "Prompt", icon: "<svg></svg>", mount: () => {}, show, dispose: () => {} })
		});
		selectAsset("text-to-image");
		show.mockClear();

		select(1);

		expect([[...new Set(show.mock.calls.map(String))], currentTool()]).toEqual([["0,1"], "Prompt"]);
	});

	it("with a mouse, a double click changes no tab, shows no panel and cancels no mousedown", () => {
		start({ coarse: false, height: 900 });
		selectInClipMode();

		doubleTap();
		const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
		root.querySelector("canvas")!.dispatchEvent(mousedown);

		expect(clipBar().classList.contains("visible")).toBe(true);
		expect(root.querySelector(".ss-properties, .ss-properties-launcher")).toBeNull();
		expect(mousedown.defaultPrevented).toBe(false);
	});
});
