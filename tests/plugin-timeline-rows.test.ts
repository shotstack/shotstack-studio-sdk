/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { PluginLayouts } from "@core/layouts";
import type { PluginContext, StudioPlugin } from "@core/plugins";
import { AssetLoader } from "@loaders/asset-loader";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";
import { ImageSource, Texture } from "pixi.js";

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";
import stubMatchMedia from "./helpers/match-media";

type Tier = "compact" | "touch-wide" | "desktop";

const WIDTHS: Record<Tier, number> = { compact: 390, "touch-wide": 1100, desktop: 1280 };
const PPS = 50;
const RULER = 32;
/** Where the scroller sits on the page */
const LEFT = 40;
const TOP = 100;

let edit: Edit;
let timeline: Timeline;
let context: PluginContext;
let tier: Tier;
/** What the rows have between the ruler and the timeline's bottom */
let height: number;
let footerHeight: number;
let pointerListeners: Set<() => void>;
let observers: Map<ResizeObserverCallback, Set<Element>>;

const part = (selector: string) => timeline.element.querySelector<HTMLElement>(selector)!;
const scroller = () => part(".ss-timeline-tracks");
const rowElements = () => [...timeline.element.querySelectorAll<HTMLElement>(".ss-track")];
const number = (element: Element, property: string) => parseFloat((element as HTMLElement).style.getPropertyValue(property)) || 0;
/** Each row as the stylesheet lays it out: under the content's top padding, one after the other */
const rows = () => {
	let top = number(part(".ss-tracks-content"), "--ss-tracks-top");
	return rowElements().map(row => {
		const laid = { top, height: number(row, "height") };
		top += laid.height;
		return laid;
	});
};
const heights = () => rows().map(row => row.height);
const tops = () => rows().map(row => row.top);

/** jsdom does no layout, so these are the boxes the stylesheet gives */
function box(this: Element): DOMRect {
	const origin = number(timeline.element, "--ss-timeline-padding");
	if (this.classList.contains("ss-timeline-tracks")) return DOMRect.fromRect({ x: LEFT, y: TOP, width: WIDTHS[tier], height });
	if (this.classList.contains("ss-ruler-tracks-wrapper"))
		return DOMRect.fromRect({ x: LEFT, y: TOP - RULER, width: WIDTHS[tier], height: height + RULER });
	if (this.classList.contains("ss-timeline-ruler")) return DOMRect.fromRect({ x: LEFT, y: TOP - RULER, width: WIDTHS[tier], height: RULER });
	const row = this.classList.contains("ss-clip") && this.parentElement ? rows()[rowElements().indexOf(this.parentElement)] : undefined;
	if (!row) return new DOMRect();
	return DOMRect.fromRect({
		x: LEFT + origin + number(this, "--clip-start") * PPS - scroller().scrollLeft,
		y: TOP + row.top + 4 - scroller().scrollTop,
		width: number(this, "--clip-length") * PPS,
		height: row.height - 8
	});
}

beforeEach(() => {
	tier = "desktop";
	height = 300;
	footerHeight = 0;
	pointerListeners = new Set();
	observers = new Map();
	stubMatchMedia(media => media === "(pointer: coarse)" && tier !== "desktop", pointerListeners);
	global.ResizeObserver = class {
		private readonly seen = new Set<Element>();

		constructor(callback: ResizeObserverCallback) {
			observers.set(callback, this.seen);
		}

		observe = (element: Element) => this.seen.add(element);

		unobserve = (element: Element) => this.seen.delete(element);

		disconnect = () => this.seen.clear();
	} as unknown as typeof ResizeObserver;
	Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 800 });
	jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(box);
	const measured = (selector: string, value: () => number) =>
		function measure(this: Element) {
			return this.classList.contains(selector) ? value() : 0;
		};
	jest.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(measured("ss-timeline-tracks", () => WIDTHS[tier]));
	jest.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(measured("ss-timeline-tracks", () => height));
	jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function measure(this: HTMLElement) {
		return this.classList.contains("ss-timeline-footer") ? footerHeight : number(this, "height");
	});
	Object.assign(Element.prototype, { setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => true });
	document.elementFromPoint = () => scroller();
	// So the edit needs no network
	jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
	jest.spyOn(AssetLoader.prototype, "load").mockImplementation(async () => {
		const resource = document.createElement("canvas");
		return new Texture({ source: new ImageSource({ resource }) });
	});
});

