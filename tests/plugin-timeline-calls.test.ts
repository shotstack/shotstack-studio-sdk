/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Studio, StudioPlugin } from "@core/plugins";
import { AssetLoader } from "@loaders/asset-loader";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";
import { ImageSource, Texture } from "pixi.js";

import stubMatchMedia from "./helpers/match-media";

type Tier = "compact" | "desktop";

let tier: Tier;
let edit: Edit;
let timeline: Timeline;
let context: Studio;
let made: { dispose(): void }[];
/** What the browser finds at any point, the topmost first */
let under: Element[];

beforeEach(() => {
	made = [];
	stubMatchMedia(media => media === "(pointer: coarse)" && tier !== "desktop");
	document.elementsFromPoint = () => under;
	// So the edit needs no network
	jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
	jest.spyOn(AssetLoader.prototype, "load").mockImplementation(async () => {
		const resource = document.createElement("canvas");
		return new Texture({ source: new ImageSource({ resource }) });
	});
});

afterEach(() => {
	made.reverse().forEach(part => part.dispose());
	document.body.replaceChildren();
	jest.restoreAllMocks();
});

const image = (start: number): Clip => ({ asset: { type: "image", src: "https://example.com/mask.png" }, start, length: 2 });

async function newEdit(tracks: Clip[][]): Promise<Edit> {
	const next = new Edit({ timeline: { tracks: tracks.map(clips => ({ clips })) }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	made.push(next);
	await next.load();
	return next;
}

async function newTimeline(on = edit): Promise<Timeline> {
	const container = document.body.appendChild(document.createElement("div"));
	const [width, height] = tier === "desktop" ? [1280, 300] : [390, 105];
	container.getBoundingClientRect = () => ({ width, height }) as DOMRect;
	const next = new Timeline(on, container);
	made.push(next);
	await next.load();
	return next;
}

/** A plugin on a real edit under a real timeline */
async function mount(tracks: Clip[][], on: Tier = "desktop"): Promise<void> {
	tier = on;
	edit = await newEdit(tracks);
	edit.use({
		name: "acme-test",
		setup: given => {
			context = given;
		}
	});
	timeline = await newTimeline();
}

const id = (track: number, clip: number, on = edit) => on.getClipId(track, clip)!;
const block = (clipId: string, on = timeline) => on.element.querySelector<HTMLElement>(`[data-clip-id="${clipId}"]`)!;
const part = (selector: string, on = timeline) => on.element.querySelector<HTMLElement>(selector)!;
/** A command runs through the queue */
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});
function pointer(target: EventTarget, type: string, x = 0, y = 0): void {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1 });
	Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
	target.dispatchEvent(event);
}

describe("timeline.clipAt", () => {
	const at = (...found: Element[]) => {
		under = found;
		return context.timeline.clipAt(40, 20);
	};
	/** A plugin's button in a layer over each clip, or over each track */
	const layers: StudioPlugin = {
		name: "acme-layers",
		setup: ({ timeline: { addClipDecoration: onClips, addTrackDecoration: onTracks } }) => {
			const render = (_: unknown, layer: HTMLElement) => layer.replaceChildren(document.createElement("button"));
			onClips({ render });
			onTracks({ render });
		}
	};

	it("finds the clip block under a point", async () => {
		await mount([[image(0), image(2)], [image(0)]]);
		edit.use(layers);
		const second = await newTimeline();
		const [first, , below] = [id(0, 0), id(0, 1), id(1, 0)];

		expect([
			at(block(first)),
			at(block(below).querySelector(".ss-clip-label")!),
			at(block(first).querySelector(".ss-clip-decoration button")!),
			at(block(below, second))
		]).toEqual([first, below, first, below]);
	});

	it("gives the clip under one being dragged, though a button on that one still takes hits", async () => {
		await mount([[image(0), image(2)]]);
		edit.use(layers);
		const [dragged, below] = [block(id(0, 0)), block(id(0, 1))];
		// Drawn again as the clip changes
		const button = () => dragged.querySelector(".ss-clip-decoration button")!;
		pointer(dragged, "pointerdown", 40, 10);
		pointer(document, "pointermove", 400, 10);
		const during = [at(button(), below), at(button())];
		pointer(document, "pointercancel");

		expect([during, at(button(), below)]).toEqual([[id(0, 1), null], id(0, 0)]);
	});

	it("gives null where something covers the clip, or no clip of the edit's sits", async () => {
		await mount([[image(0)]]);
		edit.use(layers);
		const cover = document.body.appendChild(document.createElement("div"));
		const other = await newEdit([[image(0)]]);
		const theirs = await newTimeline(other);
		const gone = block(id(0, 0));
		const seen = [cover, part(".ss-track"), part(".ss-track-decoration button"), part(".ss-timeline-ruler"), block(id(0, 0, other), theirs)].map(
			found => at(found, gone)
		);
		seen.push(at());

		expect(seen).toEqual([null, null, null, null, null, null]);
	});
});

