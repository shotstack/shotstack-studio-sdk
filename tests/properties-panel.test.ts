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

import { EditEvent } from "../src/core/events/edit-events";
import { EventEmitter } from "../src/core/events/event-emitter";
import { LayoutTierObserver } from "../src/core/ui/layout-tier";
import { UIController } from "../src/core/ui/ui-controller";

const POINTER = "(pointer: coarse)";
const ORIENTATION = "(orientation: landscape)";
// Offsets are fractions of the 1920 px output width, so X reads 192 and 480
const OFFSETS: Record<string, number> = { "clip-0": 0.1, "clip-1": 0.25 };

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

	const sheet = () => root.querySelector<HTMLElement>(".ss-properties");
	const launcher = () => root.querySelector<HTMLElement>(".ss-properties-launcher");
	const properties = () => launcher()!.querySelector<HTMLButtonElement>(".ss-properties-open")!;
	const done = () => sheet()!.querySelector<HTMLButtonElement>(".ss-properties-done")!;
	const clipBar = () => root.querySelector<HTMLElement>(".ss-clip-toolbar")!;
	const xField = () => sheet()!.querySelector<HTMLInputElement>(".ss-value-field__input")!;
	const changed = (media: string) => mediaListeners.get(media)?.forEach(listener => listener());
	const select = (clipIndex: number) => events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex });
	const modeTab = (scope: Element, mode: string) => scope.querySelector<HTMLButtonElement>(`.ss-toolbar-mode-btn[data-mode="${mode}"]`)!;

	function start(options: { coarse: boolean; width?: number; height?: number }): void {
		coarse = options.coarse;
		rootWidth = options.width ?? 390;
		viewportHeight = options.height ?? 844;
		observer = new LayoutTierObserver(root, root);
		const canvas = {
			setUIController: jest.fn(),
			getContentBounds: () => ({ left: 100, right: 500, top: 50, bottom: 350 }),
			getLayoutTier: () => observer,
			zoomBy: jest.fn(),
			zoomToFit: jest.fn(),
			overlayContainer: {}
		};
		events = new EventEmitter();
		const clip = (id: string) => ({
			asset: { type: "image", src: "https://cdn.example/a.png" },
			start: 0,
			length: 4,
			offset: { x: OFFSETS[id], y: 0 }
		});
		const edit = {
			events,
			getInternalEvents: () => events,
			size: { width: 1920, height: 1080 },
			getOutputFps: () => 25,
			getTimelineBackground: () => "#000000",
			getSelectedClipInfo: () => null,
			playbackTime: 0,
			setOutputSize: jest.fn(),
			setOutputFps: jest.fn(),
			setTimelineBackground: jest.fn(),
			getResolvedClip: (_track: number, clipIndex: number) => clip(`clip-${clipIndex}`),
			getResolvedClipById: clip,
			getDocumentClip: () => ({ start: 0, length: 4 }),
			getClipId: (_track: number, clipIndex: number) => `clip-${clipIndex}`,
			getClipGenerationState: () => undefined,
			getPlayerClip: () => null,
			getClip: () => null,
			getDocument: () => ({ getFonts: () => [], getClipBinding: () => null }),
			getFontMetadata: () => new Map(),
			getMergeFieldForProperty: () => null,
			hasAssetGenerator: () => false,
			mergeFields: { getAll: () => [] },
			canDeleteClip: () => true,
			// The delete command clears the selection before it removes the clip
			deleteClip: jest.fn(async () => events.emit(EditEvent.SelectionCleared))
		};
		ui = UIController.create(edit as never, canvas as never, { selectionHandles: false });
	}

	/** Select an image and switch to clip mode from its own asset bar, as a user would. */
	function selectInClipMode(): void {
		select(0);
		modeTab(root.querySelector(".ss-media-toolbar.visible")!, "clip").click();
	}

	beforeEach(() => {
		landscape = false;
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

		it("closes when the clip is deleted from inside it, leaving no stale content", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			sheet()!.querySelector<HTMLButtonElement>(".ss-toolbar-delete-btn")!.click();

			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);
			expect(root.querySelector(".ss-clip-toolbar.visible")).toBeNull();
		});

		it("hides the launcher and closes the sheet when its asset tab brings back the asset bar", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();

			modeTab(launcher()!, "asset").click();

			expect([sheet()?.hidden, launcher()?.hidden]).toEqual([true, true]);
			expect(root.querySelector(".ss-media-toolbar.visible")).not.toBeNull();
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

		it("holds the sheet while a field has focus and the tier turns touch-wide, then returns the bar once focus leaves", () => {
			start({ coarse: true });
			selectInClipMode();
			properties().click();
			xField().focus();

			rootWidth = 820;
			window.dispatchEvent(new Event("resize"));

			expect(root.dataset["ssTier"]).toBe("touch-wide");
			expect(sheet()?.isConnected && !sheet()?.hidden).toBe(true);
			expect(clipBar().parentElement?.classList.contains("ss-properties-body")).toBe(true);

			xField().blur();

			expect([sheet(), launcher()]).toEqual([null, null]);
			expect(clipBar().parentElement).toBe(root);
		});

		it("leaves nothing behind once disposed", () => {
			start({ coarse: true });

			ui.dispose();

			expect(root.querySelector(".ss-properties, .ss-properties-launcher")).toBeNull();
		});
	});

	it.each([
		["with a mouse", { coarse: false, height: 900 }],
		["on a tablet", { coarse: true, width: 820, height: 1180 }]
	])("%s, floats the clip bar in the canvas with no panel or launcher", (_, options) => {
		start(options);
		selectInClipMode();

		expect(root.querySelector(".ss-properties, .ss-properties-launcher")).toBeNull();
		expect(clipBar().parentElement).toBe(root);
		expect(clipBar().classList.contains("visible")).toBe(true);
	});
});