afterEach(() => {
	timeline.dispose();
	edit.dispose();
	document.body.replaceChildren();
	jest.restoreAllMocks();
	["setPointerCapture", "releasePointerCapture", "hasPointerCapture"].forEach(name => Reflect.deleteProperty(Element.prototype, name));
});

const image = (start: number): Clip => ({ asset: { type: "image", src: "https://example.com/a.png" }, start, length: 2 });
const shape = (start: number): Clip => ({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 100, height: 100 } }, start, length: 2 });
/** Of a type with no row height of its own */
const speech = (start: number): Clip => ({ asset: { type: "text-to-speech", text: "Hello", voice: "Matthew" }, start, length: 2 });

/** A plugin on a real edit under a real timeline */
async function mount(tracks: Clip[][], on: Tier = "desktop"): Promise<void> {
	tier = on;
	edit = new Edit({ timeline: { tracks: tracks.map(clips => ({ clips })) }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	await edit.load();
	context = edit.use({ name: "acme-test", setup: given => given });
	const container = document.body.appendChild(document.createElement("div"));
	container.getBoundingClientRect = () => DOMRect.fromRect({ width: WIDTHS[tier], height: height + 100 });
	timeline = new Timeline(edit, container, { actionBar: "never" });
	await timeline.load();
}

/** The browser reports new sizes to whoever watches the scroller, the footer or the container */
const resized = () => [...observers].forEach(([callback, seen]) => seen.size && callback([], {} as ResizeObserver));
const setTier = (next: Tier) => {
	tier = next;
	pointerListeners.forEach(listener => listener());
	resized();
};
/** A command runs through the queue */
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

const laying = (name: string, layouts: PluginLayouts): StudioPlugin => ({ name, setup: ({ unstable_setLayout: setLayout }) => setLayout(layouts) });
const ownTimeline: StudioPlugin = {
	name: "acme-timeline",
	setup: ({ unstable_areas: areas }) => areas.replace("timeline", "timeline", { mount: () => undefined, dispose: () => undefined })
};

function pointer(target: EventTarget, type: string, x = 0, y = 0, pointerType = "mouse"): void {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1 });
	Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType }, isPrimary: { value: true } });
	target.dispatchEvent(event);
}

/** The client x over a time, as the ruler shows it */
const xAt = (time: number) => LEFT + number(timeline.element, "--ss-timeline-padding") + time * PPS - scroller().scrollLeft;
/** The client y in the middle of a row */
const yIn = (row: number) => TOP + rows()[row].top + rows()[row].height / 2 - scroller().scrollTop;
const clipElement = (track: number, clip: number) => part(`.ss-clip[data-track-index="${track}"][data-clip-index="${clip}"]`);
const px = (selector: string, property: "top" | "height" | "left") => parseFloat(part(selector)?.style[property]);

/** Drags a clip by its start edge to a time at client `y`, and reads `during` before it lifts */
async function dragClip<Seen>(from: [number, number], time: number, y: number, during?: () => Seen): Promise<Seen | undefined> {
	const clip = clipElement(...from);
	const { left, top } = clip.getBoundingClientRect();
	pointer(clip, "pointerdown", left, top);
	pointer(document, "pointermove", xAt(time), y);
	const seen = during?.();
	pointer(document, "pointerup", xAt(time), y);
	await settle();
	return seen;
}

/** Drops a clip from a plugin's own element */
async function dropIn(clip: Clip, x: number, y: number): Promise<number[]> {
	const item = document.body.appendChild(document.createElement("div"));
	item.addEventListener("pointerdown", press => context.unstable_dragClip(press, clip));
	pointer(item, "pointerdown");
	pointer(document, "pointermove", x, y);
	const lit = rowElements().flatMap((row, at) => (row.classList.contains("drop-target") ? [at] : []));
	pointer(document, "pointerup", x, y);
	await settle();
	return lit;
}

/** Each track's clips, as type@start */
const tracks = () =>
	context.unstable_getTracks().map(clips => clips.map(({ asset, start }) => `${asset.type}@${Math.round(start * 100) / 100}`).join(" "));

