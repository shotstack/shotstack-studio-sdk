/**
 * @jest-environment jsdom
 */

import { ACTION_BAR_BUTTON_COUNT, ActionBar, fitsToolbar } from "@timeline/components/action-bar/action-bar";
import { Timeline, type TimelineOptions } from "@timeline/timeline";

import { AssetLoadTracker } from "@core/events/asset-load-tracker";
import { EditEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { sec } from "@core/timing/types";

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";

type Tier = "compact" | "touch-wide" | "desktop";

const WIDTHS: Record<Tier, number> = { compact: 390, "touch-wide": 900, desktop: 1280 };

function createEdit() {
	const events = new EventEmitter();
	const config = { timeline: { tracks: [] } };
	return {
		events,
		canUndo: false,
		canRedo: false,
		undo: jest.fn().mockResolvedValue({ status: "success" }),
		redo: jest.fn().mockResolvedValue({ status: "success" }),
		assetLoader: { loadTracker: new AssetLoadTracker() },
		getInternalEvents: () => events,
		getResolvedEdit: () => config,
		getEdit: () => config,
		isClipSelected: () => false,
		selectClip: jest.fn(),
		clearSelection: jest.fn(),
		getClipGenerationState: () => undefined,
		getClipError: () => null,
		getPendingCaptures: () => ({ pending: 0, total: 0, progress: 1 }),
		getClipCaptureProgress: () => null,
		playbackTime: sec(0),
		totalDuration: sec(5),
		isPlaying: false
	};
}

const changed = (edit: ReturnType<typeof createEdit>) => edit.events.emit(EditEvent.EditChanged, { source: "test", timestamp: 0 });
const buttons = (bar: HTMLElement) => ({
	undo: bar.querySelector<HTMLButtonElement>('[data-action="undo"]')!,
	redo: bar.querySelector<HTMLButtonElement>('[data-action="redo"]')!
});
const status = (bar: HTMLElement) => bar.querySelector<HTMLElement>('[role="status"]')!;

describe("ActionBar", () => {
	let edit: ReturnType<typeof createEdit>;
	let bar: ActionBar;

	beforeEach(() => {
		edit = createEdit();
		bar = new ActionBar(edit as never);
		document.body.append(bar.element);
	});

	afterEach(() => {
		bar.dispose();
		jest.useRealTimers();
	});

	it("has Undo and Redo as labelled buttons", () => {
		const { undo, redo } = buttons(bar.element);

		expect([undo.tagName, redo.tagName]).toEqual(["BUTTON", "BUTTON"]);
		expect([undo.type, redo.type]).toEqual(["button", "button"]);
		expect([undo.getAttribute("aria-label"), redo.getAttribute("aria-label")]).toEqual(["Undo", "Redo"]);
		expect(undo.querySelector("svg")).not.toBeNull();
	});

	it("counts every button it builds toward where it fits", () => {
		expect(bar.element.querySelectorAll("button")).toHaveLength(ACTION_BAR_BUTTON_COUNT);
	});

	it("follows the history on every edit change", () => {
		const { undo, redo } = buttons(bar.element);
		expect([undo.getAttribute("aria-disabled"), redo.getAttribute("aria-disabled")]).toEqual(["true", "true"]);

		edit.canUndo = true;
		changed(edit);
		expect([undo.getAttribute("aria-disabled"), redo.getAttribute("aria-disabled")]).toEqual(["false", "true"]);

		edit.canUndo = false;
		edit.canRedo = true;
		changed(edit);
		expect([undo.getAttribute("aria-disabled"), redo.getAttribute("aria-disabled")]).toEqual(["true", "false"]);
	});

	it("reads the history it is created into", () => {
		edit.canUndo = true;
		const late = new ActionBar(edit as never);

		expect(buttons(late.element).undo.getAttribute("aria-disabled")).toBe("false");
		late.dispose();
	});

	it("undoes and redoes on a tap when the history allows it", () => {
		const { undo, redo } = buttons(bar.element);
		edit.canUndo = true;
		edit.canRedo = true;
		changed(edit);

		undo.click();
		expect([edit.undo.mock.calls.length, edit.redo.mock.calls.length]).toEqual([1, 0]);
		redo.click();
		expect([edit.undo.mock.calls.length, edit.redo.mock.calls.length]).toEqual([1, 1]);
	});

	it("takes a tap on a disabled button without calling the edit, and keeps the button a real, focusable one", () => {
		const { undo, redo } = buttons(bar.element);
		const registered = jest.fn();
		[undo, redo].forEach(button => button.addEventListener("click", registered));

		undo.click();
		redo.click();

		expect(registered).toHaveBeenCalledTimes(2);
		expect(edit.undo).not.toHaveBeenCalled();
		expect(edit.redo).not.toHaveBeenCalled();
		expect([undo.disabled, redo.disabled]).toEqual([false, false]);
	});

	it("warns, rather than throwing, when an undo fails", async () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		edit.undo.mockRejectedValue(new Error("boom"));
		edit.canUndo = true;
		changed(edit);

		buttons(bar.element).undo.click();
		await Promise.resolve();

		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it("marks its placement, and leaves the document when hidden", () => {
		bar.setPlacement("bottom");
		expect(bar.element.dataset["placement"]).toBe("bottom");
		expect(bar.element.isConnected).toBe(true);

		bar.setPlacement("hidden");
		expect(bar.element.isConnected).toBe(false);
	});

	describe("announce", () => {
		beforeEach(() => jest.useFakeTimers());

		it("keeps an empty live region rendered while idle", () => {
			expect(status(bar.element)).not.toBeNull();
			expect(status(bar.element).textContent).toBe("");
		});

		it("shows the message for 4 seconds", () => {
			bar.announce("Split the clip");
			expect(status(bar.element).textContent).toBe("Split the clip");

			jest.advanceTimersByTime(3999);
			expect(status(bar.element).textContent).toBe("Split the clip");
			jest.advanceTimersByTime(1);
			expect(status(bar.element).textContent).toBe("");
		});

		it("lets the latest message win and gives it a full 4 seconds", () => {
			bar.announce("first");
			jest.advanceTimersByTime(3000);
			bar.announce("second");

			jest.advanceTimersByTime(1000);
			expect(status(bar.element).textContent).toBe("second");
			jest.advanceTimersByTime(2999);
			expect(status(bar.element).textContent).toBe("second");
			jest.advanceTimersByTime(1);
			expect(status(bar.element).textContent).toBe("");
		});

		it("leaves no timer behind when disposed mid-announcement, and ignores a late one", () => {
			bar.announce("first");
			bar.dispose();

			expect(jest.getTimerCount()).toBe(0);
			expect(bar.element.isConnected).toBe(false);
			expect(status(bar.element).textContent).toBe("");

			bar.announce("late");
			expect(jest.getTimerCount()).toBe(0);
			expect(status(bar.element).textContent).toBe("");
		});
	});

	it("stops following the history once disposed", () => {
		const { undo } = buttons(bar.element);
		bar.dispose();

		edit.canUndo = true;
		changed(edit);

		expect(undo.getAttribute("aria-disabled")).toBe("true");
	});
});

describe("fitsToolbar", () => {
	it.each<[number, boolean, boolean]>([
		[600, true, false],
		[601, true, true],
		[600, false, false],
		[601, false, true]
	])("a %d px toolbar with coarse %s fits: %s", (toolbarWidth, coarse, fits) => {
		expect(fitsToolbar(toolbarWidth, coarse)).toBe(fits);
	});

	// The numbers it works from are the stylesheet's: the toolbar's 12px padding, the 576px container query, the
	// left section's calc(50% - 160px) cap, the bar's 8px gap and its 28px and 44px buttons.
	it("works from the stylesheet's own numbers", () => {
		expect(styles).toMatch(/@container ss-toolbar \(max-width: 576px\)/);
		expect(styles).toMatch(/\.ss-timeline-toolbar \{[^}]*padding: 12px;/);
		expect(styles).toMatch(/\.ss-toolbar-section:first-child \{[^}]*max-width: calc\(50% - 160px\);/);
		expect(styles).toMatch(/\.ss-action-bar \{[^}]*gap: 8px;/);
		expect(styles).toMatch(/\.ss-toolbar-btn \{[^}]*width: 28px;/);
		expect(styles).toMatch(/@media \(pointer: coarse\) \{\s*\.ss-action-bar \.ss-toolbar-btn \{[^}]*width: 44px;/);
	});
});

describe("Timeline action bar", () => {
	let coarse: boolean;
	let width: number;
	let layoutHeight: number;
	let pointerListeners: Set<() => void>;
	let observers: { callback: ResizeObserverCallback; observe: jest.Mock; disconnect: jest.Mock }[];
	let mounted: { timeline: Timeline; container: HTMLElement }[];

	const resizeContainer = () => observers.forEach(({ callback }) => callback([], {} as ResizeObserver));

	beforeEach(() => {
		coarse = true;
		width = WIDTHS["touch-wide"];
		layoutHeight = 800;
		pointerListeners = new Set();
		observers = [];
		mounted = [];

		// jsdom lays nothing out, so the toolbar is as wide as the container is told to be
		jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function toolbarRect(this: Element) {
			return (this.classList.contains("ss-timeline-toolbar") ? { width, height: 64 } : { width: 0, height: 0 }) as DOMRect;
		});

		window.matchMedia = jest.fn(
			(media: string) =>
				({
					media,
					get matches() {
						return media === "(pointer: coarse)" && coarse;
					},
					addEventListener: (_: string, listener: () => void) => pointerListeners.add(listener),
					removeEventListener: (_: string, listener: () => void) => pointerListeners.delete(listener)
				}) as unknown as MediaQueryList
		);
		global.ResizeObserver = class {
			observe = jest.fn();

			unobserve = jest.fn();

			disconnect = jest.fn();

			constructor(callback: ResizeObserverCallback) {
				observers.push({ callback, observe: this.observe, disconnect: this.disconnect });
			}
		} as unknown as typeof ResizeObserver;
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => layoutHeight });
	});

	afterEach(() => {
		mounted.forEach(({ timeline, container }) => {
			if (timeline.element.isConnected) timeline.dispose();
			container.remove();
		});
		jest.restoreAllMocks();
	});

	async function mount(tier: Tier, options?: TimelineOptions, toolbarWidth = WIDTHS[tier]) {
		coarse = tier !== "desktop";
		width = toolbarWidth;
		const edit = createEdit();
		const container = document.createElement("div");
		container.getBoundingClientRect = () => ({ width, height: 300 }) as DOMRect;
		document.body.append(container);
		const timeline = new Timeline(edit as never, container, options);
		await timeline.load();
		mounted.push({ timeline, container });
		return { edit, timeline, container };
	}

	const setTier = (tier: Tier) => {
		coarse = tier !== "desktop";
		width = WIDTHS[tier];
		pointerListeners.forEach(listener => listener());
		resizeContainer();
	};

	/** Where the bar sits: the timeline's own bottom row, the toolbar's left section, or nowhere */
	function where(timeline: Timeline): "bottom" | "toolbar" | "none" {
		const bars = timeline.element.querySelectorAll(".ss-action-bar");
		if (bars.length === 0) return "none";
		const [bar] = Array.from(bars);
		if (bars.length === 1 && bar.parentElement === timeline.element && timeline.element.lastElementChild === bar) return "bottom";
		if (bars.length === 1 && bar.parentElement === timeline.element.querySelector(".ss-timeline-toolbar .ss-toolbar-section:first-child"))
			return "toolbar";
		throw new Error(`Unexpected action bar position among ${bars.length}`);
	}

	it.each<[Tier, NonNullable<TimelineOptions["actionBar"]>, "bottom" | "toolbar" | "none"]>([
		["compact", "auto", "bottom"],
		["compact", "always", "bottom"],
		["compact", "never", "none"],
		["touch-wide", "auto", "toolbar"],
		["touch-wide", "always", "toolbar"],
		["touch-wide", "never", "none"],
		["desktop", "auto", "none"],
		["desktop", "always", "toolbar"],
		["desktop", "never", "none"]
	])("puts the bar for a %s layout with actionBar %s at: %s", async (tier, actionBar, expected) => {
		const { timeline } = await mount(tier, { actionBar });

		expect(where(timeline)).toBe(expected);
	});

	it("defaults to auto", async () => {
		const { timeline } = await mount("compact");

		expect(where(timeline)).toBe("bottom");
	});

	it("moves one element between tiers, without rebuilding it", async () => {
		const { timeline, container } = await mount("compact");
		const bar = timeline.element.querySelector(".ss-action-bar")!;

		setTier("touch-wide");
		expect(where(timeline)).toBe("toolbar");
		expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);

		setTier("desktop");
		expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(0);
		expect(bar.isConnected).toBe(false);

		setTier("compact");
		expect(where(timeline)).toBe("bottom");
		expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);
		expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(1);
	});

	describe("toolbar fit", () => {
		it("keeps two buttons in a 640px touch-wide toolbar", async () => {
			const { timeline } = await mount("touch-wide", undefined, 640);

			expect(where(timeline)).toBe("toolbar");
		});

		it("moves one element as the toolbar crosses the threshold, leaving it be otherwise", async () => {
			const { timeline, container } = await mount("desktop", { actionBar: "always" }, 640);
			const bar = timeline.element.querySelector<HTMLElement>(".ss-action-bar")!;
			expect(where(timeline)).toBe("toolbar");

			width = 560;
			resizeContainer();
			expect(where(timeline)).toBe("bottom");
			expect(bar.dataset["placement"]).toBe("bottom");

			width = 640;
			resizeContainer();
			expect(where(timeline)).toBe("toolbar");
			expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);
			expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(1);
		});

		it("keeps a focused button focused through a resize that moves nothing", async () => {
			const { timeline } = await mount("touch-wide");
			const { undo } = buttons(timeline.element);
			undo.focus();

			width = 901;
			resizeContainer();

			expect(document.activeElement).toBe(undo);
		});

		it("disconnects its toolbar observer on dispose", async () => {
			const { timeline } = await mount("touch-wide");
			const toolbar = timeline.element.querySelector(".ss-timeline-toolbar");
			const observer = observers.find(({ observe }) => observe.mock.calls.some(([target]) => target === toolbar))!;
			expect(observer).toBeDefined();
			expect(observer.disconnect).not.toHaveBeenCalled();

			timeline.dispose();

			expect(observer.disconnect).toHaveBeenCalledTimes(1);
		});

		it("observes nothing for a desktop layout that shows no bar", async () => {
			await mount("desktop");

			expect(observers.flatMap(({ observe }) => observe.mock.calls.map(([target]) => (target as Element).className))).not.toContain(
				"ss-timeline-toolbar"
			);
		});
	});

	it("builds the bar when a desktop layout turns touch, and not before", async () => {
		const { timeline, edit } = await mount("desktop");
		const subscribe = jest.spyOn(edit.events, "on");
		expect(where(timeline)).toBe("none");

		setTier("compact");

		expect(where(timeline)).toBe("bottom");
		expect(subscribe).toHaveBeenCalledWith(EditEvent.EditChanged, expect.any(Function));
	});

	it("leaves a desktop timeline exactly as it is without a bar: no element, and nothing listening", async () => {
		const withAuto = await mount("desktop", { actionBar: "auto" });
		const never = await mount("desktop", { actionBar: "never" });

		expect(withAuto.timeline.element.outerHTML).toBe(never.timeline.element.outerHTML);
		expect(withAuto.timeline.element.querySelector("[class*='ss-action']")).toBeNull();
	});

	it("builds no bar and listens to no history for never", async () => {
		const edit = createEdit();
		const subscribe = jest.spyOn(edit.events, "on");
		const container = document.createElement("div");
		container.getBoundingClientRect = () => ({ width: WIDTHS.compact, height: 300 }) as DOMRect;
		const timeline = new Timeline(edit as never, container, { actionBar: "never" });
		mounted.push({ timeline, container });
		await timeline.load();
		setTier("touch-wide");

		expect(container.querySelector("[class*='ss-action']")).toBeNull();
		expect(subscribe.mock.calls.filter(([name]) => name === EditEvent.EditChanged)).toEqual([]);
	});

	it("follows the history through the timeline's own edit", async () => {
		const { timeline, edit } = await mount("compact");
		const { undo } = buttons(timeline.element);
		expect(undo.getAttribute("aria-disabled")).toBe("true");

		edit.canUndo = true;
		changed(edit);
		undo.click();

		expect(edit.undo).toHaveBeenCalledTimes(1);
	});

	it("leaves nothing mounted or listening after dispose", async () => {
		const { timeline, edit, container } = await mount("compact");
		const bar = timeline.element.querySelector<HTMLElement>(".ss-action-bar")!;
		const subscribe = jest.spyOn(edit.events, "on");

		timeline.dispose();
		setTier("touch-wide");
		edit.canUndo = true;
		changed(edit);

		expect(container.querySelector(".ss-action-bar")).toBeNull();
		expect(subscribe).not.toHaveBeenCalled();
		expect(buttons(bar).undo.getAttribute("aria-disabled")).toBe("true");
	});

	it("builds a fresh bar when loaded again after a dispose", async () => {
		const { timeline, container } = await mount("compact");
		const first = timeline.element.querySelector(".ss-action-bar");

		timeline.dispose();
		await timeline.load();

		expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(1);
		expect(container.querySelector(".ss-action-bar")).not.toBe(first);
	});

	describe("resize minimum", () => {
		const drag = (container: HTMLElement, divider: Element, toY: number) => {
			const event = (type: string, clientY: number) => new MouseEvent(type, { bubbles: true, button: 0, clientY });
			divider.dispatchEvent(event("pointerdown", 400));
			document.dispatchEvent(event("pointermove", toY));
			document.dispatchEvent(event("pointerup", toY));
			return container.style.height;
		};

		it("leaves room for a track above the bottom row", async () => {
			const { timeline, container } = await mount("compact");
			timeline.element.querySelector<HTMLElement>(".ss-action-bar")!.getBoundingClientRect = () => ({ height: 64 }) as DOMRect;

			expect(drag(container, timeline.element.querySelector(".ss-timeline-divider")!, 2000)).toBe("214px");
		});

		it.each<[Tier]>([["touch-wide"], ["desktop"]])("keeps the plain minimum when the bar is not at the bottom (%s)", async tier => {
			const { timeline, container } = await mount(tier);

			expect(drag(container, timeline.element.querySelector(".ss-timeline-divider")!, 2000)).toBe("150px");
		});
	});
});
