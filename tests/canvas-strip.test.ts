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
import { EventEmitter } from "../src/core/events/event-emitter";
import { CanvasToolbar } from "../src/core/ui/canvas-toolbar";
import { LayoutTierObserver } from "../src/core/ui/layout-tier";
import { UIController } from "../src/core/ui/ui-controller";

const POINTER = "(pointer: coarse)";
const ORIENTATION = "(orientation: landscape)";
const BUTTONS = [
	{ id: "title", icon: "<svg></svg>", tooltip: "Add title" },
	{ id: "logo", icon: "<svg></svg>", tooltip: "Add logo" }
];

describe("canvas strip", () => {
	let coarse: boolean;
	let landscape: boolean;
	let rootWidth: number;
	let viewportHeight: number;
	let mediaListeners: Map<string, Set<() => void>>;
	let root: HTMLDivElement;
	let observer: LayoutTierObserver;
	let ui: UIController;
	let setStageReserve: jest.Mock;
	let editorState: EditorStateStore;

	// Stands in for the canvas, but publishes the raw orientation on purpose: the canvas holds it while a field has focus,
	// and this skips that hold so the controller's own focus guard is what these tests reach
	const publish = () => editorState.set({ tier: observer.tier, orientation: landscape ? "landscape" : "portrait" });
	const changed = (media: string) => {
		publish();
		mediaListeners.get(media)?.forEach(listener => listener());
	};
	const toolbar = () => root.querySelector<HTMLElement>(".ss-canvas-toolbar")!;
	const label = (text: string) => toolbar().querySelector<HTMLButtonElement>(`[aria-label="${text}"]`);
	const zoomLabels = () => [...toolbar().querySelectorAll(".ss-canvas-zoom button")].map(button => button.getAttribute("aria-label"));
	const dividers = () => [...toolbar().querySelectorAll<HTMLElement>(":scope > .ss-canvas-toolbar-divider")].filter(rule => !rule.hidden);
	const menuItems = () => [...document.body.querySelectorAll<HTMLButtonElement>('.ss-action-menu [role="menuitem"]')];

	function start(options: { coarse: boolean; landscape?: boolean; width?: number; height?: number; withoutMatchMedia?: boolean }): void {
		coarse = options.coarse;
		landscape = options.landscape ?? false;
		rootWidth = options.width ?? 390;
		viewportHeight = options.height ?? 844;
		observer = new LayoutTierObserver(root, root);
		editorState = new EditorStateStore();
		publish();
		observer.subscribe(publish);
		setStageReserve = jest.fn();
		const canvas = {
			setUIController: jest.fn(),
			setStageInset: jest.fn(),
			setStageReserve,
			getContentBounds: () => ({ left: 100, right: 500, top: 50, bottom: 350 }),
			getLayoutTier: () => observer,
			zoomBy: jest.fn(),
			zoomToFit: jest.fn(),
			overlayContainer: {}
		};
		const events = new EventEmitter<never>();
		const edit = {
			events,
			editorState,
			getInternalEvents: () => events,
			plugins: { has: () => true, on: () => () => {} },
			areas: new Areas(),
			size: { width: 1920, height: 1080 },
			getOutputFps: () => 25,
			getTimelineBackground: () => "#000000",
			keyframes: { get: () => [], on: () => () => {} },
			getSelectedClipInfo: () => null,
			playbackTime: 0,
			setOutputSize: jest.fn(),
			setOutputFps: jest.fn(),
			setTimelineBackground: jest.fn(),
			// What the other toolbars read when they are built or mounted
			getResolvedClip: () => null,
			getPlayerClip: () => null,
			getClip: () => null,
			getClipId: () => null,
			getDocument: () => ({ getFonts: () => [], getClipBinding: () => null }),
			getFontMetadata: () => new Map(),
			getMergeFieldForProperty: () => null,
			hasAssetGenerator: () => false
		};
		// After the tier observer, which reads it when built
		if (options.withoutMatchMedia) delete (window as Partial<Window>).matchMedia;
		ui = UIController.create(edit as never, canvas as never, { selectionHandles: false });
	}

	beforeEach(() => {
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
		Object.defineProperty(root, "clientWidth", { configurable: true, get: () => 800 });
		Object.defineProperty(root, "clientHeight", { configurable: true, get: () => 400 });
	});

	afterEach(() => {
		ui.dispose();
		observer.dispose();
		document.body.innerHTML = "";
	});

	it("puts the zoom group in the toolbar, as − Fit +, on a portrait phone", () => {
		start({ coarse: true });

		expect(toolbar().dataset["layout"]).toBe("strip");
		expect([toolbar().getAttribute("role"), toolbar().getAttribute("aria-orientation")]).toEqual(["toolbar", "horizontal"]);
		expect(zoomLabels()).toEqual(["Zoom out", "Fit to screen", "Zoom in"]);
		expect(dividers().map(rule => rule.nextElementSibling?.className)).toEqual(["ss-canvas-toolbar-zoom-slot"]);
		expect(root.querySelector(":scope > .ss-canvas-zoom")).toBeNull();
		expect(label("Canvas settings")?.hidden).toBe(true);
		expect(toolbar().querySelector<HTMLElement>('[data-action="fps"]')?.hidden).toBe(false);
	});

	it("shows only zoom in the strip on a tablet with nothing selected, as the pane holds the settings", () => {
		start({ coarse: true, width: 820, height: 1180 });

		expect(observer.tier).toBe("touch-wide");
		expect(toolbar().dataset["layout"]).toBe("strip");
		expect(["resolution", "background", "fps"].filter(action => !toolbar().querySelector<HTMLElement>(`[data-action="${action}"]`)?.hidden)).toEqual(
			[]
		);
		expect(zoomLabels()).toEqual(["Zoom out", "Fit to screen", "Zoom in"]);
		expect([label("More")?.hidden, dividers()]).toEqual([true, []]);
	});

	it("goes vertical on a landscape phone, with + on top and one settings button that opens the popups", () => {
		start({ coarse: true, landscape: true, width: 844, height: 390 });

		expect(toolbar().dataset["layout"]).toBe("strip-vertical");
		expect(toolbar().getAttribute("aria-orientation")).toBe("vertical");
		expect(zoomLabels()).toEqual(["Zoom in", "Fit to screen", "Zoom out"]);
		expect(dividers()).toHaveLength(1);
		const folded = ["resolution", "background", "fps"].map(action => toolbar().querySelector<HTMLElement>(`[data-action="${action}"]`)!.hidden);
		expect([folded, label("Canvas settings")?.hidden]).toEqual([[true, true, true], false]);

		label("Canvas settings")!.click();
		expect(menuItems().map(item => item.textContent)).toEqual(["Resolution", "Background", "Frame rate"]);

		menuItems()[1].click();
		expect(document.body.querySelector(".ss-action-menu")).toBeNull();
		expect(toolbar().querySelector('[data-popup="background"]')?.classList.contains("visible")).toBe(true);
	});

	it("flips with the orientation while the tier stays compact, and waits for a field to lose focus", () => {
		start({ coarse: true });
		expect(toolbar().dataset["layout"]).toBe("strip");

		landscape = true;
		changed(ORIENTATION);
		expect(toolbar().dataset["layout"]).toBe("strip-vertical");

		const field = root.appendChild(document.createElement("input"));
		field.focus();
		landscape = false;
		changed(ORIENTATION);
		expect(toolbar().dataset["layout"]).toBe("strip-vertical");

		field.blur();
		expect(toolbar().dataset["layout"]).toBe("strip");
	});

	describe("room the stage leaves for it", () => {
		const reserved = () => setStageReserve.mock.calls.map(([side]) => side);

		it("is asked for along the bottom for the strip, and along the right for the vertical one", () => {
			start({ coarse: true });
			expect(reserved()).toEqual(["bottom"]);

			landscape = true;
			changed(ORIENTATION);
			expect(reserved()).toEqual(["bottom", "right"]);
		});

		it("is asked for once per layout, not on every refit of the same one", () => {
			start({ coarse: true });

			changed(ORIENTATION);
			document.dispatchEvent(new FocusEvent("focusout"));
			ui.registerButton(BUTTONS[0]);

			expect(reserved()).toEqual(["bottom"]);
		});

		it("is given back when the strip gives way to the sidebars, and never asked for on a desktop", () => {
			start({ coarse: true });

			coarse = false;
			changed(POINTER);
			expect(reserved()).toEqual(["bottom", null]);
			ui.dispose();
			observer.dispose();

			start({ coarse: false, height: 900 });
			expect(reserved()).toEqual([]);
		});

		it.each([
			["along the bottom", false, "bottom"],
			["along the right", true, "right"]
		])("is given back when the controller goes with the strip %s", (_, isLandscape, side) => {
			start({ coarse: true, landscape: isLandscape, height: isLandscape ? 390 : 844 });
			expect(setStageReserve).toHaveBeenLastCalledWith(side);

			ui.dispose();

			expect(setStageReserve).toHaveBeenLastCalledWith(null);
		});
	});

	describe("once disposed", () => {
		const signals: Array<[string, () => void]> = [
			[
				"an orientation change",
				() => {
					landscape = true;
					changed(ORIENTATION);
				}
			],
			[
				"focus leaving a field",
				() => {
					landscape = true;
					document.dispatchEvent(new FocusEvent("focusout"));
				}
			],
			[
				"a tier change",
				() => {
					coarse = false;
					changed(POINTER);
				}
			],
			["a registered button", () => ui.registerButton(BUTTONS[0])]
		];

		afterEach(() => jest.restoreAllMocks());

		it.each(signals)("ignores %s", (_, fire) => {
			start({ coarse: true });
			const setLayout = jest.spyOn(CanvasToolbar.prototype, "setLayout");
			const setHostButtons = jest.spyOn(CanvasToolbar.prototype, "setHostButtons");
			ui.dispose();
			setLayout.mockClear();
			setHostButtons.mockClear();

			fire();

			expect([setLayout, setHostButtons].map(spy => spy.mock.calls.length)).toEqual([0, 0]);
		});
	});

	describe("popup room", () => {
		const open = (action: string) => {
			toolbar().querySelector<HTMLElement>(`[data-action="${action}"]`)!.click();
			return toolbar().querySelector<HTMLElement>(`[data-popup="${action}"]`)!.style.getPropertyValue("--ss-popup-room");
		};

		it("stops an upward popup short of the stage's top edge, which a wrapped strip leaves close", () => {
			start({ coarse: true });
			root.getBoundingClientRect = () => ({ top: 20, width: 390, height: 300 }) as DOMRect;
			toolbar().getBoundingClientRect = () => ({ top: 212 }) as DOMRect;

			expect(open("resolution")).toBe("174px");
		});

		it("keeps a leftward popup inside the stage's height", () => {
			start({ coarse: true, landscape: true, width: 844, height: 390 });
			root.getBoundingClientRect = () => ({ top: 0, width: 844, height: 285 }) as DOMRect;

			label("Canvas settings")!.click();
			menuItems()[0].click();

			expect(toolbar().querySelector<HTMLElement>('[data-popup="resolution"]')?.style.getPropertyValue("--ss-popup-room")).toBe("269px");
		});

		it("leaves a sidebar popup to the stylesheet", () => {
			start({ coarse: false, height: 900 });

			expect(open("resolution")).toBe("");
		});
	});

	describe("with a mouse", () => {
		it("keeps the sidebars, their positions and the toolbar's own DOM", () => {
			start({ coarse: false, height: 900 });
			ui.updateToolbarPositions();

			expect(observer.tier).toBe("desktop");
			expect(toolbar().dataset["layout"]).toBeUndefined();
			expect(toolbar().hasAttribute("role")).toBe(false);
			expect(dividers()).toHaveLength(2);
			expect(toolbar().querySelector(".ss-canvas-zoom, .ss-canvas-toolbar-zoom-slot, [aria-label]")).toBeNull();
			expect(root.querySelector(":scope > .ss-canvas-zoom")).not.toBeNull();
			expect([toolbar().style.left, toolbar().style.top]).toEqual(["512px", "200px"]);
			expect(root.querySelector<HTMLElement>(".ss-asset-toolbar")?.style.left).toBe("40px");
		});

		it("lists registered buttons in the sidebar and gives the toolbar no More", () => {
			start({ coarse: false, height: 900 });

			BUTTONS.forEach(button => ui.registerButton(button));

			expect([...root.querySelectorAll(".ss-asset-toolbar-btn")].map(button => button.getAttribute("data-button-id"))).toEqual(["title", "logo"]);
			expect(label("More")).toBeNull();
		});

		it("keeps the sidebars, and lists registered buttons there, on a host without matchMedia such as jsdom", () => {
			start({ coarse: false, height: 900, withoutMatchMedia: true });
			BUTTONS.forEach(button => ui.registerButton(button));

			expect(toolbar().dataset["layout"]).toBeUndefined();
			expect(root.querySelector(":scope > .ss-canvas-zoom")).not.toBeNull();
			expect([...root.querySelectorAll(".ss-asset-toolbar-btn")].map(button => button.getAttribute("data-button-id"))).toEqual(["title", "logo"]);
		});
	});

	describe("on a touch screen", () => {
		it("leaves the sidebars alone, and clears a position they were given before the tier changed", () => {
			start({ coarse: false, height: 900 });
			ui.updateToolbarPositions();
			expect(toolbar().style.left).toBe("512px");

			coarse = true;
			changed(POINTER);
			ui.updateToolbarPositions();

			expect(toolbar().dataset["layout"]).toBe("strip");
			expect([toolbar().style.left, toolbar().style.top]).toEqual(["", ""]);
			expect(root.querySelector<HTMLElement>(".ss-asset-toolbar")?.style.left).toBe("40px");
		});

		it("lists registered buttons in More and clicks them through, with no More until there are some", () => {
			start({ coarse: true });
			const clicked = jest.fn();
			ui.on("button:logo", clicked);
			expect(label("More")?.hidden).toBe(true);

			BUTTONS.forEach(button => ui.registerButton(button));
			expect(label("More")?.hidden).toBe(false);
			label("More")!.click();
			expect(menuItems().map(item => item.textContent)).toEqual(["Add title", "Add logo"]);

			menuItems()[1].click();
			expect(clicked).toHaveBeenCalledTimes(1);

			BUTTONS.forEach(({ id }) => ui.unregisterButton(id));
			expect(label("More")?.hidden).toBe(true);
		});

		it("rebuilds the More menu when the buttons change after it was built", () => {
			start({ coarse: true });
			ui.registerButton(BUTTONS[0]);
			label("More")!.click();
			expect(menuItems().map(item => item.textContent)).toEqual(["Add title"]);

			ui.registerButton(BUTTONS[1]);
			expect(menuItems()).toHaveLength(0);

			label("More")!.click();
			expect(menuItems().map(item => item.textContent)).toEqual(["Add title", "Add logo"]);
		});

		it("returns a vertical strip to the sidebars when the pointer becomes a mouse", () => {
			start({ coarse: true, landscape: true, width: 844, height: 390 });
			BUTTONS.forEach(button => ui.registerButton(button));
			const popupButtons = () =>
				["resolution", "background", "fps"].map(action => toolbar().querySelector<HTMLElement>(`[data-action="${action}"]`)!.hidden);
			expect(popupButtons()).toEqual([true, true, true]);

			coarse = false;
			changed(POINTER);

			expect(toolbar().dataset["layout"]).toBeUndefined();
			expect(["role", "aria-label", "aria-orientation"].map(name => toolbar().hasAttribute(name))).toEqual([false, false, false]);
			expect(popupButtons()).toEqual([false, false, false]);
			expect(dividers()).toHaveLength(2);
			expect([label("Canvas settings")?.hidden, label("More")?.hidden]).toEqual([true, true]);
			expect(toolbar().querySelector(".ss-canvas-zoom")).toBeNull();
			expect(root.querySelector(":scope > .ss-canvas-zoom")).not.toBeNull();
			expect([toolbar().style.left, toolbar().style.top]).toEqual(["512px", "200px"]);
		});
	});
});