const resizeRow = (row: number, by: number, during?: () => unknown): unknown => {
	const handle = rowElements()[row].querySelector(".ss-track-resize-handle")!;
	pointer(handle, "pointerdown", 0, 0);
	pointer(handle, "pointermove", 0, by);
	const seen = during?.();
	pointer(handle, "pointerup", 0, by);
	return seen;
};

/** What a rule of ours sets, outside any media query */
const declared = (selector: string): Record<string, string> => {
	const css = (styles as string).replace(/\/\*[\s\S]*?\*\//g, "");
	const body = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.:]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
	return Object.fromEntries(
		body
			.split(";")
			.map(line => line.split(/:(.*)/s).map(half => half.trim()))
			.filter(([name]) => name)
	);
};

describe("trackHeights", () => {
	it("rows take a layout's heights, and a drop lands on the row under the pointer", async () => {
		await mount([[image(0), image(2)], [shape(0)], [image(0)]]);
		edit.use(laying("acme-tall", { desktop: { trackHeights: { image: 100, shape: 60 } } }));
		const laid = heights();
		const ghost = await dragClip([0, 1], 4, yIn(2), () => px(".ss-drag-ghost", "height"));
		const dragged = tracks();
		await dropIn(shape(0), xAt(6), yIn(1));

		expect([laid, ghost, dragged, tracks()]).toEqual([
			[100, 60, 100],
			92,
			["image@0", "shape@0", "image@0 image@4"],
			["image@0", "shape@0 shape@6", "image@0 image@4"]
		]);
	});

	it("each type takes the layout set last, and a value that is no number keeps the one before", async () => {
		await mount([[image(0)], [shape(0)], [speech(0)]]);
		const ours = heights();
		edit.use(laying("acme-tall", { desktop: { trackHeights: { image: 100, shape: 60, default: 90 } } }));
		edit.use(laying("acme-taller", { desktop: { trackHeights: { image: 120, shape: NaN } } }));
		const both = heights();
		edit.use(laying("acme-odd", { desktop: { trackHeights: { image: "80px", shape: Infinity, default: null } } } as unknown as PluginLayouts));
		const odd = heights();
		edit.removePlugin("acme-taller");
		const first = heights();
		edit.removePlugin("acme-tall");

		expect([ours, both, odd, first, heights()]).toEqual([
			[72, 36, 48],
			[120, 60, 90],
			[120, 60, 90],
			[100, 60, 90],
			[72, 36, 48]
		]);
	});

	it.each<[Tier, number[]]>([
		["desktop", [20, 200]],
		["touch-wide", [52, 200]],
		["compact", [52, 200]]
	])("hold to the limits of a row dragged by hand on %s", async (on, limits) => {
		await mount([[image(0)], [shape(0)]], on);
		edit.use(laying("acme-extreme", { [on]: { trackHeights: { image: 5, shape: 500 } } }));

		expect(heights()).toEqual(limits);
	});

	it("leave a row the user resized as it is, until a double-click on its edge", async () => {
		await mount([[image(0)], [shape(0)]]);
		resizeRow(0, 30);
		edit.use(laying("acme-tall", { desktop: { trackHeights: { image: 100, shape: 60 } } }));
		const kept = heights();
		rowElements()[0]
			.querySelector(".ss-track-resize-handle")!
			.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

		expect([kept, heights()]).toEqual([
			[102, 60],
			[100, 60]
		]);
	});

	it("go by the tier the timeline has in its own container", async () => {
		await mount([[image(0)]]);
		edit.use(laying("acme-tall", { desktop: { trackHeights: { image: 100 } }, compact: { trackHeights: { image: 64 } } }));
		const desktop = heights();
		setTier("compact");
		const compact = heights();
		setTier("touch-wide");

		expect([desktop, compact, heights()]).toEqual([[100], [64], [72]]);
	});
});