describe("timeline.timeAt", () => {
	const LEFT = 40;
	const at = (x: number, ...found: Element[]) => {
		under = found;
		return context.timeline.timeAt(x, 20);
	};
	/** Where the browser would lay the timeline out */
	const place = (): void =>
		[".ss-timeline-ruler", ".ss-timeline-tracks"].forEach(selector => {
			part(selector).getBoundingClientRect = () => ({ left: LEFT }) as DOMRect;
		});
	const scroll = (x: number): void => {
		part(".ss-timeline-tracks").scrollLeft = x;
		part(".ss-timeline-tracks").dispatchEvent(new Event("scroll"));
	};

	it("gives the time under a point on the ruler and on a track, scrolled and zoomed", async () => {
		await mount([[image(0), image(8)]]);
		place();
		/** 100 pixels past time 0 as the timeline opens, and the time a click on the ruler there seeks to */
		const seen = () => {
			const x = LEFT + 16 + 100;
			const times = [part(".ss-timeline-ruler"), part(".ss-track"), block(id(0, 0))].map(found => at(x, found));
			pointer(part(".ss-timeline-ruler"), "click", x);
			return [...times, edit.playbackTime];
		};
		const opened = seen();
		scroll(150);
		const scrolled = seen();
		await context.actions.run("timeline.zoom", 100);

		expect([opened, scrolled, seen()]).toEqual([Array(4).fill(2), Array(4).fill(5), Array(4).fill(2.5)]);
	});

	it("is 0 in the padding before the first second", async () => {
		await mount([[image(0)]]);
		place();

		expect([part(".ss-timeline-ruler"), part(".ss-track")].map(found => at(LEFT + 4, found))).toEqual([0, 0]);
	});

	it("is null outside them, on the column that heads the tracks, and where something covers them", async () => {
		await mount([[image(0)]]);
		edit.use({
			name: "acme-names",
			setup: ({ timeline: { addTrackHeader: head } }) =>
				head({ width: 120, render: (_, cell) => cell.replaceChildren(document.createElement("input")) })
		});
		place();
		const other = await newTimeline(await newEdit([[image(0)]]));
		const cover = document.body.appendChild(document.createElement("div"));
		const column = [...timeline.element.querySelectorAll(".ss-track-headers-back"), part(".ss-track-header input")];
		const off = [cover, part(".ss-timeline-divider"), part(".ss-track", other), ...column];

		expect([at(LEFT + 60), off.map(found => at(LEFT + 60, found)), at(LEFT + 136 + 50, part(".ss-track"))]).toEqual([null, Array(6).fill(null), 1]);
	});

	it("is null off the timeline while a clip is dragged there, though a button on the clip still takes hits", async () => {
		await mount([[image(0)]]);
		place();
		edit.use({
			name: "acme-buttons",
			setup: ({ timeline: { addClipDecoration: draw } }) => draw({ render: (_, layer) => layer.replaceChildren(document.createElement("button")) })
		});
		const cover = document.body.appendChild(document.createElement("div"));
		const button = () => block(id(0, 0)).querySelector(".ss-clip-decoration button")!;
		const x = LEFT + 16 + 100;
		pointer(block(id(0, 0)), "pointerdown", x, 10);
		pointer(document, "pointermove", x + 50, 10);
		const during = [at(x, button(), cover), at(x, button()), at(x, button(), part(".ss-track"))];
		pointer(document, "pointercancel");

		expect([during, at(x, button(), cover)]).toEqual([[null, null, 2], 2]);
	});
});

