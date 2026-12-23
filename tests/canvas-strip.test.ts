/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import type { PluginAreas } from "@core/plugins";
import { CanvasToolbar } from "@core/ui/canvas-toolbar";
import { LayoutTierObserver } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";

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
	let edit: Edit;

	// Stands in for the canvas, but publishes the raw orientation on purpose: the canvas holds it while a field has focus,
	// and this skips that hold so the focus guard in `followLayout`, which lays the strip out, is what these tests reach
	const publish = () => edit.editorState.set({ tier: observer.tier, orientation: landscape ? "landscape" : "portrait" });
	const changed = (media: string) => {
		publish();
		mediaListeners.get(media)?.forEach(listener => listener());
	};
	const toolbar = () => root.querySelector<HTMLElement>(".ss-canvas-toolbar")!;
	const label = (text: string) => toolbar().querySelector<HTMLButtonElement>(`[aria-label="${text}"]`);
	const zoomLabels = () => [...toolbar().querySelectorAll(".ss-canvas-zoom button")].map(button => button.getAttribute("aria-label"));
	const dividers = () => [...toolbar().querySelectorAll<HTMLElement>(":scope > .ss-canvas-toolbar-divider")].filter(rule => !rule.hidden);
	const menuItems = () => [...document.body.querySelectorAll<HTMLButtonElement>('.ss-action-menu [role="menuitem"]')];
	/** As the canvas reports a zoom, a pan or a resize */
	const frameMoved = () => edit.getInternalEvents().emit(InternalEvent.CanvasFrameChanged);

	/** `uiFirst` creates the UI before the canvas loads, which publishes the tier and then mounts the UI */
	function start(options: {
		coarse: boolean;
		landscape?: boolean;
		width?: number;
		height?: number;
		withoutMatchMedia?: boolean;
		uiFirst?: boolean;
	}): void {
		coarse = options.coarse;
		landscape = options.landscape ?? false;
		rootWidth = options.width ?? 390;
		viewportHeight = options.height ?? 844;
		observer = new LayoutTierObserver(root, root);
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { format: "mp4", size: { width: 1920, height: 1080 } }
		});
		// As the canvas restages on a claim, and an edit fitted along the strip's axis zooms with it
		edit.roomClaims.on(() => edit.editorState.set({ canvasZoom: 1 / (1 + edit.roomClaims.items().length) }));
		if (!options.uiFirst) publish();
		observer.subscribe(publish);
		const canvas = {
			setUIController: jest.fn(),
			setStageInset: jest.fn(),
			getFrame: () => ({ frame: { left: 100, right: 500, top: 50, bottom: 350 }, stage: { left: 0, top: 0, right: 800, bottom: 400 } }),
			getViewportContainer: () => undefined,
			getLayoutTier: () => observer,
			zoomBy: jest.fn(),
			zoomToFit: jest.fn(),
			overlayContainer: {}
		};
		edit.setCanvas(canvas as never);
		// After the tier observer, which reads it when built
		if (options.withoutMatchMedia) delete (window as Partial<Window>).matchMedia;
		const element = root.querySelector("canvas")!;
		if (options.uiFirst) element.remove();
		ui = UIController.create(edit, canvas as never, { selectionHandles: false });
		if (!options.uiFirst) return;
		publish();
		root.append(element);
		ui.mount(root);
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
		edit.dispose();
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

	it("zooms by a fifth and fits the edit from its buttons", () => {
		start({ coarse: true });
		["Zoom out", "Zoom in", "Fit to screen"].forEach(name => label(name)!.click());
		const { zoomBy, zoomToFit } = edit.getCanvas() as unknown as Record<string, jest.Mock>;

		expect([zoomBy.mock.calls, zoomToFit.mock.calls.length]).toEqual([[[1 / 1.2], [1.2]], 1]);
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
		const claimed = () => edit.roomClaims.items().map(({ side, px }) => [side, px]);

		it("is asked for along the bottom for the strip, and along the right for the vertical one", () => {
			start({ coarse: true });
			expect(claimed()).toEqual([["bottom", 62]]);

			landscape = true;
			changed(ORIENTATION);
			expect(claimed()).toEqual([["right", 62]]);
		});

		it.each([
			["after the canvas loaded", false],
			["before the canvas loads", true]
		])("is asked for once, by one strip, for a UI created %s, which leaves nothing laying it out once disposed", (_order, uiFirst) => {
			const mounts = jest.spyOn(CanvasToolbar.prototype, "mount");
			const fits = jest.spyOn(CanvasToolbar.prototype, "fitStrip");
			start({ coarse: true, uiFirst });
			const laidOut = [mounts.mock.calls.length, claimed(), toolbar().dataset["layout"], zoomLabels()];
			ui.dispose();
			fits.mockClear();
			document.dispatchEvent(new FocusEvent("focusout"));
			const refits = fits.mock.calls.length;
			jest.restoreAllMocks();

			expect([...laidOut, refits]).toEqual([1, [["bottom", 62]], "strip", ["Zoom out", "Fit to screen", "Zoom in"], 0]);
		});

		it("is asked for once per layout, not on every refit of the same one", () => {
			start({ coarse: true });
			const claim = jest.spyOn(edit.roomClaims, "add");

			changed(ORIENTATION);
			document.dispatchEvent(new FocusEvent("focusout"));
			ui.registerButton(BUTTONS[0]);

			expect([claim.mock.calls.length, claimed()]).toEqual([0, [["bottom", 62]]]);
		});

		it("is given back when a plugin takes the strip out as it hears the claim", () => {
			start({ coarse: false, height: 900 });
			const mount = jest.fn();
			edit.use({
				name: "acme-bare",
				setup: ({ unstable_areas: areas, unstable_state: state }) => {
					areas.add("canvas.strip", { id: "view", mount, dispose: () => {} });
					state.on(({ canvasZoom }) => canvasZoom === 0.5 && areas.remove("canvas", "canvas-settings:settings"));
				}
			});
			coarse = true;
			changed(POINTER);

			expect([root.querySelector(".ss-canvas-toolbar"), claimed(), mount.mock.calls.length]).toEqual([null, [], 0]);
		});

		it("is given back when the strip gives way to the sidebars, and never asked for on a desktop", () => {
			start({ coarse: true });

			coarse = false;
			changed(POINTER);
			expect(claimed()).toEqual([]);
			ui.dispose();
			observer.dispose();
			edit.dispose();

			start({ coarse: false, height: 900 });
			expect(claimed()).toEqual([]);
		});

		it.each([
			["along the bottom", false, "bottom"],
			["along the right", true, "right"]
		])("is given back when the controller goes with the strip %s", (_, isLandscape, side) => {
			start({ coarse: true, landscape: isLandscape, height: isLandscape ? 390 : 844 });
			expect(claimed()).toEqual([[side, 62]]);

			ui.dispose();

			expect(claimed()).toEqual([]);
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

	describe("with a kit standing in for ours", () => {
		const kit = (name: string) =>
			edit.use({ name: "acme-kit", setup: ({ unstable_replace: replace }) => replace(name, { name: `acme-${name}`, setup: () => {} }) });
		const turn = () => {
			landscape = !landscape;
			changed(ORIENTATION);
		};
		const claimed = () => edit.roomClaims.items().map(({ side, px }) => [side, px]);
		/** Builds the UI with no canvas in the root yet, so it mounts only when told */
		const startUnmounted = () => {
			root.querySelector("canvas")!.remove();
			start({ coarse: true });
		};

		it("gives the strip's room back with our settings, and keeps it back through a turn", () => {
			start({ coarse: true });

			kit("canvas-settings");
			const replaced = [root.querySelector(".ss-canvas-toolbar"), claimed()];
			turn();

			expect([replaced, [root.querySelector(".ss-canvas-toolbar"), claimed()]]).toEqual([
				[null, []],
				[null, []]
			]);
		});

		it("gives back the room the strip claims as it mounts, where a plugin takes it out as it hears so", () => {
			startUnmounted();
			edit.use({
				name: "acme-bare",
				setup: ({ unstable_areas: areas, unstable_state: state }) => {
					state.on(({ canvasZoom }) => canvasZoom === 0.5 && areas.remove("canvas", "canvas-settings:settings"));
				}
			});
			ui.mount(root);
			const taken = [root.querySelector(".ss-canvas-toolbar"), claimed()];
			turn();

			expect([taken, claimed()]).toEqual([[null, []], []]);
		});

		it("takes our zoom out of the strip, and keeps it out through a turn", () => {
			start({ coarse: true });

			kit("canvas-zoom");
			const replaced = toolbar().querySelectorAll(".ss-canvas-zoom").length;
			turn();

			expect([replaced, toolbar().querySelectorAll(".ss-canvas-zoom").length]).toEqual([0, 0]);
		});

		it("brings our settings back as the strip, with its room, when a kit installed before the UI mounted leaves", () => {
			startUnmounted();
			kit("canvas-settings");
			ui.mount(root);

			edit.removePlugin("acme-kit");

			expect([toolbar().dataset["layout"], claimed()]).toEqual(["strip", [["bottom", 62]]]);
		});

		it.each([
			["removes", (areas: PluginAreas) => areas.remove("canvas", "canvas-settings:settings")],
			["replaces", (areas: PluginAreas) => areas.replace("canvas", "canvas-settings:settings", { mount: () => {}, dispose: () => {} })]
		])("gives the strip's room back while a kit %s our settings view, through a turn, and takes it again when the kit leaves", (_way, takeOut) => {
			start({ coarse: true });

			edit.use({ name: "acme-kit", setup: ({ unstable_areas: areas }) => takeOut(areas) });
			const out = [root.querySelector(".ss-canvas-toolbar"), claimed()];
			turn();
			const turned = [root.querySelector(".ss-canvas-toolbar"), claimed()];
			edit.removePlugin("acme-kit");

			expect([out, turned, [toolbar().dataset["layout"], claimed()]]).toEqual([
				[null, []],
				[null, []],
				["strip-vertical", [["right", 62]]]
			]);
		});

		it("disposes a plugin's strip view while a kit takes our settings view out, and mounts it again when the kit leaves", () => {
			start({ coarse: true });
			const view = { mount: jest.fn(), dispose: jest.fn() };
			const calls = () => [view.mount.mock.calls.length, view.dispose.mock.calls.length];
			edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("canvas.strip", { id: "captions", ...view }) });
			const shown = calls();

			edit.use({ name: "acme-kit", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "canvas-settings:settings") });
			const out = calls();
			edit.removePlugin("acme-kit");

			expect([shown, out, calls()]).toEqual([
				[1, 0],
				[1, 1],
				[2, 1]
			]);
		});

		it("brings our zoom back once when a kit installed before the UI mounted leaves, through a turn", () => {
			startUnmounted();
			kit("canvas-zoom");
			ui.mount(root);

			edit.removePlugin("acme-kit");
			turn();

			expect(zoomLabels()).toEqual(["Zoom in", "Fit to screen", "Zoom out"]);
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
			frameMoved();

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
			frameMoved();
			expect(toolbar().style.left).toBe("512px");

			coarse = true;
			changed(POINTER);
			frameMoved();

			expect(toolbar().dataset["layout"]).toBe("strip");
			expect([toolbar().style.left, toolbar().style.top]).toEqual(["", ""]);
			expect(root.querySelector<HTMLElement>(".ss-asset-toolbar")?.style.left).toBe("40px");
		});

		it("host buttons show in the strip and emit `button:` events", () => {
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
