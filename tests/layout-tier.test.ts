/**
 * @jest-environment jsdom
 */

import { Areas } from "../src/core/areas";
import { EditorStateStore } from "../src/core/editor-state";
import { Timeline } from "../src/components/timeline/timeline";
import { LayoutTierObserver } from "../src/core/ui/layout-tier";
import pluginRegistries from "./helpers/plugin-registries";

describe("LayoutTierObserver", () => {
	let coarse: boolean;
	let containerWidth: number;
	let layoutHeight: number;
	let pointerListeners: Set<() => void>;
	let resizeContainer: () => void;
	let observe: jest.Mock;
	let disconnect: jest.Mock;
	let visualViewport: EventTarget & { height: number };
	let root: HTMLElement;
	let container: HTMLElement;
	let observer: LayoutTierObserver;

	beforeEach(() => {
		coarse = true;
		containerWidth = 900;
		layoutHeight = 800;
		pointerListeners = new Set();
		observe = jest.fn();
		disconnect = jest.fn();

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
			constructor(callback: ResizeObserverCallback) {
				resizeContainer = () => callback([], this as unknown as ResizeObserver);
			}

			observe = observe;

			unobserve = jest.fn();

			disconnect = disconnect;
		} as unknown as typeof ResizeObserver;

		// The layout viewport, by either of its usual readings
		Object.defineProperty(window, "innerHeight", { configurable: true, get: () => layoutHeight });
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => layoutHeight });
		visualViewport = Object.assign(new EventTarget(), { height: 800 });
		Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport });

		root = document.createElement("div");
		container = document.createElement("div");
		container.getBoundingClientRect = () => ({ width: containerWidth, height: 300 }) as DOMRect;
	});

	afterEach(() => {
		observer?.dispose();
	});

	const pointerChanges = () => pointerListeners.forEach(listener => listener());

	it.each([
		["coarse", 639, 800, "compact"],
		["coarse", 640, 800, "touch-wide"],
		["coarse", 900, 470, "compact"],
		["coarse", 900, 480, "touch-wide"],
		["fine", 320, 400, "desktop"],
		["fine", 1280, 900, "desktop"]
	])("a %s pointer, a %d px container and a %d px tall viewport make %s", (pointer, width, height, tier) => {
		coarse = pointer === "coarse";
		containerWidth = width;
		layoutHeight = height;
		observer = new LayoutTierObserver(root, container);

		expect(observer.tier).toBe(tier);
		expect(root.dataset["ssTier"]).toBe(tier);
	});

	it("follows a container resize and a pointer change, telling subscribers", () => {
		observer = new LayoutTierObserver(root, container);
		const listener = jest.fn();
		const unsubscribe = observer.subscribe(listener);
		expect(observe.mock.calls).toEqual([[container]]);

		containerWidth = 600;
		resizeContainer();
		expect(root.dataset["ssTier"]).toBe("compact");
		expect(listener).toHaveBeenLastCalledWith("compact");

		coarse = false;
		pointerChanges();
		expect(root.dataset["ssTier"]).toBe("desktop");
		expect(listener).toHaveBeenLastCalledWith("desktop");

		unsubscribe();
		coarse = true;
		pointerChanges();
		expect(observer.tier).toBe("compact");
		expect(listener).toHaveBeenCalledTimes(2);
	});

	it("follows a layout viewport that turns short", () => {
		observer = new LayoutTierObserver(root, container);
		layoutHeight = 390;
		window.dispatchEvent(new Event("resize"));

		expect(root.dataset["ssTier"]).toBe("compact");
	});

	it("ignores an on-screen keyboard shrinking the visual viewport", () => {
		observer = new LayoutTierObserver(root, container);
		const listener = jest.fn();
		observer.subscribe(listener);

		visualViewport.height = 300;
		visualViewport.dispatchEvent(new Event("resize"));
		window.dispatchEvent(new Event("resize"));
		resizeContainer();

		expect(root.dataset["ssTier"]).toBe("touch-wide");
		expect(listener).not.toHaveBeenCalled();
	});

	it("holds its height verdict while a field has focus, as some WebViews shrink the layout viewport for the keyboard", () => {
		const [name, notes] = [document.createElement("input"), document.createElement("textarea")];
		document.body.append(name, notes);
		observer = new LayoutTierObserver(root, container);
		name.focus();

		layoutHeight = 400;
		window.dispatchEvent(new Event("resize"));
		expect(root.dataset["ssTier"]).toBe("touch-wide");

		containerWidth = 600;
		resizeContainer();
		expect(root.dataset["ssTier"]).toBe("compact");
		containerWidth = 900;
		resizeContainer();
		expect(root.dataset["ssTier"]).toBe("touch-wide");

		notes.focus();
		expect(root.dataset["ssTier"]).toBe("touch-wide");

		notes.blur();
		expect(root.dataset["ssTier"]).toBe("compact");
		name.remove();
		notes.remove();
	});

	it.each([
		["radio", false],
		["color", false],
		["range", false],
		["checkbox", false],
		["number", true],
		["search", true]
	])("follows the viewport with a focused %s input only while it raises no keyboard (held: %s)", (type, held) => {
		const field = document.body.appendChild(Object.assign(document.createElement("input"), { type }));
		observer = new LayoutTierObserver(root, container);
		field.focus();

		layoutHeight = 400;
		window.dispatchEvent(new Event("resize"));

		expect(root.dataset["ssTier"]).toBe(held ? "touch-wide" : "compact");
		field.remove();
	});

	it("holds it through a window blur, which leaves the field focused", () => {
		const field = document.body.appendChild(document.createElement("input"));
		observer = new LayoutTierObserver(root, container);
		field.focus();

		layoutHeight = 400;
		field.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
		window.dispatchEvent(new Event("resize"));
		expect(document.activeElement).toBe(field);
		expect(root.dataset["ssTier"]).toBe("touch-wide");

		field.blur();
		expect(root.dataset["ssTier"]).toBe("compact");
		field.remove();
	});

	it("stops observing and clears its mark when disposed", () => {
		observer = new LayoutTierObserver(root, container);
		const listener = jest.fn();
		observer.subscribe(listener);
		observer.dispose();

		expect(disconnect).toHaveBeenCalled();
		expect(pointerListeners.size).toBe(0);
		expect(root.dataset["ssTier"]).toBeUndefined();

		layoutHeight = 390;
		window.dispatchEvent(new Event("resize"));
		const field = document.body.appendChild(document.createElement("input"));
		field.focus();
		field.blur();
		field.remove();
		expect(listener).not.toHaveBeenCalled();
		expect(root.dataset["ssTier"]).toBeUndefined();
	});

	it("marks a mounted timeline with the tier of the container it mounts in, until disposed", async () => {
		const events = { on: jest.fn(), off: jest.fn() };
		const edit = {
			events,
			assetLoader: { loadTracker: events },
			areas: new Areas(),
			editorState: new EditorStateStore(),
			...pluginRegistries(),
			getInternalEvents: () => events,
			getResolvedEdit: () => ({ timeline: { tracks: [] } }),
			getEdit: () => ({ timeline: { tracks: [] } }),
			getPendingCaptures: () => ({ pending: 0, total: 0, progress: 1 }),
			getSelectedClipInfo: () => null
		};
		const timeline = new Timeline(edit as never, container);
		await timeline.load();

		expect(timeline.element.dataset["ssTier"]).toBe("touch-wide");
		expect(observe).toHaveBeenCalledWith(container);

		timeline.dispose();
		expect(disconnect).toHaveBeenCalled();
		expect(pointerListeners.size).toBe(0);
	});
});
