/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Studio, PluginTrackHeader, PluginTrackRows, StudioPlugin } from "@core/plugins";
import { sec } from "@core/timing/types";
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
let context: Studio;
let tier: Tier;
/** The timeline's, where a test sets it apart from its tier's */
let narrow: number | null;
/** What the rows have between the ruler and the timeline's bottom */
let height: number;
let pointerListeners: Set<() => void>;
let observers: Map<ResizeObserverCallback, Set<Element>>;

const width = () => narrow ?? WIDTHS[tier];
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
	if (this.classList.contains("ss-timeline-tracks")) return DOMRect.fromRect({ x: LEFT, y: TOP, width: width(), height });
	if (this.classList.contains("ss-ruler-tracks-wrapper"))
		return DOMRect.fromRect({ x: LEFT, y: TOP - RULER, width: width(), height: height + RULER });
	if (this.classList.contains("ss-timeline-ruler")) return DOMRect.fromRect({ x: LEFT, y: TOP - RULER, width: width(), height: RULER });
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
	narrow = null;
	height = 300;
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
	jest.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(measured("ss-timeline-tracks", width));
	jest.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(measured("ss-timeline-tracks", () => height));
	jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function measure(this: HTMLElement) {
		return number(this, "height");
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
	container.getBoundingClientRect = () => DOMRect.fromRect({ width: width(), height: height + 100 });
	timeline = new Timeline(edit, container);
	await timeline.load();
}

/** The browser reports new sizes to whoever watches the scroller or the container */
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

const laying = (name: string, layout: PluginTrackRows): StudioPlugin => ({
	name,
	setup: ({ timeline: { setTrackRows: setRows } }) => setRows(layout)
});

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
const px = (selector: string, property: "top" | "height" | "left" | "width") => parseFloat(part(selector)?.style[property]);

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
	item.addEventListener("pointerdown", press => context.clips.drag(press, clip));
	pointer(item, "pointerdown");
	pointer(document, "pointermove", x, y);
	const lit = rowElements().flatMap((row, at) => (row.classList.contains("drop-target") ? [at] : []));
	pointer(document, "pointerup", x, y);
	await settle();
	return lit;
}

/** Each track's clips, as type@start */
const tracks = () => context.clips.tracks().map(clips => clips.map(({ asset, start }) => `${asset.type}@${Math.round(start * 100) / 100}`).join(" "));

const resizeRow = (row: number, by: number, during?: () => unknown): unknown => {
	const handle = rowElements()[row].querySelector(".ss-track-resize-handle")!;
	pointer(handle, "pointerdown", 0, 0);
	pointer(handle, "pointermove", 0, by);
	const seen = during?.();
	pointer(handle, "pointerup", 0, by);
	return seen;
};

