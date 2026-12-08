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
jest.mock("../src/core/shotstack-edit", () => ({ ShotstackEdit: jest.fn() }));
jest.mock("../src/core/edit-session", () => ({}));

import { EditEvent, InternalEvent } from "../src/core/events/edit-events";
import { EventEmitter } from "../src/core/events/event-emitter";
import { GOOGLE_FONTS } from "../src/core/fonts/google-fonts";
import { DELETE_DISABLED_REASON } from "../src/core/ui/base-toolbar";
import { LayoutTierObserver } from "../src/core/ui/layout-tier";
import { UIController } from "../src/core/ui/ui-controller";

const POINTER = "(pointer: coarse)";
const ORIENTATION = "(orientation: landscape)";
// Offsets are fractions of the 1920 px output width, so X reads 192 and 480
const OFFSETS: Record<string, number> = { "clip-0": 0.1, "clip-1": 0.25 };
const MEDIA = ["video", "image", "audio", "image-to-video"];
const TEXT = ["text", "rich-text", "rich-caption"];
const GENERATED = ["svg", "text-to-image", "text-to-speech"];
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
const SOURCE = { alias: "interview", asset: { type: "video", src: "https://cdn.example/interview.mp4" } };
// The stylesheet hides a locked section with this selector, which jsdom matches but doesn't apply
const LOCKED = ".ss-properties .ss-media-toolbar-btn:disabled + .ss-media-toolbar-popup";