describe("clip.menu", () => {
	/** Whether it holds the browser's own menu back */
	const rightClick = (clipId: string, { on = timeline, pointerType = "mouse" } = {}): boolean => {
		const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 });
		Object.defineProperty(event, "pointerType", { value: pointerType });
		block(clipId, on).dispatchEvent(event);
		return event.defaultPrevented;
	};
	const pressButton = (clipId: string, on = timeline): void => {
		const trigger = block(clipId, on).querySelector<HTMLElement>(".ss-clip-menu-trigger")!;
		trigger.getBoundingClientRect = () => ({ left: 90, bottom: 16 }) as DOMRect;
		trigger.click();
	};
	/** The stylesheet hides each clip's button without the mark */
	const marked = (on = timeline) => on.element.hasAttribute("data-ss-clip-menu");
	/** Adds a plugin's menu, and gives what it is asked to open */
	const addMenu = (): unknown[] => {
		const asked: unknown[] = [];
		context.actions.add("clip.menu", { run: payload => asked.push(payload) });
		return asked;
	};

	it("gets a clip's button and a right click, from either of two timelines", async () => {
		await mount([[image(0), image(2)]]);
		const second = await newTimeline();
		const [first, last] = [id(0, 0), id(0, 1)];
		const asked = addMenu();
		const held = [rightClick(first), rightClick(last, { on: second })];
		pressButton(first);
		pressButton(last, second);

		expect([held, marked(), marked(second), asked]).toEqual([
			[true, true],
			true,
			true,
			[
				{ clipId: first, x: 40, y: 20 },
				{ clipId: last, x: 40, y: 20 },
				{ clipId: first, x: 90, y: 16 },
				{ clipId: last, x: 90, y: 16 }
			]
		]);
	});

	it("a clip has its button once a menu is added, and until then a right click is the browser's", async () => {
		await mount([[image(0)]]);
		const before = [rightClick(id(0, 0)), marked()];
		addMenu();

		expect([before, rightClick(id(0, 0)), marked()]).toEqual([[false, false], true, true]);
	});

	it("a long press opens nothing, the browser's menu included, and a pen's button opens a plugin's", async () => {
		await mount([[image(0)]]);
		const asked = addMenu();
		const press = (pointerType: string) => [rightClick(id(0, 0), { pointerType }), asked.length];

		expect([press("touch"), press("pen")]).toEqual([
			[true, 0],
			[true, 1]
		]);
	});

	it("a right click between clips is the browser's", async () => {
		await mount([[image(0)]]);
		const asked = addMenu();
		const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
		part(".ss-track").dispatchEvent(event);

		expect([event.defaultPrevented, asked]).toEqual([false, []]);
	});
});