describe("tracksAlign", () => {
	const centred = laying("acme-centred", { desktop: { tracksAlign: "center" } });

	it("centred rows keep drop targets under the pointer", async () => {
		await mount([[image(0), image(2)], [shape(0)]]);
		edit.use(centred);
		const laid = rows();
		const found = timeline.findClipAtPosition(xAt(1), yIn(1));
		const ghost = await dragClip([0, 1], 4, yIn(1), () => px(".ss-drag-ghost", "top"));
		const dragged = tracks();
		const lit = await dropIn(shape(0), xAt(8), yIn(1));

		expect([laid, found?.trackIndex, ghost, dragged, lit, tracks()]).toEqual([
			[
				{ top: 96, height: 72 },
				{ top: 168, height: 36 }
			],
			1,
			RULER + 168 + 4,
			["image@0", "shape@0 image@4"],
			[1],
			["image@0", "shape@0 image@4 shape@8"]
		]);
	});

	it("lays the rows out under the same offset, without room to scroll", () => {
		expect(declared(".ss-tracks-content")).toMatchObject({
			"box-sizing": "content-box",
			"min-height": "calc(100% - var(--ss-tracks-top, 0px))",
			"padding-top": "var(--ss-tracks-top, 0px)"
		});
	});

	it.each<[string, number, number, string[]]>([
		["above the first row makes a track on top", 20, 96, ["image@4", "image@0", "shape@0"]],
		["below the last row makes a track at the bottom", 280, 204, ["image@0", "shape@0", "image@4"]]
	])("a clip dragged %s", async (_, y, line, made) => {
		await mount([[image(0), image(2)], [shape(0)]]);
		edit.use(centred);
		const seen = await dragClip([0, 1], 4, TOP + y, () => px(".ss-drop-zone", "top"));

		expect([seen, tracks()]).toEqual([RULER + line - 2, made]);
	});

	it.each<[string, number, number[], string[]]>([
		["above the first row joins the top track", 20, [0], ["image@0 shape@4", "shape@0"]],
		["below the last row gets a track of its own", 280, [], ["image@0", "shape@0", "shape@4"]]
	])("a clip dropped in %s", async (_, y, highlighted, made) => {
		await mount([[image(0)], [shape(0)]]);
		edit.use(centred);
		const lit = await dropIn(shape(0), xAt(4), TOP + y);

		expect([lit, tracks()]).toEqual([highlighted, made]);
	});

	it("rows follow the timeline's height, and start at its top once they are taller", async () => {
		await mount([[image(0)], [shape(0)]]);
		edit.use(centred);
		const seen = [300, 201, 80, 160].map(next => {
			height = next;
			resized();
			return tops()[0];
		});

		expect(seen).toEqual([96, 46, 0, 26]);
	});

	it("rows make room for the footer's views, and follow those that grow", async () => {
		await mount([[image(0)], [shape(0)]]);
		edit.use(centred);
		footerHeight = 40;
		const footer = part(".ss-timeline-footer");
		observers.forEach((seen, callback) => seen.has(footer) && callback([], {} as ResizeObserver));

		expect(tops()[0]).toBe(76);
	});

	it("a row being resized keeps its top until the release", async () => {
		await mount([[image(0)], [shape(0)]]);
		edit.use(centred);
		const during = resizeRow(0, 40, () => rows()[0]);

		expect([during, rows()[0]]).toEqual([
			{ top: 96, height: 112 },
			{ top: 76, height: 112 }
		]);
	});

	it("takes the layout set last, a value it doesn't know keeps the one before, and the rows go back with the plugin", async () => {
		await mount([[image(0)], [shape(0)]]);
		const seen = [tops()[0]];
		const add = (name: string, tracksAlign: unknown) => {
			edit.use(laying(name, { desktop: { tracksAlign } } as PluginLayouts));
			seen.push(tops()[0]);
		};
		add("acme-centred", "center");
		add("acme-odd", "end");
		add("acme-start", "start");
		["acme-start", "acme-centred"].forEach(name => {
			edit.removePlugin(name);
			seen.push(tops()[0]);
		});

		expect(seen).toEqual([0, 96, 96, 0, 96, 0]);
	});

	it("holds, with the heights, when our timeline comes back from a plugin's", async () => {
		await mount([[image(0)], [shape(0)]]);
		edit.use(ownTimeline);
		edit.use(laying("acme-rows", { desktop: { trackHeights: { image: 100 }, tracksAlign: "center" } }));
		edit.removePlugin("acme-timeline");

		expect(rows()).toEqual([
			{ top: 82, height: 100 },
			{ top: 182, height: 36 }
		]);
	});
});
