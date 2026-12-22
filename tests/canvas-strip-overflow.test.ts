/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EventEmitter } from "@core/events/event-emitter";
import { CanvasToolbar } from "@core/ui/canvas-toolbar";
import { LayoutTierObserver } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";

import contextOf from "./helpers/plugin-context";

const POINTER = "(pointer: coarse)";
const ORIENTATION = "(orientation: landscape)";
const HOSTS = [
	{ id: "title", icon: "<svg></svg>", tooltip: "Add title" },
	{ id: "logo", icon: "<svg></svg>", tooltip: "Add logo" }
];
// The section the merge-fields plugin adds
const MERGE_FIELDS = { id: "merge-fields:variables", label: "Merge Fields", icon: "<svg></svg>", view: { mount: () => {}, dispose: () => {} } };

// A control is 44 px plus its 2 px gap, a divider 1 px plus 12 px of margin and its gap. n parts have n - 1 gaps, so the 10 px of padding and border is 8 here.
const ITEM = 46;
const RULE = 15;
const CHROME = 8;
// Eight controls and two dividers: the four tools, three zoom buttons and More
const FULL = CHROME + 8 * ITEM + 2 * RULE;

describe("canvas strip overflow", () => {
	let coarse: boolean;
	let landscape: boolean;
	let rootWidth: number;
	let rootHeight: number;
	let mediaListeners: Map<string, Set<() => void>>;
	let resizeCallbacks: Set<() => void>;
	let root: HTMLDivElement;
	let observer: LayoutTierObserver;
	let ui: UIController;
	let edit: Edit;
	let zoomBy: jest.Mock;
	let originalRect: typeof Element.prototype.getBoundingClientRect;
	let originalObserver: typeof ResizeObserver;

	const resized = () => [...resizeCallbacks].forEach(callback => callback());
	const settled = () =>
		new Promise<void>(resolve => {
			setTimeout(resolve);
		});
	const toolbar = () => root.querySelector<HTMLElement>(".ss-canvas-toolbar")!;
	const label = (text: string) => toolbar().querySelector<HTMLButtonElement>(`[aria-label="${text}"]`)!;
	const trigger = (action: string) => toolbar().querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
	const shown = (el: Element | null) => !!el && !(el as HTMLElement).hidden;
	const menuItems = () => [...document.body.querySelectorAll<HTMLButtonElement>('.ss-action-menu [role="menuitem"]')];
	const moreLabels = () => {
		label("More").click();
		const labels = menuItems().map(item => item.textContent);
		label("More").click();
		return labels;
	};
	const zoomShown = () => [...toolbar().querySelectorAll(".ss-canvas-zoom button")].filter(shown).map(button => button.getAttribute("aria-label"));
	const tool = (name: string) => (name === "variables" ? toolbar().querySelector(`[data-section="${MERGE_FIELDS.id}"]`) : trigger(name));
	const toolsShown = () => ["resolution", "background", "fps", "variables"].filter(name => shown(tool(name)));

	/** Dividers with no control on a side, or beside another divider */
	const orphans = (): number => {
		const isRule = (part: Element) => part.classList.contains("ss-canvas-toolbar-divider");
		const drawn = [...toolbar().children].filter(
			part =>
				shown(part) &&
				!part.classList.contains("ss-toolbar-drag-handle") &&
				(isRule(part) || !part.classList.contains("ss-canvas-toolbar-dropdown") || shown(part.querySelector("button")))
		);
		return drawn.filter((part, at) => isRule(part) && [drawn[at - 1], drawn[at + 1]].some(side => !side || isRule(side))).length;
	};

	/** The strip's size along its main axis: all it holds, held to the room unless the cap is lifted, as the browser would */
	function stripSize(strip: HTMLElement): DOMRect {
		const vertical = strip.dataset["layout"] === "strip-vertical";
		let natural = CHROME;
		[...strip.children].filter(shown).forEach(part => {
			if (part.classList.contains("ss-toolbar-drag-handle")) return;
			if (part.classList.contains("ss-canvas-toolbar-divider")) natural += RULE;
			else if (part.classList.contains("ss-canvas-toolbar-dropdown")) natural += shown(part.querySelector("button")) ? ITEM : 0;
			else if (part.classList.contains("ss-canvas-toolbar-zoom-slot")) natural += [...part.querySelectorAll("button")].filter(shown).length * ITEM;
			else natural += ITEM;
		});
		const claimed = (side: string): number => parseFloat(root.style.getPropertyValue(`--ss-stage-claim-${side}`)) || 0;
		const room = (vertical ? rootHeight : rootWidth - claimed("left") - claimed("right")) - 16;
		const size = (vertical ? strip.style.maxHeight : strip.style.maxWidth) === "none" ? natural : Math.min(natural, room);
		return (vertical ? { width: 54, height: size } : { width: size, height: 54 }) as DOMRect;
	}

	function start(options: { width?: number; stage?: number; landscape?: boolean; hosts?: boolean }): void {
		coarse = true;
		landscape = options.landscape ?? false;
		rootWidth = options.width ?? 390;
		rootHeight = options.stage ?? 340;
		observer = new LayoutTierObserver(root, root);
		zoomBy = jest.fn();
		const canvas = {
			setUIController: jest.fn(),
			getLayoutTier: () => observer,
			zoomBy,
			zoomToFit: jest.fn(),
			overlayContainer: {}
		};
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { format: "mp4", size: { width: 1920, height: 1080 } }
		});
		edit.areas.change("merge-fields", "canvas.settings", { kind: "add", item: MERGE_FIELDS });
		// The canvas publishes its tier and orientation, and this one is a stub
		edit.editorState.set({ tier: observer.tier, orientation: landscape ? "landscape" : "portrait" });
		ui = UIController.create(edit, canvas as never, { selectionHandles: false });
		if (options.hosts ?? true) HOSTS.forEach(button => ui.registerButton(button));
	}

	beforeEach(() => {
		mediaListeners = new Map();
		resizeCallbacks = new Set();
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
		originalObserver = globalThis.ResizeObserver;
		globalThis.ResizeObserver = jest.fn((callback: () => void) => {
			resizeCallbacks.add(callback);
			return { observe: jest.fn(), unobserve: jest.fn(), disconnect: () => resizeCallbacks.delete(callback) };
		}) as unknown as typeof ResizeObserver;
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => (landscape ? 390 : 844) });
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		root = document.querySelector<HTMLDivElement>("[data-shotstack-studio]")!;
		root.getBoundingClientRect = () => ({ width: rootWidth, height: rootHeight, top: 0, bottom: rootHeight }) as DOMRect;
		Object.defineProperty(root, "clientWidth", { configurable: true, get: () => 800 });
		Object.defineProperty(root, "clientHeight", { configurable: true, get: () => 400 });
		originalRect = Element.prototype.getBoundingClientRect;
		Element.prototype.getBoundingClientRect = function sized(this: Element): DOMRect {
			return this.matches(".ss-canvas-toolbar[data-layout]") ? stripSize(this as HTMLElement) : originalRect.call(this);
		};
	});

	afterEach(() => {
		ui?.dispose();
		observer?.dispose();
		edit?.dispose();
		Element.prototype.getBoundingClientRect = originalRect;
		globalThis.ResizeObserver = originalObserver;
		document.body.innerHTML = "";
		jest.restoreAllMocks();
	});

	describe("a portrait phone", () => {
		it("keeps every tool and lists only the host buttons in More when the strip has the room", () => {
			start({ width: FULL + 16 });

			expect([toolsShown(), zoomShown().length, moreLabels()]).toEqual([
				["resolution", "background", "fps", "variables"],
				3,
				["Add title", "Add logo"]
			]);
			expect(orphans()).toBe(0);
		});

		it("folds Merge fields into More, ahead of the host buttons, at 375 px", () => {
			start({ width: 375 });

			expect(toolsShown()).toEqual(["resolution", "background", "fps"]);
			expect(moreLabels()).toEqual(["Merge Fields", "Add title", "Add logo"]);
			expect(orphans()).toBe(0);
		});

		it("folds Frame rate too at 320 px, listing the folded tools in the strip's own order", () => {
			start({ width: 320 });

			expect(toolsShown()).toEqual(["resolution", "background"]);
			expect(moreLabels()).toEqual(["Frame rate", "Merge Fields", "Add title", "Add logo"]);
			expect(orphans()).toBe(0);
		});

		it("shows More for the folded tools alone when no host button is registered", () => {
			start({ width: 375, hosts: false });

			expect(shown(label("More"))).toBe(true);
			expect(moreLabels()).toEqual(["Merge Fields"]);
		});

		it("shows no More when everything fits and no host button is registered", () => {
			start({ width: FULL + 16, hosts: false });

			expect(shown(label("More"))).toBe(false);
		});

		it.each([140, 180, 220, 260, 300, 340, 380, 420])("never leaves a divider without a control on each side, at %i px", width => {
			start({ width });

			expect(orphans()).toBe(0);
		});

		it("opens a folded tool's popup from More, above the strip", () => {
			start({ width: 250 });
			expect(toolsShown()).toEqual([]);

			label("More").click();
			menuItems()[0].click();

			expect(toolbar().querySelector('[data-popup="resolution"]')?.classList.contains("visible")).toBe(true);
		});

		it("carries the zoom pair into More only when zoom and More can't fit otherwise, leaving Fit", () => {
			start({ width: 140 });

			expect(zoomShown()).toEqual(["Fit to screen"]);
			expect(moreLabels()).toEqual(["Resolution", "Background", "Frame rate", "Merge Fields", "Zoom out", "Zoom in", "Add title", "Add logo"]);
			expect(orphans()).toBe(0);
		});

		it("zooms from More without closing it, as a step worth repeating", () => {
			start({ width: 140 });

			label("More").click();
			menuItems()[4].click();
			menuItems()[4].click();

			expect(zoomBy).toHaveBeenCalledTimes(2);
			expect(menuItems()).toHaveLength(8);
		});
	});

	describe("a landscape phone", () => {
		const phone = { landscape: true, width: 844, stage: 285 };

		it("folds Merge fields into More when the column is taller than the stage, and keeps Canvas settings", () => {
			start(phone);

			expect(shown(label("Canvas settings"))).toBe(true);
			expect(toolsShown()).toEqual([]);
			expect(moreLabels()).toEqual(["Merge Fields", "Add title", "Add logo"]);
			expect(orphans()).toBe(0);
		});

		it("folds nothing when the column fits", () => {
			start({ ...phone, stage: CHROME + 6 * ITEM + 2 * RULE + 16 });

			expect(moreLabels()).toEqual(["Add title", "Add logo"]);
		});

		it("moves Canvas settings into More before the zoom pair does", () => {
			start({ ...phone, stage: 230 });

			expect(shown(label("Canvas settings"))).toBe(false);
			expect(zoomShown()).toHaveLength(3);
			expect(moreLabels()).toEqual(["Resolution", "Background", "Frame rate", "Merge Fields", "Add title", "Add logo"]);
			expect(orphans()).toBe(0);
		});

		it("holds More within the stage, scrolling its list, rather than letting it run off a short screen", () => {
			start(phone);

			label("More").click();

			const menu = document.querySelector<HTMLElement>(".ss-action-menu")!;
			expect([menu.style.maxHeight, menu.style.overflowY]).toEqual(["277px", "auto"]);
		});

		it("carries the zoom pair too on a stage only 169 px tall, leaving Fit and More", () => {
			start({ ...phone, stage: 169 });

			expect(zoomShown()).toEqual(["Fit to screen"]);
			expect(moreLabels()).toEqual(["Resolution", "Background", "Frame rate", "Merge Fields", "Zoom in", "Zoom out", "Add title", "Add logo"]);
			expect(orphans()).toBe(0);
		});
	});

	describe("when the room changes", () => {
		it("folds and unfolds as the root resizes", () => {
			start({ width: 390 });
			expect(toolsShown()).toEqual(["resolution", "background", "fps"]);

			rootWidth = 600;
			resized();
			expect(toolsShown()).toEqual(["resolution", "background", "fps", "variables"]);

			rootWidth = 320;
			resized();
			expect(toolsShown()).toEqual(["resolution", "background"]);
		});

		it("folds when a docked pane's room is written on the root, and unfolds when it is given back", async () => {
			// Under 640 px, so the strip still holds the settings a tablet's pane would take
			start({ width: 639 });
			expect(toolsShown()).toHaveLength(4);

			root.style.setProperty("--ss-stage-claim-right", "296px");
			await settled();
			expect(toolsShown()).toEqual(["resolution", "background"]);

			root.style.removeProperty("--ss-stage-claim-right");
			await settled();
			expect(toolsShown()).toHaveLength(4);
		});

		it("waits for a field to lose focus before it folds, as a keyboard resizes the root", () => {
			start({ width: 600 });
			const field = root.appendChild(document.createElement("input"));
			field.focus();

			rootWidth = 320;
			resized();
			expect(toolsShown()).toHaveLength(4);

			field.blur();
			expect(toolsShown()).toEqual(["resolution", "background"]);
		});

		it("measures again when a host button is registered or removed", () => {
			start({ width: 400, hosts: false });
			expect(shown(label("More"))).toBe(false);

			ui.registerButton(HOSTS[0]);
			expect([shown(label("More")), toolsShown()]).toEqual([true, ["resolution", "background", "fps"]]);

			ui.unregisterButton(HOSTS[0].id);
			expect([shown(label("More")), toolsShown()]).toEqual([false, ["resolution", "background", "fps", "variables"]]);
		});

		it("returns focus to More when a refold closes the menu that held it", () => {
			start({ width: 375 });
			label("More").click();
			expect(document.activeElement).toBe(menuItems()[0]);

			rootWidth = 320;
			resized();

			expect(menuItems()).toHaveLength(0);
			expect(document.activeElement).toBe(label("More"));
		});

		it("does not send focus to More once a refold has taken More away", () => {
			start({ width: 390, hosts: false });
			ui.registerButton(HOSTS[0]);
			label("More").click();
			expect(document.activeElement).toBe(menuItems()[0]);

			ui.unregisterButton(HOSTS[0].id);

			expect([shown(label("More")), menuItems().length]).toEqual([false, 0]);
			expect(document.activeElement).not.toBe(label("More"));
		});

		it("closes an open Canvas settings menu once a refold has taken its button away, and not before", () => {
			start({ landscape: true, width: 844, stage: 285 });
			label("Canvas settings").click();
			expect(menuItems()).toHaveLength(3);

			rootHeight = 270;
			resized();
			expect(menuItems()).toHaveLength(3);

			rootHeight = 230;
			resized();
			expect([shown(label("Canvas settings")), menuItems().length]).toEqual([false, 0]);
		});

		it("rebuilds an open More when what it lists changes", () => {
			start({ width: 375 });
			label("More").click();
			expect(menuItems()).toHaveLength(3);

			rootWidth = 320;
			resized();

			expect(menuItems()).toHaveLength(0);
			expect(moreLabels()).toEqual(["Frame rate", "Merge Fields", "Add title", "Add logo"]);
		});
	});

	describe("with the settings in a docked pane", () => {
		it.each(["strip", "strip-vertical"] as const)(
			"leaves them out of the %s, its Canvas settings button and More, even once nothing else fits",
			layout => {
				rootWidth = 60;
				rootHeight = 60;
				const standIn = {
					events: new EventEmitter<never>(),
					getOutputSize: () => ({ width: 1920, height: 1080 }),
					getOutputFps: () => 25,
					getTimelineBackground: () => "#000000"
				};
				const bar = new CanvasToolbar(standIn as never, contextOf(standIn));
				bar.mount(root);
				bar.setSections([MERGE_FIELDS]);
				bar.setLayout(layout);
				bar.setHostButtons([{ name: "title", label: "Add title" }], jest.fn());

				bar.setSettingsHidden(true);

				expect([toolsShown(), shown(label("Canvas settings"))]).toEqual([[], false]);
				expect(moreLabels()).toEqual(["Merge Fields", "Add title"]);
				expect(orphans()).toBe(0);
				bar.dispose();
			}
		);
	});

	describe("with a plugin's view in the strip", () => {
		/** A view holding one control, which the strip measures as one of its own */
		const install = () => {
			const control = document.createElement("button");
			control.textContent = "Captions";
			control.setAttribute("aria-label", "Captions");
			edit.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) =>
					areas.add("canvas.strip", { id: "captions", mount: container => container.append(control), dispose: () => {} })
			});
			return control;
		};

		it("the strip folds a plugin's strip view into More", () => {
			start({ width: FULL + 16 });
			const control = install();
			const folded = [toolbar().contains(control), toolsShown().length, zoomShown().length];

			label("More").click();
			const listed = [control.closest('.ss-action-menu [role="group"]') !== null, menuItems().map(item => item.textContent)];
			label("More").click();
			rootWidth = FULL + 16 + ITEM;
			resized();

			expect([folded, listed, toolbar().contains(control), moreLabels()]).toEqual([
				[false, 4, 3],
				[true, ["Add title", "Add logo"]],
				true,
				["Add title", "Add logo"]
			]);
		});

		it("names a folded view's group in More by the label of the element it mounts", () => {
			start({ width: FULL + 16 });
			const control = install();
			label("More").click();

			expect(control.closest('.ss-action-menu [role="group"]')?.getAttribute("aria-label")).toBe("Captions");
		});

		it("keeps a folded view in an open More through a refit, so a control in it is not pulled from under the user", () => {
			start({ width: FULL + 16 });
			const control = install();
			label("More").click();

			resized();
			document.dispatchEvent(new FocusEvent("focusout"));

			expect(control.closest('.ss-action-menu [role="group"]')).not.toBeNull();
		});
	});

	describe("once disposed", () => {
		it.each<[string, () => Promise<void> | void]>([
			["the root resizing", () => resized()],
			[
				"room written on the root",
				async () => {
					root.style.setProperty("--ss-stage-claim-right", "296px");
					await settled();
				}
			]
		])("ignores %s", async (_, fire) => {
			start({ width: 375 });
			const fit = jest.spyOn(CanvasToolbar.prototype, "fitStrip");
			ui.dispose();
			fit.mockClear();

			await fire();

			expect(fit).not.toHaveBeenCalled();
		});
	});
});