describe("timeline.setRulerFormat", () => {
	const labels = (on = timeline) => [...on.element.querySelectorAll(".ss-ruler-marker-label")].map(label => label.textContent);
	const format = (name: string, make: (seconds: number, fps: number) => unknown): void =>
		edit.use({ name, setup: given => given.timeline.setRulerFormat(make as () => string) });
	const frames = (seconds: number, fps: number) => `${seconds * fps}f`;

	it("the ruler labels with a plugin's format, and in seconds again once it goes", async () => {
		await mount([[image(0)]]);
		const second = await newTimeline();
		const ours = labels();
		format("acme-frames", frames);
		const theirs = [labels().slice(0, 3), labels(second).slice(0, 3)];
		edit.removePlugin("acme-frames");

		expect([ours.slice(0, 3), theirs, labels(), labels(second)]).toEqual([
			["0s", "2s", "4s"],
			[
				["0f", "50f", "100f"],
				["0f", "50f", "100f"]
			],
			ours,
			ours
		]);
	});

	it("uses the format set last, then the one before it", async () => {
		await mount([[image(0)]]);
		format("acme-frames", frames);
		format("acme-beats", seconds => `beat ${seconds * 2}`);
		const last = labels()[1];
		edit.removePlugin("acme-beats");

		expect([last, labels()[1]]).toEqual(["beat 4", "50f"]);
	});

	it.each([
		[
			"throws",
			(): unknown => {
				throw new Error("No tempo");
			}
		],
		["gives nothing", () => undefined],
		["gives an element", () => document.createElement("b")],
		["gives a promise", async () => "late"]
	])("a format that %s at one mark labels none, says so once, and leaves the format before it", async (_name, bad) => {
		await mount([[image(0)]]);
		const ours = labels();
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const calls = jest.fn((seconds: number) => (seconds < 4 ? "fine" : bad()));
		format("acme-broken", calls);
		const seen = labels();
		context.actions.run("timeline.zoom", 100);
		context.actions.run("timeline.zoom", 50);
		edit.removePlugin("acme-broken");
		format("acme-frames", frames);
		format("acme-broken", calls);

		expect([seen, labels().slice(0, 2), error.mock.calls.map(([name]) => name), calls.mock.calls.length]).toEqual([
			ours,
			["0f", "50f"],
			["[acme-broken]", "[acme-broken]"],
			6
		]);
	});

	it("shows markup in a label as text", async () => {
		await mount([[image(0)]]);
		format("acme-markup", () => "<b>1</b>");

		expect([labels()[0], timeline.element.querySelector(".ss-ruler-marker-label b")]).toEqual(["<b>1</b>", null]);
	});

	it("asks once for each label as the ruler changes, and not as it scrolls or the playhead moves", async () => {
		await mount([[image(0)]]);
		const calls = jest.fn(frames);
		format("acme-frames", calls);
		const asked = [calls.mock.calls.length === labels().length];
		calls.mockClear();
		part(".ss-timeline-tracks").scrollLeft = 120;
		part(".ss-timeline-tracks").dispatchEvent(new Event("scroll"));
		edit.seek(1);
		edit.selectClip(0, 0);
		timeline.draw();
		const idle = calls.mock.calls.length;
		context.actions.run("timeline.zoom", 100);
		asked.push(calls.mock.calls.length === labels().length);

		expect([asked, idle]).toEqual([[true, true], 0]);
	});

	it("labels again as a load drops the frame rate", async () => {
		await mount([[image(0)]]);
		format("acme-frames", frames);
		await edit.setOutputFps(50);
		const { fps, ...output } = edit.getEdit().output;
		const seen = [fps, labels()[1]];
		await edit.loadEdit({ ...edit.getEdit(), output });

		expect([...seen, edit.getOutputFps(), labels()[1]]).toEqual([50, "100f", 25, "50f"]);
	});

	it("isn't drawn again for a drag's previews, nor for the edit they end in", async () => {
		await mount([[image(0)]]);
		const calls = jest.fn(frames);
		format("acme-frames", calls);
		calls.mockClear();
		const [marker] = timeline.element.querySelectorAll(".ss-ruler-marker");
		const heard = jest.fn();
		context.on("edit:changed", heard);
		const drag = context.actions.beginTransaction();
		[0.1, 0.2, 0.3].forEach(x => drag.update(id(0, 0), { offset: { x } }));
		await drag.commit();

		expect([heard.mock.calls.length, calls.mock.calls.length, marker.isConnected]).toEqual([1, 0, true]);
	});

	it("labels again as the frame rate changes, by the rate or by the resolution that sets it", async () => {
		await mount([[image(0)]]);
		format("acme-frames", frames);
		const seen = [labels()[1]];
		await edit.setOutputResolution("preview");
		seen.push(labels()[1]);
		await edit.setOutputSize(1280, 720);
		seen.push(labels()[1]);
		await edit.setOutputFps(50);
		seen.push(labels()[1]);
		await edit.undo();
		seen.push(labels()[1]);

		expect(seen).toEqual(["50f", "24f", "50f", "100f", "50f"]);
	});
});

