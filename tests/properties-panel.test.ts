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
	let setStageInset: jest.Mock;
	let setOutputSize: jest.Mock;
	let output: { width: number; height: number };

	const sheet = () => root.querySelector<HTMLElement>(".ss-properties");
	const launcher = () => root.querySelector<HTMLElement>(".ss-properties-launcher");
	const properties = () => launcher()!.querySelector<HTMLButtonElement>(".ss-properties-open")!;
	const done = () => sheet()!.querySelector<HTMLButtonElement>(".ss-properties-done")!;
	const clipBar = () => root.querySelector<HTMLElement>(".ss-clip-toolbar")!;
	const xField = () => sheet()!.querySelector<HTMLInputElement>(".ss-value-field__input")!;
	const changed = (media: string) => mediaListeners.get(media)?.forEach(listener => listener());
	const select = (clipIndex: number) => events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex });
	const docked = () => setStageInset.mock.calls.at(-1)?.[0];
	const header = () => sheet()!.querySelector<HTMLElement>(".ss-properties-header")!;
	const title = () => header().querySelector<HTMLElement>(".ss-properties-title")!;
	const tabs = () => header().querySelector<HTMLElement>(".ss-toolbar-mode-toggle");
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
		output = { width: 1920, height: 1080 };
		const clip = (id: string) => ({
			asset: { type: "image", src: "https://cdn.example/a.png" },
			start: 0,
			length: 4,
			offset: { x: OFFSETS[id], y: 0 }
		});
		const edit = {
			events,
			getInternalEvents: () => events,
			get size() {
				return output;
			},
			getOutputFps: () => 25,
			getTimelineBackground: () => "#000000",
			getSelectedClipInfo: () => null,
			playbackTime: 0,
			setOutputSize,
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
		ui = UIController.create(edit as never, canvas as never, { selectionHandles: false, maxPixels: options.maxPixels });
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

		it("keeps the pane docked on deselect and on its header's asset tab, showing the edit's settings, so the stage never moves", () => {
			start({ coarse: true, width: 1180, height: 820 });
			expect(docked()).toBe(true);
			setStageInset.mockClear();
			selectInClipMode();

			events.emit(EditEvent.SelectionCleared);
			expect([sheet()?.hidden, canvasSettings().hidden]).toEqual([false, false]);

			select(0);
			expect([sheet()?.hidden, canvasSettings().hidden]).toEqual([false, true]);

			modeTab(header(), "asset").click();
			expect([sheet()?.hidden, canvasSettings().hidden, title().hidden, title().textContent]).toEqual([false, false, false, "Canvas settings"]);
			expect(root.querySelector(".ss-media-toolbar.visible")).not.toBeNull();
			expect(setStageInset).not.toHaveBeenCalledWith(false);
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
	});

	it("with a mouse, floats the clip bar in the canvas with no panel or launcher", () => {
		start({ coarse: false, height: 900 });
		selectInClipMode();

		expect(root.querySelector(".ss-properties, .ss-properties-launcher")).toBeNull();
		expect(clipBar().parentElement).toBe(root);
		expect(clipBar().classList.contains("visible")).toBe(true);
		expect(setStageInset).not.toHaveBeenCalled();
	});
});