global.IntersectionObserver = jest.fn(() => ({
	observe: jest.fn(),
	unobserve: jest.fn(),
	disconnect: jest.fn()
})) as unknown as typeof IntersectionObserver;
// The voice list finds its rows with CSS.escape, which jsdom lacks
Object.defineProperty(global, "CSS", { value: { escape: (value: string) => value } });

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
	let setStageInset: jest.Mock;
	let setOutputSize: jest.Mock;
	let updateClip: jest.Mock;
	let commitClipUpdate: jest.Mock;
	let updateClipInDocument: jest.Mock;
	let output: { width: number; height: number };
	let assetType: string;
	let duck: unknown;
	// What each text clip holds now, which a test changes as an undo or the host would
	let texts: Record<string, object>;
	// What each SVG or generated clip holds now
	let clips: Record<string, { asset?: object; offset?: object }>;
	let sources: object[];
	let history: { canUndo: boolean; canRedo: boolean };
	let undo: jest.Mock;
	let redo: jest.Mock;
	let selected: number | null;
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
	const properties = () => launcher()!.querySelector<HTMLButtonElement>(".ss-properties-open")!;
	const done = () => sheet()!.querySelector<HTMLButtonElement>(".ss-properties-done")!;
	const clipBar = () => root.querySelector<HTMLElement>(".ss-clip-toolbar")!;
	const generateBar = () => root.querySelector<HTMLElement>(".ss-generate-toolbar")!;
	const inGenerateBar = <T extends HTMLElement = HTMLElement>(selector: string) => generateBar().querySelector<T>(selector)!;
	const xField = () => sheet()!.querySelector<HTMLInputElement>(".ss-value-field__input")!;
	const changed = (media: string) => mediaListeners.get(media)?.forEach(listener => listener());
	const select = (clipIndex: number) => {
		selected = clipIndex;
		events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex });
	};
	const doubleTap = () => events.emit(InternalEvent.CanvasClipDoubleClicked, { player: null as never });
	const docked = () => setStageInset.mock.calls.at(-1)?.[0];
	const header = () => sheet()!.querySelector<HTMLElement>(".ss-properties-header")!;
	const title = () => header().querySelector<HTMLElement>(".ss-properties-title")!;
	const tabs = () => header().querySelector<HTMLElement>(".ss-toolbar-mode-toggle");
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
	const mediaBar = () => sheet()?.querySelector<HTMLElement>(".ss-properties-body > .ss-media-toolbar.visible") ?? null;
	const textBar = () => sheet()?.querySelector<HTMLElement>(".ss-properties-body > .ss-toolbar.visible") ?? null;
	const assetBar = () => sheet()?.querySelector<HTMLElement>(".ss-properties-body > .visible:not(.ss-clip-toolbar)") ?? null;
	const textField = () => textBar()!.querySelector<HTMLTextAreaElement>("[data-text-edit-area]")!;
	/** Each trigger that only labels its section in the panel, with the popup after it. */
	const textSections = () =>
		[...textBar()!.querySelectorAll<HTMLButtonElement>('[data-action$="-toggle"]')].map(label => [label, label.nextElementSibling!] as const);

	function start(options: { coarse: boolean; width?: number; height?: number; maxPixels?: number }): void {
		coarse = options.coarse;
		rootWidth = options.width ?? 390;
		viewportHeight = options.height ?? 844;
		observer = new LayoutTierObserver(root, root);
		setStageInset = jest.fn();
		const canvas = {
			setUIController: jest.fn(),
			setStageInset,
			setStageReserve: jest.fn(),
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
		commitClipUpdate = jest.fn();
		// A history step reaches the bars as an edit named for it
		undo = jest.fn(async () => events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" }));
		redo = jest.fn(async () => events.emit(EditEvent.EditChanged, { source: "redo:setUpdatedClip" }));
		generationSettings = jest.fn();
		generateClip = jest.fn(async () => {});
		// The delete command clears the selection before it removes the clip
		deleteClip = jest.fn(async () => {
			selected = null;
			events.emit(EditEvent.SelectionCleared);
		});
		// A drag's preview, which reaches the clip without an edit or a history entry
		updateClipInDocument = jest.fn((id: string, update: object) => {
			if (GENERATED.includes(assetType)) clips[id] = { ...clips[id], ...update };
		});
		output = { width: 1920, height: 1080 };
		const clip = (id: string) => ({
			start: 0,
			length: 4,
			offset: { x: OFFSETS[id], y: 0 },
			...clips[id],
			asset: { type: assetType, src: "https://cdn.example/a.png", duck, ...(TEXT.includes(assetType) ? texts[id] : {}), ...clips[id]?.asset }
		});
		const edit = {
			events,
			getInternalEvents: () => events,
			get size() {
				return output;
			},
			getOutputFps: () => 25,
			getTimelineBackground: () => "#000000",
			getSelectedClipInfo: () => (selected === null ? null : { trackIndex: 0, clipIndex: selected, player: {} }),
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
			getResolvedClip: (_track: number, clipIndex: number) => clip(`clip-${clipIndex}`),
			getResolvedClipById: clip,
			// A caption's src in the document names its source clip, and a speech volume drag or an SVG radius snapshots the document's asset
			getDocumentClip: (_track: number, clipIndex: number) =>
				["rich-caption", "text-to-speech", "svg"].includes(assetType) ? clip(`clip-${clipIndex}`) : { start: 0, length: 4 },
			getClipId: (_track: number, clipIndex: number) => `clip-${clipIndex}`,
			getClipGenerationState: () => generation,
			getPlayerClip: () => null,
			getClip: () => null,
			getDocument: () => ({
				getFonts: () => [],
				addFont: jest.fn(),
				getClipBinding: () => null,
				removeClipBinding: jest.fn(),
				getTrackCount: () => 2,
				getClipsInTrack: (track: number) => (track === 1 ? sources : []),
				// X, Y, Scale and Rotation snapshot the document's clip around each commit
				getClipById: (id: string) => ({ clip: clip(id), trackIndex: 0, clipIndex: Number(id.slice("clip-".length)) })
			}),
			getTemplateClipText: () => undefined,
			getResolvedEdit: () => ({ timeline: { tracks: [] } }),
			getDuckLevels: () => ({ whenSettled: async () => {}, levelsFor: () => undefined }),
			getGenerationModels: () => models,
			getGenerationStatus: () => status,
			generationSettings,
			generateClip,
			resolveMergeFields: (text: string) => text,
			updateClip,
			updateClipInDocument,
			resolveClip: jest.fn(),
			commitClipUpdate,
			isPlaying: false,
			getFontMetadata: () => new Map(),
			pruneUnusedFonts: jest.fn(),
			getMergeFieldForProperty: () => null,
			hasAssetGenerator: () => generator,
			mergeFields: { getAll: () => [], resolve: (text: string) => text, isMergeFieldTemplate: () => false },
			canDeleteClip: () => deletable,
			deleteClip
		};
		ui = UIController.create(edit as never, canvas as never, { selectionHandles: false, maxPixels: options.maxPixels });
	}

	/** Select an image and switch to clip mode from the tabs a user sees: the launcher's, the pane's, or with a mouse the asset bar's own. A launcher tab opens the sheet, so Done shuts it again. */
	function selectInClipMode(): void {
		select(0);
		modeTab(launcher() ?? (sheet() ? header() : root.querySelector(".ss-media-toolbar.visible")!), "clip").click();
		if (launcher()) done().click();
	}

	/** Select a clip of this type in asset mode. A clip still to generate opens on generate, so take the asset tab a user sees, as selectInClipMode does. */
	function selectAsset(type: string, clipIndex = 0): void {
		assetType = type;
		clips = { ...GENERATED_CLIP[type] };
		select(clipIndex);
		if (!["image-to-video", "text-to-image", "text-to-speech"].includes(type)) return;
		modeTab(launcher() ?? (sheet() ? header() : root.querySelector(".ss-generate-toolbar.visible")!), "asset").click();
		if (launcher()) done().click();
	}

	beforeEach(() => {
		landscape = false;
		assetType = "image";
		duck = undefined;
		texts = { ...TEXT_ASSET };
		clips = {};
		sources = [SOURCE];
		history = { canUndo: false, canRedo: false };
		selected = null;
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
		it("shows the launcher for an image in clip mode, and Properties opens the sheet holding the clip bar", () => {
			start({ coarse: true });
			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);

			selectInClipMode();
			expect(launcher()?.hidden).toBe(false);
			expect(sheet()?.hidden).toBe(true);

			properties().click();

			expect(sheet()?.hidden).toBe(false);
			expect(sheet()?.querySelector(".ss-properties-body > .ss-clip-toolbar.visible")).not.toBeNull();
			expect([sheet()?.getAttribute("role"), sheet()?.getAttribute("aria-label")]).toEqual(["region", "Clip timing and position"]);
			expect(properties().getAttribute("aria-expanded")).toBe("true");
			expect(document.activeElement).toBe(sheet());
		});

		it("closes with Done, handing focus back to Properties", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			done().click();

			expect(sheet()?.hidden).toBe(true);
			expect(properties().getAttribute("aria-expanded")).toBe("false");
			expect(document.activeElement).toBe(properties());
		});

		it("opens from a launcher tab after Done, on that tab's content, the active tab included", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			done().click();

			modeTab(launcher()!, "clip").click();

			expect(sheet()?.hidden).toBe(false);
			expect(sheet()?.querySelector(".ss-properties-body > .ss-clip-toolbar.visible")).not.toBeNull();
			expect(properties().getAttribute("aria-expanded")).toBe("true");
		});

		it("stays open on a launcher tab tap, leaving focus in the field", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			xField().focus();

			modeTab(launcher()!, "clip").click();

			expect(sheet()?.hidden).toBe(false);
			expect(document.activeElement).toBe(xField());
		});

		it("closes with Esc, but not on the Esc a field takes to revert its value", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			xField().focus();
			xField().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			expect(sheet()?.hidden).toBe(false);

			document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			expect(sheet()?.hidden).toBe(true);
		});

		it("stays open on another clip, showing that clip's values", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			expect(xField().value).toBe("192");

			select(1);

			expect(sheet()?.hidden).toBe(false);
			expect(xField().value).toBe("480");
		});

		it("closes when the clip is deselected", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			events.emit(EditEvent.SelectionCleared);

			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);
		});

		it("deletes the selected clip from the header's Delete, which closes the sheet, leaving no stale content", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			headerButton("delete").click();

			expect(deleteClip).toHaveBeenCalledWith(0, 0);
			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);
			expect(root.querySelector(".ss-clip-toolbar.visible")).toBeNull();
		});

		it("dims Delete for the only clip, giving a screen reader the reason, following a new selection, and deletes nothing", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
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
			properties().click();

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
			properties().click();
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
			properties().click();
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
			globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
			start({ coarse: true });
			// A commit lands in the clip and, as a new history step, clears Redo
			updateClipInDocument.mockImplementation((id: string, update: object) => {
				clips[id] = { ...clips[id], ...update };
			});
			commitClipUpdate.mockImplementation(() => {
				history = { canUndo: true, canRedo: false };
				events.emit(EditEvent.EditChanged, { source: "commitClipUpdate" });
			});
			selectInClipMode();
			properties().click();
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
				updateClipInDocument.mock.calls,
				commitClipUpdate.mock.calls,
				xField().value,
				headerButton("redo").getAttribute("aria-disabled")
			]).toEqual([[], [], "480", "false"]);
		});

		it("keeps the sheet open when the edit refuses the delete", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			deleteClip.mockImplementationOnce(async () => ({ status: "noop", message: "Can't delete" }));

			headerButton("delete").click();

			expect(deleteClip).toHaveBeenCalledWith(0, 0);
			expect([sheet()?.hidden, headerButton("delete").hidden]).toEqual([false, false]);
		});

		it("stops following the edit once disposed", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			const undoButton = headerButton("undo");

			ui.dispose();
			history = { canUndo: true, canRedo: true };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });

			expect(undoButton.getAttribute("aria-disabled")).toBe("true");
		});

		it("keeps the sheet open on its asset tab, swapping the clip bar for the image's properties", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			modeTab(launcher()!, "asset").click();

			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([false, false]);
			expect(mediaBar()).not.toBeNull();
			expect(clipBar().classList.contains("visible")).toBe(false);
		});

		it.each([...MEDIA, ...TEXT, ...GENERATED])("opens %s properties in the sheet from Properties, titled as the asset tab", type => {
			start({ coarse: true });
			selectAsset(type);
			expect([launcher()?.hidden, sheet()?.hidden]).toEqual([false, true]);

			properties().click();

			expect(sheet()?.hidden).toBe(false);
			expect(assetBar()).not.toBeNull();
			expect([title().textContent, sheet()?.getAttribute("aria-label")]).toEqual(["Asset properties", "Asset properties"]);
		});

		it.each(["text", "rich-text"])("opens the sheet on a double tap on the %s, its text field taking focus with the clip's text", type => {
			start({ coarse: true });
			selectAsset(type);
			expect(sheet()?.hidden).toBe(true);

			events.emit(InternalEvent.CanvasClipDoubleClicked, { player: null as never });

			expect(sheet()?.hidden).toBe(false);
			expect([document.activeElement, textField().value]).toEqual([textField(), "Hello"]);
		});

		it.each(["image", "audio", "svg"])("opens the sheet on the asset tab on a double tap on the %s, even from the clip tab", type => {
			start({ coarse: true });
			selectAsset(type);
			modeTab(launcher()!, "clip").click();
			done().click();

			doubleTap();

			expect(sheet()?.hidden).toBe(false);
			expect(assetBar()).not.toBeNull();
			expect(clipBar().classList.contains("visible")).toBe(false);
			expect([title().textContent, document.activeElement]).toEqual(["Asset properties", sheet()]);
		});

		it("opens the clip tab on a double tap on a clip with no asset bar", () => {
			start({ coarse: true });
			selectAsset("html");
			expect(launcher()?.hidden).toBe(true);

			doubleTap();

			expect(sheet()?.hidden).toBe(false);
			expect(clipBar().classList.contains("visible")).toBe(true);
			expect(title().textContent).toBe("Clip timing and position");
		});

		it("opens a clip still to generate on its generate bar in the sheet on a double tap", () => {
			start({ coarse: true });
			assetType = "text-to-image";
			clips = { ...GENERATED_CLIP["text-to-image"] };
			select(0);

			doubleTap();

			expect(sheet()?.hidden).toBe(false);
			expect(sheet()!.querySelector(".ss-properties-body > .ss-generate-toolbar.visible")).not.toBeNull();
			expect([title().textContent, document.activeElement]).toEqual(["Generate", sheet()]);
		});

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
				const labelled = textSections();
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
				expect(labelled.flat().filter(el => named.some(name => el.hasAttribute(name)))).toEqual([]);
			}
		);

		it.each([
			["text", ""],
			["rich-text", ""],
			["text-to-speech", ""],
			["text", ", even once the pointer changed while another clip was shown"],
			["rich-text", ", even once the pointer changed while another clip was shown"],
			["text-to-speech", ", even once the pointer changed while another clip was shown"]
		])("puts the %s field first in the sheet, so it is the first stop for Tab too, and puts it back with a mouse%s", (type, away) => {
			start({ coarse: true });
			// The rich text bar is hosted ahead of the caption bar, which extends it
			const bar = sheet()!.querySelector<HTMLElement>(
				{ text: ".ss-text-toolbar", "rich-text": ".ss-toolbar:not(.ss-text-toolbar)", "text-to-speech": ".ss-tts-toolbar" }[type]!
			)!;
			const field = bar.querySelector("[data-text-edit-area], [data-tts-textarea]");
			const desktop = [...bar.children];
			selectAsset(type);
			const stops = () =>
				[...bar.querySelectorAll<HTMLElement>("button, input, textarea")].filter(el => el.tabIndex >= 0 && !el.closest(".ss-toolbar-mode-toggle"));

			expect(stops()[0]).toBe(field);
			expect(bar.firstElementChild!.contains(field)).toBe(true);

			if (away) selectAsset("image");
			coarse = false;
			changed(POINTER);
			if (away) selectAsset(type);

			expect(bar.children).toHaveLength(desktop.length);
			desktop.forEach((child, index) => expect(bar.children[index]).toBe(child));
		});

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
			selectAsset("video");
			const bar = mediaBar()!;
			const sections = () =>
				[...bar.querySelectorAll<HTMLElement>(".ss-media-toolbar-popup")].map(popup => [
					popup.dataset["popup"],
					popup.getAttribute("role"),
					popup.getAttribute("aria-label")
				]);
			expect(sections()).toEqual([
				["fit", "group", "Fit"],
				["opacity", "group", "Opacity"],
				["scale", "group", "Scale"],
				["transition", "group", "Transition"],
				["effect", "group", "Effect"],
				["volume", "group", "Volume"],
				["speed", "group", "Speed"],
				["audio-fade", "group", "Fade"],
				["duck", "group", "Duck"]
			]);

			coarse = false;
			changed(POINTER);

			expect(sections().filter(([, role, name]) => role !== null || name !== null)).toEqual([]);
		});

		it("marks the current fit for a screen reader in the sheet, whose label showing it is hidden, and drops the mark with a mouse", () => {
			start({ coarse: true });
			selectAsset("video");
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
			start({ coarse: true });
			selectAsset("audio");
			const list = () => root.querySelector(".ss-properties-body .ss-media-toolbar.visible .ss-duck-empty");
			const shown = list();
			expect([sheet()?.hidden, shown?.textContent]).toEqual([true, "No other audio or video clips"]);

			events.emit(EditEvent.PlaybackPause);
			expect(list()).toBe(shown);

			events.emit(EditEvent.EditChanged, { source: "test" });
			expect(list()).not.toBe(shown);
			expect(list()?.textContent).toBe("No other audio or video clips");
		});

		it("returns the clip bar to the canvas, still showing, when the pointer becomes a mouse", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			coarse = false;
			changed(POINTER);

			expect([sheet(), launcher()]).toEqual([null, null]);
			expect(clipBar().parentElement).toBe(root);
			expect(clipBar().classList.contains("visible")).toBe(true);
			expect(generateBar().parentElement).toBe(root);
			// Video and image share a bar; audio and image-to-video have one each
			expect(root.querySelectorAll(":scope > .ss-media-toolbar")).toHaveLength(3);
		});

		it("stays open with the bar in place when the phone turns", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			const body = clipBar().parentElement;

			landscape = true;
			changed(ORIENTATION);

			expect(sheet()?.hidden).toBe(false);
			expect(clipBar().parentElement).toBe(body);
			expect(body?.classList.contains("ss-properties-body")).toBe(true);
		});

		it("docks the same sheet to the side when the phone turns and back to the bottom, while a field keeps its focus", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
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
			properties().click();
			xField().focus();
			turn(844, 390);

			expect(root.dataset["ssTier"]).toBe("touch-wide");
			expect(done().hidden).toBe(true);

			xField().blur();

			expect(root.dataset["ssTier"]).toBe("compact");
			expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), done().hidden]).toEqual(["side", false, true, false]);
			expect(launcher()?.querySelector(".ss-toolbar-mode-toggle")).not.toBeNull();
			expect(header().querySelector(".ss-toolbar-mode-toggle")).toBeNull();
		});

		it("docks a compact sheet to the side when a small phone turns mid-edit, keeping the field's focus", () => {
			start({ coarse: true, width: 320, height: 568 });
			selectInClipMode();
			properties().click();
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
			properties().click();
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

			properties().click();
			expect([sheet()?.hidden, docked(), document.activeElement]).toEqual([false, true, sheet()]);

			done().click();
			expect([sheet()?.hidden, docked()]).toEqual([true, false]);
		});

		it("becomes the docked pane when unfolded mid-edit, keeping the field's focus and the bar in place", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			xField().focus();

			turn(820, 1180);

			expect(root.dataset["ssTier"]).toBe("touch-wide");
			expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), launcher()]).toEqual(["side", false, true, null]);
			expect(header().querySelector(".ss-toolbar-mode-toggle")).not.toBeNull();
			expect(document.activeElement).toBe(xField());

			xField().blur();

			expect(clipBar().parentElement?.classList.contains("ss-properties-body")).toBe(true);
			expect(sheet()?.hidden).toBe(false);
		});

		it("leaves nothing behind once disposed", () => {
			start({ coarse: true });

			ui.dispose();

			expect(root.querySelector(".ss-properties, .ss-properties-launcher")).toBeNull();
		});
	});

	describe("on a tablet", () => {
		it("puts the actions after the pane's tabs, keeping Undo and Redo while nothing is selected and Delete only while a clip's properties show", () => {
			start({ coarse: true, width: 1180, height: 820 });
			const shown = () => actions().map(button => !button.hidden);
			expect([title().textContent, shown()]).toEqual(["Canvas settings", [true, true, false]]);

			selectInClipMode();
			expect([...header().children].map(child => child.classList[0])).toEqual([
				"ss-toolbar-mode-toggle",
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
		])("docks the pane at %i px wide while a clip is in clip mode, with the mode tabs in its header and no launcher", (width, height) => {
			start({ coarse: true, width, height });
			selectInClipMode();

			expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), launcher()]).toEqual(["side", false, true, null]);
			expect(sheet()?.querySelector(".ss-properties-body > .ss-clip-toolbar.visible")).not.toBeNull();
			expect(header().querySelector(".ss-toolbar-mode-toggle")).not.toBeNull();
			expect([done().hidden, header().querySelector<HTMLElement>(".ss-properties-title")?.hidden]).toEqual([true, true]);
			expect(document.activeElement).toBe(document.body);
		});

		it("shows the edit's size, background and frame rate in the docked pane while nothing is selected, titled in place of the tabs", () => {
			start({ coarse: true, width: 1180, height: 820 });

			expect([sheet()?.dataset["position"], sheet()?.hidden, docked(), canvasSettings().hidden]).toEqual(["side", false, true, false]);
			expect([...canvasSettings().querySelectorAll<HTMLInputElement>("input:checked")].map(input => input.value)).toEqual([
				"1920x1080",
				"#000000",
				"25"
			]);
			expect([tabs()?.hidden, title().hidden, title().textContent, sheet()?.getAttribute("aria-label")]).toEqual([
				true,
				false,
				"Canvas settings",
				"Canvas settings"
			]);
			expect(stripSettings()).toEqual([]);
		});

		it("swaps the settings for the clip bar while a clip is in clip mode, giving the strip its settings back, and swaps back on deselect", () => {
			start({ coarse: true, width: 1180, height: 820 });

			selectInClipMode();
			expect([canvasSettings().hidden, clipBar().classList.contains("visible"), tabs()?.hidden, title().hidden]).toEqual([true, true, false, true]);
			expect(sheet()?.getAttribute("aria-label")).toBe("Clip timing and position");
			expect(stripSettings()).toEqual(["resolution", "background", "fps"]);

			events.emit(EditEvent.SelectionCleared);
			expect([canvasSettings().hidden, clipBar().classList.contains("visible"), tabs()?.hidden]).toEqual([false, false, true]);
			expect(stripSettings()).toEqual([]);
		});

		it("keeps the pane docked on deselect and on its header's asset tab, which shows the image's properties, so the stage never moves", () => {
			start({ coarse: true, width: 1180, height: 820 });
			expect(docked()).toBe(true);
			setStageInset.mockClear();
			selectInClipMode();

			events.emit(EditEvent.SelectionCleared);
			expect([sheet()?.hidden, canvasSettings().hidden]).toEqual([false, false]);

			select(0);
			expect([sheet()?.hidden, canvasSettings().hidden]).toEqual([false, true]);

			modeTab(header(), "asset").click();
			expect([sheet()?.hidden, canvasSettings().hidden, title().hidden, sheet()?.getAttribute("aria-label")]).toEqual([
				false,
				true,
				true,
				"Asset properties"
			]);
			expect(mediaBar()).not.toBeNull();
			expect(setStageInset).not.toHaveBeenCalledWith(false);
		});

		it.each([...MEDIA, ...TEXT, ...GENERATED])(
			"swaps the edit's settings for %s properties in the docked pane, and back on deselect, with the stage held",
			type => {
				start({ coarse: true, width: 1180, height: 820 });
				setStageInset.mockClear();

				selectAsset(type);
				expect([canvasSettings().hidden, tabs()?.hidden, title().hidden, sheet()?.getAttribute("aria-label")]).toEqual([
					true,
					false,
					true,
					"Asset properties"
				]);
				expect(assetBar()).not.toBeNull();

				events.emit(EditEvent.SelectionCleared);
				expect([canvasSettings().hidden, assetBar()]).toEqual([false, null]);
				expect(setStageInset).not.toHaveBeenCalled();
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
				const bar = assetBar()!;
				const popups = () => [...bar.querySelectorAll<HTMLElement>("[data-popup]")];
				const names = {
					svg: ["Opacity", "Scale", "Transition", "Effect"],
					"text-to-image": ["Prompt", "Generation width", "Generation height", "Fit", "Opacity", "Scale", "Transition", "Effect"],
					"text-to-speech": ["Speech text", "Voice", "Volume", "Fade"]
				}[type]!;
				expect(
					popups().map(popup => [
						popup.getAttribute("role"),
						popup.getAttribute("aria-label"),
						popup.previousElementSibling!.getAttribute("tabindex"),
						popup.previousElementSibling!.getAttribute("aria-hidden")
					])
				).toEqual(names.map(name => ["group", name, "-1", "true"]));

				popups().forEach(popup => (popup.previousElementSibling as HTMLElement).click());
				await new Promise(requestAnimationFrame);
				expect([bar.querySelectorAll("[data-popup].visible, [data-action].active").length, document.activeElement]).toEqual([0, document.body]);

				coarse = false;
				changed(POINTER);
				expect(bar.querySelectorAll("[role], [aria-label], [tabindex], [aria-hidden]")).toHaveLength(0);
			}
		);

		it.each(GENERATED)(
			"follows an undo and a redo of the selected %s clip in the pane, each list keeping its nodes and the user's own edits their tab and marks",
			type => {
				start({ coarse: true, width: 1180, height: 820 });
				selectAsset(type, 1);
				const bar = assetBar()!;
				const value = (selector: string) => bar.querySelector<HTMLInputElement>(selector)!.value;
				const OPTION_KEYS = ["tab", "effect", "effectType", "dimWidth", "dimHeight", "fit", "value", "audioFade"];
				const marked = (selector: string) =>
					[...bar.querySelectorAll<HTMLElement>(selector)].map(el => OPTION_KEYS.map(key => el.dataset[key]).find(option => option !== undefined));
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
							() => [value("[data-prompt-textarea]"), value(opacity), marked('[aria-current="true"]')],
							"[data-fit]",
							["A blue whale", "100", ["512", "512", "contain"]],
							["A red fox", "50", ["1024", "768", "cover"]],
							['[data-fit="none"]', '[data-dim-width="256"]'],
							["A blue whale", "100", ["256", "512", "none"]],
							opacity
						],
						"text-to-speech": [
							() => [value("[data-tts-textarea]"), value("[data-volume-slider]"), marked('[aria-current="true"]')],
							".ss-scrollable-list-item",
							["World", "50", ["Lucia", ""]],
							["Hello", "100", ["Hala", "fadeIn"]],
							['[data-value="Hala"]', '[data-audio-fade="fadeOut"]'],
							["World", "50", ["Hala", "fadeOut"]],
							"[data-volume-slider]"
						]
					} as Record<string, [() => unknown[], string, unknown[], unknown[], string[], unknown[], string]>
				)[type]!;
				const listed = bar.querySelector(item);
				expect(view()).toEqual(shown);

				clips["clip-1"] = GENERATED_CLIP[type]["clip-0"];
				events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
				expect(view()).toEqual(undone);
				clips["clip-1"] = GENERATED_CLIP[type]["clip-1"];
				events.emit(EditEvent.EditChanged, { source: "redo:setUpdatedClip" });
				expect(view()).toEqual(shown);

				picks.forEach(pick => bar.querySelector<HTMLElement>(pick)!.click());
				expect(view()).toEqual(picked);
				const slider = bar.querySelector<HTMLInputElement>(range)!;
				const edits = updateClip.mock.calls.length;
				slider.value = "30";
				slider.dispatchEvent(new Event("input"));
				expect(updateClip).toHaveBeenCalledTimes(edits + 1);
				expect(bar.querySelector(item)).toBe(listed);

				coarse = false;
				changed(POINTER);
				expect(bar.querySelectorAll("[aria-current]")).toHaveLength(0);
			}
		);

		it.each([
			["text-to-image", "[data-prompt-textarea]", "prompt", '[data-fit="none"]', '[data-dim-width="256"]'],
			["text-to-speech", "[data-tts-textarea]", "text", '[data-audio-fade="fadeOut"]', '[data-value="Matthew"]']
		])(
			"keeps the %s field as the user typed it through the bar's own edits, refills it from others while unfocused, marks a pick made while focused, and drops typing still waiting on an undo",
			(type, selector, key, button, pick) => {
				jest.useFakeTimers();
				start({ coarse: true, width: 1180, height: 820 });
				selectAsset(type, 1);
				const field = assetBar()!.querySelector<HTMLTextAreaElement>(selector)!;
				const typeIn = (text: string) => {
					field.value = text;
					field.dispatchEvent(new Event("input"));
				};

				// With the field unfocused and its typing still waiting to apply, a button's edit echoes
				typeIn("Hi");
				assetBar()!.querySelector<HTMLElement>(button)!.click();
				expect(field.value).toBe("Hi");
				jest.runOnlyPendingTimers();
				expect(updateClip).toHaveBeenLastCalledWith(0, 1, expect.objectContaining({ asset: expect.objectContaining({ [key]: "Hi" }) }));
				const [own, other] = [GENERATED_CLIP[type]["clip-1"], GENERATED_CLIP[type]["clip-0"]].map(
					clip => (clip.asset as Record<string, string>)[key]
				);
				clips["clip-1"] = GENERATED_CLIP[type]["clip-0"];
				events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });
				expect(field.value).toBe(other);

				field.focus();
				clips["clip-1"] = GENERATED_CLIP[type]["clip-1"];
				events.emit(EditEvent.EditChanged, { source: "commit:setUpdatedClip" });
				expect(field.value).toBe(other);
				// iOS keeps focus in the field through a tap on a row that can't take it
				assetBar()!.querySelector<HTMLElement>(pick)!.click();
				expect(assetBar()!.querySelector(pick)!.getAttribute("aria-current")).toBe("true");
				expect(assetBar()!.querySelectorAll('[aria-current="true"]')).toHaveLength(type === "text-to-speech" ? 2 : 3);

				// iOS keeps focus in the field through a tap on Undo, which drops the typing still waiting, or it would land after and clear the redo
				typeIn("Hi!");
				updateClip.mockClear();
				clips["clip-1"] = GENERATED_CLIP[type]["clip-1"];
				events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
				jest.runOnlyPendingTimers();
				expect([field.value, updateClip.mock.calls]).toEqual([own, []]);
				expect(document.activeElement).toBe(field);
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
			textBar()!.querySelector<HTMLButtonElement>('[data-action="size-up"]')!.click();
			expect(textField().value).toBe("Hi!");
			jest.runOnlyPendingTimers();
			expect(updateClip).toHaveBeenLastCalledWith(0, 1, expect.objectContaining({ asset: expect.objectContaining({ text: "Hi!" }) }));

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
			const item = () => textBar()!.querySelector(".ss-source-item");
			const listed = item();
			const slider = textBar()!.querySelector<HTMLInputElement>("[data-active-font-opacity]")!;

			slider.value = "50";
			slider.dispatchEvent(new Event("input"));
			expect(updateClip).toHaveBeenCalledTimes(1);
			expect(item()).toBe(listed);

			texts["clip-0"] = { ...TEXT_ASSET["clip-0"], src: undefined };
			events.emit(EditEvent.EditChanged, { source: "setUpdatedClip" });
			const unlinked = item();
			expect(unlinked).not.toBe(listed);

			sources.push({ asset: { type: "text-to-speech" } });
			events.emit(EditEvent.EditChanged, { source: "addClip" });
			expect(item()).not.toBe(unlinked);
		});

		it("marks the current weight, font and source for a screen reader in the pane, the font's mark following its row as the list recycles, and drops them with a mouse", async () => {
			const [first, second] = GOOGLE_FONTS;
			texts["clip-0"] = { ...TEXT_ASSET["clip-0"], font: { family: first.filename, weight: 700 } };
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-caption");
			await new Promise(requestAnimationFrame);
			const bar = textBar()!;
			const current = (selector: string) => [...bar.querySelectorAll<HTMLElement>(`${selector}[aria-current="true"]`)];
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
			["weight-toggle", "caption-source-toggle", "font-toggle"].forEach(action =>
				bar.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click()
			);
			await new Promise(requestAnimationFrame);

			expect(bar.querySelectorAll(".ss-font-item")).not.toHaveLength(0);
			expect(bar.querySelectorAll("[aria-current]")).toHaveLength(0);
		});

		it("fills each selected caption's weight, size, sources, font list and colour in the pane without opening them, focusing none", async () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-caption");
			const bar = textBar()!;
			const shown = () => [
				[...bar.querySelectorAll<HTMLElement>(".ss-toolbar-weight-item.active")].map(item => item.dataset["weight"]),
				bar.querySelector<HTMLInputElement>("[data-size-input]")!.value,
				[...bar.querySelectorAll(".ss-source-item.active")].map(item => item.textContent),
				bar.querySelector<HTMLInputElement>("[data-font-color-popup] [data-color-input]")!.value
			];
			expect(bar.querySelector("[data-font-popup] .ss-font-picker")).not.toBeNull();
			expect(shown()).toEqual([["700"], "48", ["interview · Video · Track 2 · Clip 1"], "#ff0000"]);

			select(1);
			await new Promise(requestAnimationFrame);

			expect(shown()).toEqual([["300"], "72", ["None (placeholder)"], "#00ff00"]);
			expect(document.activeElement).toBe(document.body);
		});

		it("holds the pane docked and the text field's focus while a keyboard shortens the viewport", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("rich-text");
			textField().focus();

			turn(1180, 400);

			expect([sheet()?.dataset["position"], docked(), document.activeElement]).toEqual(["side", true, textField()]);
		});

		it.each([
			["image", "scale"],
			["svg", "opacity"],
			["text-to-image", "scale"],
			["text-to-speech", "volume"]
		])("commits a %s clip's %s drag in the pane as one history entry", (type, popup) => {
			// The clip is JSON data; jsdom does not provide structuredClone.
			globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset(type);
			const range = assetBar()!.querySelector<HTMLInputElement>(`[data-popup="${popup}"] input[type="range"]`)!;

			range.dispatchEvent(new Event("pointerdown"));
			["40", "60"].forEach(value => {
				range.value = value;
				range.dispatchEvent(new Event("input"));
			});
			range.dispatchEvent(new Event("change"));

			expect(commitClipUpdate).toHaveBeenCalledTimes(1);
			expect(updateClip).not.toHaveBeenCalled();
		});

		it("drops an SVG corner radius being typed when an undo lands in the pane, showing the undone radius and committing nothing on blur", () => {
			globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("svg", 1);
			const radius = assetBar()!.querySelector<HTMLInputElement>("[data-corner-radius-input]")!;

			radius.focus();
			radius.value = "30";
			radius.dispatchEvent(new Event("input"));
			clips["clip-1"] = GENERATED_CLIP["svg"]["clip-0"];
			events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
			radius.blur();

			expect([radius.value, commitClipUpdate.mock.calls]).toEqual(["12", []]);
		});

		it("puts back an SVG corner radius being typed when an undo of another clip lands in the pane, committing nothing on blur", () => {
			globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("svg", 1);
			const radius = assetBar()!.querySelector<HTMLInputElement>("[data-corner-radius-input]")!;

			radius.focus();
			radius.value = "30";
			radius.dispatchEvent(new Event("input"));
			events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
			radius.blur();

			expect([clips["clip-1"].asset, radius.value, commitClipUpdate.mock.calls]).toEqual([
				expect.objectContaining({ src: svg("#00ff00", 4) }),
				"4",
				[]
			]);
		});

		it("keeps an audio clip's duck section current in the pane without opening it", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("audio");

			expect(mediaBar()!.querySelector(".ss-duck-empty")?.textContent).toBe("No other audio or video clips");
		});

		it("hides speed while the audio ducks, giving a screen reader the reason on its label, and shows it again once ducking stops", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectAsset("audio");
			const locked = () => [...root.querySelectorAll<HTMLElement>(LOCKED)].map(section => section.dataset["popup"]);
			const speed = () => mediaBar()!.querySelector<HTMLButtonElement>('[data-action="speed"]')!;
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

		it("switches the docked pane to the asset tab on a double tap, leaving focus where it was", () => {
			start({ coarse: true, width: 1180, height: 820 });
			selectInClipMode();

			doubleTap();

			expect(sheet()?.hidden).toBe(false);
			expect(mediaBar()).not.toBeNull();
			expect(modeTab(header(), "asset").classList.contains("active")).toBe(true);
			expect(document.activeElement).toBe(document.body);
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

		it("opens the generate bar in the sheet from the launcher's generate tab, titled Generate, with the launcher still up", () => {
			start({ coarse: true });
			select(0);

			modeTab(launcher()!, "generate").click();

			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([false, false]);
			expect([generateBar().parentElement, generateBar().classList.contains("visible"), mediaBar()]).toEqual([body(), true, null]);
			expect([title().textContent, sheet()?.getAttribute("aria-label")]).toEqual(["Generate", "Generate"]);
			expect(inGenerateBar<HTMLInputElement>("[data-prompt-input]").value).toBe("A red fox");
			expect(document.activeElement).toBe(sheet());
		});

		it("selects a clip still to generate on its generate tab, and Properties opens the sheet on its generate bar", () => {
			start({ coarse: true });
			assetType = "text-to-image";
			clips = { ...GENERATED_CLIP["text-to-image"] };
			select(0);
			expect([launcher()?.hidden, sheet()?.hidden]).toEqual([false, true]);
			expect(modeTab(launcher()!, "generate").classList.contains("active")).toBe(true);

			properties().click();

			expect([generateBar().parentElement, generateBar().classList.contains("visible")]).toEqual([body(), true]);
			expect(title().textContent).toBe("Generate");
		});

		it("lists the models under the model button in the sheet, a tap opening and closing the list and a pick or another tab closing it", () => {
			start({ coarse: true });
			select(0);
			modeTab(launcher()!, "generate").click();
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
			modeTab(launcher()!, "asset").click();
			modeTab(launcher()!, "generate").click();
			expect(disclosure()).toEqual([false, "false"]);
		});

		it("brings the model list into view as a tap opens it, since a landscape phone's short sheet would open it below the fold", () => {
			const scrollIntoView = jest.spyOn(HTMLElement.prototype, "scrollIntoView");
			start({ coarse: true });
			select(0);
			modeTab(launcher()!, "generate").click();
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
			modeTab(launcher()!, "generate").click();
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
			modeTab(launcher()!, "generate").click();
			done().click();

			doubleTap();

			const generate = inGenerateBar<HTMLButtonElement>('[data-action="generate"]');
			expect([sheet()?.hidden, title().textContent, generate.disabled, generate.textContent?.trim()]).toEqual([
				false,
				"Generate",
				true,
				"Generating…"
			]);
			generate.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
			expect(generateClip).not.toHaveBeenCalled();
		});

		it("hands Options to the host from the sheet", () => {
			start({ coarse: true });
			select(0);
			modeTab(launcher()!, "generate").click();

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
			modeTab(launcher()!, "generate").click();
			const generate = inGenerateBar<HTMLButtonElement>('[data-action="generate"]');
			expect(generate.disabled).toBe(false);

			generation = state;
			status = pendingStatus;
			events.emit(event, { clipId: "clip-0" });

			const error = inGenerateBar("[data-generate-error]");
			expect([generate.disabled, generate.textContent?.trim(), error.hidden, inGenerateBar("[data-generate-note]").textContent]).toEqual(expected);
			if (!error.hidden) expect(error.textContent).toBe("The model timed out");
		});

		it("shows the generate bar in the docked pane from the header's generate tab", () => {
			start({ coarse: true, width: 1180, height: 820 });
			select(0);

			modeTab(header(), "generate").click();

			expect([sheet()?.hidden, docked(), launcher()]).toEqual([false, true, null]);
			expect([generateBar().parentElement, generateBar().classList.contains("visible"), tabs()?.hidden]).toEqual([body(), true, false]);
		});

		it("with a mouse, floats the generate bar in the canvas, its model list toggling with no disclosure state, and keeps a prompt typed through an undo", () => {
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
			expect(updateClip).toHaveBeenLastCalledWith(0, 0, { asset: expect.objectContaining({ prompt: "A red fox at dusk" }) });
		});
	});

	it("with a mouse, adds no header actions and keeps each bar's own trash", () => {
		start({ coarse: false, height: 900 });
		selectInClipMode();

		expect(document.querySelector(".ss-properties-action")).toBeNull();
		root.querySelector<HTMLButtonElement>(".ss-clip-toolbar.visible .ss-toolbar-delete-btn")!.click();
		expect(deleteClip).toHaveBeenCalledWith(0, 0);
	});

	it("with a mouse, keeps X's typed text through an undo and commits it on blur", () => {
		globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
		start({ coarse: false, height: 900 });
		selectInClipMode();
		const x = root.querySelector<HTMLInputElement>(".ss-clip-toolbar.visible .ss-value-field__input")!;
		x.focus();
		x.value = "120";

		clips["clip-0"] = { offset: { x: 0.25, y: 0 } };
		events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });
		expect(x.value).toBe("120");

		x.blur();
		expect(updateClipInDocument).toHaveBeenCalledWith("clip-0", { offset: { x: 120 / 1920, y: 0 } });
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

	it("with a mouse, floats the clip bar in the canvas with no panel or launcher", () => {
		start({ coarse: false, height: 900 });
		selectInClipMode();

		expect(root.querySelector(".ss-properties, .ss-properties-launcher")).toBeNull();
		expect(clipBar().parentElement).toBe(root);
		expect(clipBar().classList.contains("visible")).toBe(true);
		expect(setStageInset).not.toHaveBeenCalled();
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