describe("timeline.snap", () => {
	const snap = (on: boolean): void => {
		context.actions.run("timeline.snap", { on }).catch(() => {});
	};
	const lines = () => [...timeline.element.querySelectorAll<HTMLElement>(".ss-snap-line")].filter(line => line.style.display !== "none").length;
	const timing = (index: number) => {
		const clip = edit.getEdit().timeline.tracks[0].clips[index];
		return [clip.start, clip.length].map(time => Math.round(Number(time) * 1000) / 1000);
	};
	/** The clip that starts at 5 seconds, where the browser would draw it */
	const second = (): HTMLElement => {
		Object.defineProperty(part(".ss-timeline-tracks"), "clientHeight", { value: 200, configurable: true });
		const clip = block(id(0, 1));
		clip.getBoundingClientRect = () => ({ left: 266, top: 0 }) as DOMRect;
		return clip;
	};
	/** At 50 pixels a second, where a snap reaches 10 */
	const drag = async (target: Element, by: number): Promise<void> => {
		pointer(target, "pointerdown", 400, 30);
		pointer(document, "pointermove", 400 + by, 30);
		pointer(document, "pointerup", 400 + by, 30);
		await settle();
	};

	it("with snapping off, a drag lands between snap points", async () => {
		await mount([[image(0), image(5)]]);
		await drag(second(), -145);
		const on = timing(1);
		await edit.undo();
		snap(false);
		await drag(second(), -145);

		expect([on, timing(1)]).toEqual([
			[2, 2],
			[2.1, 2]
		]);
	});

	it.each([
		["left", [2, 5], [2.1, 4.9]],
		["right", [5, 2.5], [5, 2.6]]
	])("with snapping off, a trim of the %s edge lands between them too", async (edge, on, off) => {
		await mount([[image(0), image(5), image(7.5)]]);
		const handle = () => second().querySelector(`.ss-clip-resize-handle.${edge}`)!;
		const by = edge === "left" ? -145 : 30;
		await drag(handle(), by);
		const snapped = timing(1);
		await edit.undo();
		snap(false);
		await drag(handle(), by);

		expect([snapped, timing(1)]).toEqual([on, off]);
	});

	it("turned off during a drag, the next move is free and its line goes", async () => {
		await mount([[image(0), image(5)]]);
		pointer(second(), "pointerdown", 400, 30);
		pointer(document, "pointermove", 255, 30);
		const seen = [lines()];
		snap(false);
		pointer(document, "pointermove", 254, 30);
		seen.push(lines());
		pointer(document, "pointerup", 254, 30);
		await settle();

		expect([seen, timing(1)]).toEqual([
			[1, 0],
			[2.08, 2]
		]);
	});

	it("refuses anything but on or off, and stays as it is", async () => {
		await mount([[image(0)]]);
		const { can, run } = context.actions;
		const payloads = [undefined, {}, { on: "no" }];
		const refused = payloads.map(payload => can("timeline.snap", payload));
		const ran = await Promise.all(payloads.map(payload => run("timeline.snap", payload)));

		expect([refused, ran]).toEqual(Array(2).fill(payloads.map(() => "Give on as true or false")));
		expect(context.state.get().snapping).toBe(true);
	});

	it("is on until turned off, stays off across a load, and is never in the edit or its history", async () => {
		await mount([[image(0)]]);
		const before = [edit.getEdit(), edit.canUndo];
		const { snapping: first } = context.state.get();
		snap(false);
		const after = [edit.getEdit(), edit.canUndo];
		await edit.loadEdit({ ...edit.getEdit(), timeline: { tracks: [{ clips: [image(1)] }] } });
		const kept = context.state.get().snapping;
		const other = await newEdit([[image(0)]]);

		expect([first, after, kept, other.editorState.get().snapping]).toEqual([true, before, false, true]);
	});
});