/** What our rules for a selector set together, outside any media query, whose rules are indented */
const declared = (selector: string): Record<string, string> => {
	const css = (styles as string).replace(/\/\*[\s\S]*?\*\//g, "");
	const bodies = [...css.matchAll(/^([^\s{}@][^{}]*) \{([^{}]*)\}/gm)].filter(([, list]) => list.split(/,\s*/).includes(selector));
	return Object.fromEntries(
		bodies
			.flatMap(([, , body]) => body.split(";"))
			.map(line => line.split(/:(.*)/s).map(half => half.trim()))
			.filter(([name]) => name)
	);
};

describe("track heights", () => {
	it("rows take the heights, and a drop lands on the row under the pointer", async () => {
		await mount([[image(0), image(2)], [shape(0)], [image(0)]]);
		edit.use(laying("acme-tall", { heights: { image: 100, shape: 60 } }));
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

	it("each type takes the height set last, and a value that is no number keeps the one before", async () => {
		await mount([[image(0)], [shape(0)], [speech(0)]]);
		const ours = heights();
		edit.use(laying("acme-tall", { heights: { image: 100, shape: 60, default: 90 } }));
		edit.use(laying("acme-taller", { heights: { image: 120, shape: NaN } }));
		const both = heights();
		edit.use(laying("acme-odd", { heights: { image: "80px", shape: Infinity, default: null } } as unknown as PluginTrackRows));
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
		edit.use(laying("acme-extreme", { heights: { image: 5, shape: 500 } }));

		expect(heights()).toEqual(limits);
	});

	it("leave a row the user resized as it is, until a double-click on its edge", async () => {
		await mount([[image(0)], [shape(0)]]);
		resizeRow(0, 30);
		edit.use(laying("acme-tall", { heights: { image: 100, shape: 60 } }));
		const kept = heights();
		rowElements()[0]
			.querySelector(".ss-track-resize-handle")!
			.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

		expect([kept, heights()]).toEqual([
			[102, 60],
			[100, 60]
		]);
	});

	it("a function sizes each row by its clips and index, and a drop lands on the row under the pointer", async () => {
		await mount([[image(0)], [image(0), image(2)], [shape(0)]]);
		const byTrack = jest.fn(({ index, clips }: { index: number; clips: readonly unknown[] }) => (clips.length > 1 ? 100 + index : 30));
		edit.use(laying("acme-scenes", { heights: { image: byTrack, shape: () => undefined }, align: "center" }));
		const laid = [rows(), byTrack.mock.calls.length];
		await dragClip([1, 1], 4, yIn(0));
		const dragged = [tracks(), heights()];
		await edit.addTrack(0, { clips: [shape(0)] });
		await dropIn(shape(0), xAt(6), yIn(1));

		expect([laid, dragged, tracks(), rows()]).toEqual([
			[
				[
					{ top: 66, height: 30 },
					{ top: 96, height: 101 },
					{ top: 197, height: 36 }
				],
				2
			],
			[
				["image@0 image@4", "image@0", "shape@0"],
				[100, 30, 36]
			],
			["shape@0", "image@0 image@4 shape@6", "image@0", "shape@0"],
			[
				{ top: 48, height: 36 },
				{ top: 84, height: 101 },
				{ top: 185, height: 30 },
				{ top: 215, height: 36 }
			]
		]);
	});

	it.each<[Tier, number[]]>([
		["desktop", [20, 102, 36, 48]],
		["compact", [52, 102, 52, 56]]
	])("a function's heights keep to the limits and to a row the user resized on %s, and ours stand in for no number", async (on, expected) => {
		await mount([[image(0)], [image(0)], [shape(0)], [speech(0)]], on);
		resizeRow(1, 30);
		const odd = { image: () => 5, shape: () => NaN, default: () => "80px" };
		edit.use(laying("acme-odd", { heights: odd } as unknown as PluginTrackRows));

		expect(heights()).toEqual(expected);
	});

	it("a function gets copies of the clips, and one that throws is reported once and leaves ours", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		await mount([[image(0)], [shape(0)]]);
		const byType: PluginTrackRows["heights"] = {
			image: () => {
				throw new Error("broken");
			},
			shape: ({ clips: [clip] }) => {
				Object.assign(clip, { start: sec(9) });
				return 60;
			}
		};
		edit.use(laying("acme-broken", { heights: byType }));
		await edit.addClip(1, shape(3));

		expect([heights(), tracks(), error.mock.calls.filter(([label]) => label === "[acme-broken]").length]).toEqual([
			[72, 60],
			["image@0", "shape@0 shape@3"],
			1
		]);
	});
});

describe("track resizing", () => {
	const handles = () => rowElements().map(row => row.querySelectorAll(".ss-track-resize-handle").length);

	it("rows that can't be resized have no handle", async () => {
		await mount([[image(0)], [shape(0)]]);
		const ours = handles();
		edit.use(laying("acme-fixed", { heights: { image: 100 }, resizable: false }));
		await edit.addTrack(0, { clips: [shape(0)] });

		expect([ours, handles(), heights()]).toEqual([
			[1, 1],
			[0, 0, 0],
			[36, 100, 36]
		]);
	});

	it("takes the answer set last, one it doesn't know keeps the one before, and the handles go back with the plugin", async () => {
		await mount([[image(0)]]);
		const seen: number[] = [];
		const add = (name: string, layout: object) => {
			edit.use(laying(name, layout));
			seen.push(...handles());
		};
		add("acme-fixed", { resizable: false });
		add("acme-odd", { resizable: "yes" });
		add("acme-tall", { heights: { image: 100 } });
		add("acme-loose", { resizable: true });
		["acme-loose", "acme-fixed"].forEach(name => {
			edit.removePlugin(name);
			seen.push(...handles());
		});
		resizeRow(0, 30);

		expect([seen, heights()]).toEqual([[0, 0, 0, 1, 0, 1], [130]]);
	});
});

describe("track alignment", () => {
	const centred = laying("acme-centred", { align: "center" });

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

	it("a row being resized keeps its top until the release", async () => {
		await mount([[image(0)], [shape(0)]]);
		edit.use(centred);
		const during = resizeRow(0, 40, () => rows()[0]);

		expect([during, rows()[0]]).toEqual([
			{ top: 96, height: 112 },
			{ top: 76, height: 112 }
		]);
	});

	it("takes the alignment set last, a value it doesn't know keeps the one before, and the rows go back with the plugin", async () => {
		await mount([[image(0)], [shape(0)]]);
		const seen = [tops()[0]];
		const add = (name: string, align: unknown) => {
			edit.use(laying(name, { align } as PluginTrackRows));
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
});

describe("track headers", () => {
	/** Names each track in a field, as an editor with track names does */
	const heading = (name: string, header: Partial<PluginTrackHeader> = {}): StudioPlugin => ({
		name,
		setup: ({ timeline: { addTrackHeader: registerTrackHeader } }) =>
			registerTrackHeader({
				width: 120,
				render(track, cell) {
					const field = cell.querySelector("input") ?? cell.appendChild(document.createElement("input"));
					field.value = `${name} ${track.index}: ${track.clips.length}`;
				},
				...header
			})
	});
	const cells = () => rowElements().map(row => [...row.querySelectorAll<HTMLElement>(".ss-track-header")]);
	const names = () => cells().map(row => row.map(cell => cell.querySelector("input")?.value));
	const origin = () => number(timeline.element, "--ss-timeline-padding");
	const column = () => number(part(".ss-ruler-tracks-wrapper"), "--ss-track-headers-width");
	/** The column behind the cells, in the tracks and in the ruler */
	const backs = () => [part(".ss-tracks-content > .ss-track-headers-back"), part(".ss-timeline-ruler > .ss-track-headers-back")];
	const selected = () => {
		const at = edit.getSelectedClipInfo();
		return at ? [at.trackIndex, at.clipIndex] : null;
	};

	it("a header column moves the ruler, clips and playhead by its width and stays put on a sideways scroll", async () => {
		await mount([[image(0), image(20)], [shape(0)]]);
		edit.use(heading("acme-names"));
		const at = { padding: origin(), playhead: px(".ss-playhead", "left"), names: names() };
		pointer(part(".ss-timeline-ruler"), "click", xAt(3));
		const sought = edit.playbackTime;
		scroller().scrollLeft = 200;
		scroller().dispatchEvent(new Event("scroll"));

		expect([
			at,
			sought,
			cells()
				.flat()
				.map(cell => cell.style.transform)
		]).toEqual([{ padding: 136, playhead: 136, names: [["acme-names 0: 2"], ["acme-names 1: 1"]] }, 3, ["", ""]]);
		expect([declared(".ss-tracks-content")["margin-left"], declared(".ss-ruler-content")["margin-left"]]).toEqual([
			"var(--ss-timeline-padding)",
			"var(--ss-timeline-padding)"
		]);
		expect(declared(".ss-track-headers")).toMatchObject({
			position: "sticky",
			left: "0",
			"margin-left": "calc(-1 * var(--ss-timeline-padding))",
			width: "var(--ss-track-headers-width, 0px)"
		});
	});

	it("the timeline returns to its padding once the header's plugin goes", async () => {
		await mount([[image(0)], [shape(0)]]);
		const disposed: string[] = [];
		edit.use(heading("acme-names", { dispose: cell => disposed.push(cell.querySelector("input")!.value) }));
		const headed = origin();
		edit.removePlugin("acme-names");

		expect([headed, origin(), px(".ss-playhead", "left"), column()]).toEqual([136, 16, 16, 0]);
		expect(timeline.element.querySelectorAll('[class*="ss-track-header"]')).toHaveLength(0);
		expect(disposed).toEqual(["acme-names 0: 1", "acme-names 1: 1"]);
	});

	it("draws no column while no plugin heads the rows", async () => {
		await mount([[image(0)], [shape(0)]]);

		expect(timeline.element.querySelectorAll('[class*="ss-track-header"]')).toHaveLength(0);
	});

	it("keeps the padding on the right, and the rows as wide as what shows beside the column", async () => {
		await mount([[image(0)]]);
		edit.use(heading("acme-names"));
		await context.actions.run("timeline.zoom", 10);

		expect(px(".ss-tracks-content", "width")).toBe(1160);
		expect(declared(".ss-tracks-content")["margin-right"]).toBe("calc(var(--ss-timeline-padding) - var(--ss-track-headers-width, 0px))");
	});

	it("two headers share the column at the wider width, the last on top", async () => {
		await mount([[image(0)], [shape(0)]]);
		edit.use(heading("acme-wide", { width: 160 }));
		edit.use(heading("acme-mute", { width: 40 }));
		const both = [column(), names()];
		edit.removePlugin("acme-wide");

		expect([both, column(), names()]).toEqual([
			[
				160,
				[
					["acme-wide 0: 1", "acme-mute 0: 1"],
					["acme-wide 1: 1", "acme-mute 1: 1"]
				]
			],
			40,
			[["acme-mute 0: 1"], ["acme-mute 1: 1"]]
		]);
	});

	it("a cell stays with its row's place, focus and all, as tracks come and go and as the row resizes", async () => {
		await mount([[image(0)], [shape(0)]]);
		const disposed: HTMLElement[] = [];
		edit.use(heading("acme-names", { dispose: cell => disposed.push(cell) }));
		const [[top], [bottom]] = cells();
		top.querySelector("input")!.focus();
		resizeRow(0, 30);
		await edit.addTrack(0, { clips: [shape(0), shape(3), shape(6)] });
		const added = cells().flat();
		const named = names();
		await edit.deleteTrack(0);

		expect(added.slice(0, 2)).toEqual([top, bottom]);
		expect(named).toEqual([["acme-names 0: 3"], ["acme-names 1: 1"], ["acme-names 2: 1"]]);
		expect(names()).toEqual([["acme-names 0: 1"], ["acme-names 1: 1"]]);
		expect(disposed).toEqual([added[2]]);
		expect(document.activeElement).toBe(top.querySelector("input"));
	});

	it("the column has its width by the time a cell first renders", async () => {
		await mount([[image(0)]]);
		const widths: number[] = [];
		edit.use(heading("acme-names", { render: () => widths.push(column()) }));

		expect(widths).toEqual([120]);
	});

	it("a row's clips come with the ids the plugin's other calls take", async () => {
		await mount([[image(0), image(2)], [shape(0)]]);
		const ids: string[][] = [];
		edit.use(
			heading("acme-names", {
				render: ({ index, clips }) =>
					ids.splice(
						index,
						1,
						clips.map(({ id }) => id)
					)
			})
		);

		expect(ids).toEqual(context.clips.tracks().map(clips => clips.map(({ id }) => id)));
	});

	it("disposes each cell once when the timeline goes", async () => {
		await mount([[image(0)], [shape(0)]]);
		const dispose = jest.fn();
		edit.use(heading("acme-names", { dispose }));
		timeline.dispose();
		edit.removePlugin("acme-names");

		expect(dispose).toHaveBeenCalledTimes(2);
	});

	it("one that throws is told so once, and leaves the column, the rows and the other headers as they were", async () => {
		await mount([[image(0)], [shape(0)]]);
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		edit.use(
			heading("acme-broken", {
				width: 160,
				render: () => {
					throw new Error("no names");
				}
			})
		);
		edit.use(heading("acme-names"));
		edit.selectClip(1, 0);

		expect([error.mock.calls.length, column(), names(), heights()]).toEqual([
			1,
			160,
			[
				[undefined, "acme-names 0: 1"],
				[undefined, "acme-names 1: 1"]
			],
			[72, 36]
		]);
	});

	it.each([NaN, Infinity, -1, "120"])("refuses a width of %p", async asked => {
		await mount([[image(0)]]);

		expect(() => edit.use(heading("acme-names", { width: asked as number }))).toThrow(RangeError);
		expect(origin()).toBe(16);
	});

	it("takes at most a third of the timeline's width, which follows a resize", async () => {
		await mount([[image(0)]], "compact");
		edit.use(heading("acme-names", { width: 300 }));
		const phone = [column(), origin()];
		setTier("desktop");
		const desktop = [column(), origin()];
		narrow = 700;
		resized();

		expect([phone, desktop, [column(), origin()]]).toEqual([
			[130, 195],
			[300, 316],
			[233, 249]
		]);
	});

	it.each<[Tier, number]>([
		["desktop", (1280 - 120 - 32) / 10],
		["compact", (390 - 240) / 10]
	])("the edit fits beside the column on %s", async (on, zoom) => {
		await mount([[image(0), image(8)]], on);
		edit.use(heading("acme-names"));
		await context.actions.run("timeline.zoom", "fit");

		expect(edit.editorState.get().timelineZoom).toBeCloseTo(zoom);
	});

	it("an undo scrolls its clip clear of the column and no further", async () => {
		await mount([[image(0), image(40)]], "touch-wide");
		edit.use(heading("acme-names"));
		await edit.updateClip(0, 1, { opacity: 0.5 });
		await edit.undo();

		// The clip ends 2100 px in, past a column of 120 with 16 on either side, in a scroller 1100 wide
		expect(scroller().scrollLeft).toBe(2100 + 120 + 32 - 1100);
	});

	it("the time at the centre of a phone stays there as it turns to a tablet's layout", async () => {
		await mount([[image(0), image(40)]], "compact");
		edit.use(heading("acme-names"));
		edit.seek(sec(20));
		setTier("touch-wide");

		expect(scroller().scrollLeft).toBe(20 * PPS + 136 - 550);
	});

	it("a press or a tap in the column never reaches the timeline", async () => {
		await mount([[image(0), image(2)]]);
		edit.use(heading("acme-names"));
		edit.selectClip(0, 1);
		edit.seek(sec(1));
		const field = part(".ss-track-header input");
		const [tracksBack, rulerBack] = backs();
		[field, tracksBack, rulerBack].forEach(target =>
			["mouse", "touch"].forEach(pointerType =>
				["pointerdown", "pointerup", "click"].forEach(type => pointer(target, type, LEFT + 60, TOP + 10, pointerType))
			)
		);

		expect([selected(), edit.playbackTime]).toEqual([[0, 1], 1]);
	});

	it("a right click or a long press in the column is the browser's", async () => {
		await mount([[image(0)]]);
		edit.use(heading("acme-names"));
		edit.actions.add("clip.menu", { run: () => {} });
		const run = jest.spyOn(edit.actions, "run");
		/** Whether the timeline holds the browser's menu back, by a mouse and by a touch, and what it opens */
		const ask = (target: Element) => {
			run.mockClear();
			const held = ["mouse", "touch"].map(pointerType => {
				const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
				Object.defineProperty(event, "pointerType", { value: pointerType });
				target.dispatchEvent(event);
				return event.defaultPrevented;
			});
			return [held, run.mock.calls.map(([name]) => name)];
		};

		expect([part(".ss-track-header input"), backs()[0], clipElement(0, 0)].map(ask)).toEqual([
			[[false, false], []],
			[[false, false], []],
			[[true, true], ["clip.menu"]]
		]);
	});

	it("draws over all that scrolls under it", () => {
		const layers = [".ss-playhead", ".ss-feedback-layer", ".ss-clip-error-badge", ".ss-track-headers", ".ss-timeline-divider"];
		const z = (selector: string) => Number(declared(selector)["z-index"]);

		expect(layers.filter((selector, at) => at > 0 && !(z(selector) > z(layers[at - 1])))).toEqual([]);
		expect([z(".ss-clip.ss-clip-luma-has-target::after"), z(".ss-track-headers-back")]).toEqual([z(".ss-clip-error-badge"), z(".ss-track-headers")]);
	});

	it("a sideways swipe on the column scrubs nothing on a phone", async () => {
		await mount([[image(0), image(40)]], "compact");
		edit.use(heading("acme-names"));
		jest.spyOn(window, "requestAnimationFrame").mockImplementation(run => {
			run(0);
			return 1;
		});
		const seek = jest.spyOn(edit, "seek");
		const swipe = (from: number) => {
			const touch = (type: string, clientX: number) => {
				const event = new Event(type, { bubbles: true });
				Object.assign(event, { changedTouches: [{ clientX, clientY: TOP + 10 }], touches: [] });
				scroller().dispatchEvent(event);
			};
			touch("touchstart", from);
			touch("touchmove", from + 40);
			scroller().scrollLeft += 40;
			scroller().dispatchEvent(new Event("scroll"));
			touch("touchend", from + 40);
			const { length } = seek.mock.calls;
			seek.mockClear();
			return length;
		};

		expect([swipe(LEFT + 60), swipe(LEFT + 200)]).toEqual([0, 1]);
	});

	it("covers the clips scrolled under it from a plugin that asks for the clip at a point", async () => {
		await mount([[image(0)]]);
		edit.use(heading("acme-names"));
		document.elementsFromPoint = () => [backs()[0], clipElement(0, 0)];
		const covered = context.timeline.clipAt(LEFT + 60, yIn(0));
		document.elementsFromPoint = () => [clipElement(0, 0)];

		expect([covered, context.timeline.clipAt(xAt(1), yIn(0))]).toEqual([null, edit.getClipId(0, 0)]);
	});

	it("a clip dropped on the column starts at the first time that shows", async () => {
		await mount([[image(0)]]);
		edit.use(heading("acme-names"));
		scroller().scrollLeft = 416;
		await dropIn(shape(0), LEFT + 10, yIn(0));

		// 416 px along, 16 of them the gap beside the column
		expect(tracks()).toEqual(["image@0 shape@8"]);
	});
});
