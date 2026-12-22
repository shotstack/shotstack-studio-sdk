/**
 * @jest-environment jsdom
 */
import type { AreaView } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginAreas, StudioPlugin } from "@core/plugins";
import type { Clip } from "@schemas";
import { Timeline, type TimelineOptions } from "@timeline/timeline";

import stubMatchMedia from "./helpers/match-media";

type Tier = "compact" | "touch-wide" | "desktop";
type RowArea = "timeline.header" | "timeline.transport" | "timeline.bottom" | "timeline.footer";
type View = Omit<AreaView, "id">;

const WIDTHS: Record<Tier, number> = { compact: 390, "touch-wide": 1100, desktop: 1280 };
const ROW_AREAS: RowArea[] = ["timeline.header", "timeline.transport", "timeline.bottom", "timeline.footer"];
const HOSTS: Record<RowArea, string> = {
	"timeline.header": ".ss-timeline-header",
	"timeline.transport": '[data-ss-area="timeline.transport"]',
	"timeline.bottom": ".ss-timeline-bottom",
	"timeline.footer": ".ss-timeline-footer"
};
const PLAY = "M8 5v14l11-7z";
const PAUSE = "M6 19h4V5H6v14zm8-14v14h4V5h-4z";

let coarse: boolean;
let width: number;
let height: number;
let viewportHeight: number;
let layoutListeners: Set<() => void>;
let sizeListeners: Set<() => void>;
let edit: Edit;
let timeline: Timeline;
let timelines: Timeline[];

beforeEach(() => {
	height = 300;
	viewportHeight = 800;
	layoutListeners = new Set();
	sizeListeners = new Set();
	timelines = [];
	stubMatchMedia(media => media === "(pointer: coarse)" && coarse, layoutListeners);
	global.ResizeObserver = class {
		observe = jest.fn();

		unobserve = jest.fn();

		constructor(private readonly callback: () => void) {
			sizeListeners.add(callback);
		}

		disconnect(): void {
			sizeListeners.delete(this.callback);
		}
	} as unknown as typeof ResizeObserver;
	// jsdom lays nothing out, so the rows above the ruler are as wide as the timeline is told to be
	jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function rect(this: Element) {
		return (/\bss-timeline-(header|toolbar)\b/.test(this.className) ? { width, height: 64 } : { width: 0, height: 0 }) as DOMRect;
	});
	Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => viewportHeight });
});

afterEach(() => {
	timelines.forEach(made => made.dispose());
	edit.dispose();
	document.body.replaceChildren();
	jest.restoreAllMocks();
	jest.useRealTimers();
});

const shape = (start: number): Clip => ({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 2 });

async function newEdit(): Promise<void> {
	edit = new Edit({ timeline: { tracks: [{ clips: [shape(0), shape(2)] }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	await edit.load();
}

function newTimeline(options?: TimelineOptions): Timeline {
	const container = document.body.appendChild(document.createElement("div"));
	container.getBoundingClientRect = () => ({ width, height }) as DOMRect;
	const made = new Timeline(edit, container, options);
	timelines.push(made);
	return made;
}

/** A real edit under a real timeline. `before` runs ahead of the timeline's load. */
async function mount(tier: Tier = "desktop", options?: TimelineOptions, before?: () => void): Promise<void> {
	coarse = tier !== "desktop";
	width = WIDTHS[tier];
	await newEdit();
	timeline = newTimeline(options);
	before?.();
	await timeline.load();
}

const resize = () => [...sizeListeners].forEach(listener => listener());
const setTier = (tier: Tier) => {
	coarse = tier !== "desktop";
	width = WIDTHS[tier];
	[...layoutListeners].forEach(listener => listener());
	resize();
};
const nextFrame = () =>
	new Promise(resolve => {
		requestAnimationFrame(resolve);
	});
/** An action's outcome reaches the button that sent it a few microtasks later */
const settled = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

const control = <Found extends HTMLElement = HTMLButtonElement>(name: string, on = timeline) =>
	on.element.querySelector<Found>(`.ss-timeline-toolbar [data-action="${name}"]`);
const press = (name: string, on = timeline) => control(name, on)?.click();
const icon = (on = timeline) => control("play", on)?.querySelector("path")?.getAttribute("d");
const time = (on = timeline) => on.element.querySelector(".ss-time-display")?.textContent;
const slider = (on = timeline) => on.element.querySelector<HTMLInputElement>(".ss-zoom-slider");
const toolbars = (on = timeline) => on.element.querySelectorAll(".ss-timeline-toolbar").length;
const zoom = () => edit.editorState.get().timelineZoom;
const placed = () => {
	const { actionBar, folded } = edit.editorState.get();
	return [actionBar, folded];
};
/** Where the action bar sits, by the nodes around it */
const where = (on = timeline): string => {
	const bar = on.element.querySelector(".ss-action-bar");
	if (!bar) return "none";
	if (bar.closest(".acme-header")) return "kit";
	return bar.closest(".ss-timeline-toolbar") ? "toolbar" : "bottom";
};
/** The parts of the timeline under its divider, in the order they stack, without the empty ones */
const stack = () =>
	[...timeline.element.children]
		.filter(part => part.childElementCount > 0)
		.map(part => part.querySelector("[data-row]")?.getAttribute("data-row") ?? part.className);

/** A button a view mounts, named so a test can find it again */
const rowView = (id: string): View => {
	const button = document.createElement("button");
	button.dataset["row"] = id;
	return { mount: container => container.append(button), dispose: () => button.remove() };
};
const row = (id: string, area: RowArea, extra: Partial<AreaView> = {}, before?: string): StudioPlugin => ({
	name: `acme-${id}`,
	setup: ({ unstable_areas: areas }) => areas.add(area, { id, ...rowView(id), ...extra }, before)
});
const found = (id: string) => timeline.element.querySelector<HTMLElement>(`[data-row="${id}"]`);
const focused = () => document.activeElement?.getAttribute("data-row") ?? document.activeElement?.getAttribute("data-action");

const slot = (): HTMLElement => {
	const element = document.createElement("span");
	element.dataset["ssArea"] = "timeline.transport";
	return element;
};
/** A kit's own header in place of our transport, holding `children` */
const kitHeader = (...children: HTMLElement[]): StudioPlugin => ({
	name: "acme-kit",
	setup: ({ unstable_replace }) =>
		unstable_replace("transport", {
			name: "acme-transport",
			setup: ({ unstable_areas: areas }) => {
				const header = document.createElement("nav");
				header.className = "acme-header";
				header.append(...children);
				areas.add("timeline.header", { id: "bar", mount: container => container.append(header), dispose: () => header.remove() });
			}
		})
});
const ownTimeline = (): StudioPlugin => ({
	name: "acme-timeline",
	setup: ({ unstable_areas: areas }) => areas.replace("timeline", "timeline", { mount: () => undefined, dispose: () => undefined })
});

describe("our transport", () => {
	it("removing the transport leaves the ruler at the top", async () => {
		await mount();
		const before = stack().length;
		edit.removePlugin("transport");

		expect([before, stack()]).toEqual([2, ["ss-ruler-tracks-wrapper"]]);
	});

	it("never shows where a host removes it before the timeline loads", async () => {
		await mount("desktop", {}, () => edit.removePlugin("transport"));

		expect([toolbars(), time()]).toEqual([0, undefined]);
	});

	it("leaves the edit with the timeline, and comes back working when it loads again", async () => {
		await mount();
		const installed = edit.plugins.has("transport");
		timeline.dispose();
		const gone = edit.plugins.has("transport");
		await timeline.load();
		edit.seek(1);
		press("zoom-in");

		expect([installed, gone, time(), slider()?.value]).toEqual([true, false, "00:01.0 / 00:04.0", "60"]);
	});

	it("sends its buttons and slider through the actions, with their steps", async () => {
		await mount();
		const sent: unknown[] = [];
		edit.use({
			name: "acme-log",
			setup: ({ unstable_actions: actions }) =>
				["playback.toggle", "playhead.step", "timeline.zoom"].forEach(name =>
					actions.wrap<unknown>(name, action => ({
						...action,
						run: payload => {
							sent.push([name, payload]);
							return action.run(payload);
						}
					}))
				)
		});
		["play", "skip-forward", "skip-back", "zoom-in", "zoom-out"].forEach(name => press(name));
		const input = slider()!;
		input.value = "80";
		input.dispatchEvent(new Event("input"));

		expect(sent).toEqual([
			["playback.toggle", undefined],
			["playhead.step", 1],
			["playhead.step", -1],
			["timeline.zoom", "in"],
			["timeline.zoom", "out"],
			["timeline.zoom", 80]
		]);
	});

	it("puts the slider back where a plugin refuses the zoom", async () => {
		await mount();
		edit.use({
			name: "acme-lock",
			setup: ({ unstable_actions: actions }) => actions.wrap("timeline.zoom", action => ({ ...action, can: () => "Locked" }))
		});
		press("zoom-in");
		await settled();

		expect([zoom(), slider()?.value]).toEqual([50, "50"]);
	});

	it("shows the time as it plays, and the last of it once paused", async () => {
		await mount();
		press("play");
		edit.playbackTime = 1.2;
		await nextFrame();
		await nextFrame();
		const playing = [icon(), time()];
		edit.playbackTime = 4;
		edit.pause();

		expect([playing, [icon(), time()]]).toEqual([
			[PAUSE, "00:01.2 / 00:04.0"],
			[PLAY, "00:04.0 / 00:04.0"]
		]);
	});

	it("follows the edit's length", async () => {
		await mount();
		await edit.addClip(0, shape(4));

		expect(time()).toBe("00:00.0 / 00:06.0");
	});

	it("moves its slider with a zoom from an action, a fit or the API", async () => {
		await mount();
		await edit.actions.run("timeline.zoom", 120);
		const action = slider()?.value;
		await edit.actions.run("timeline.zoom", "fit");
		const fit = [zoom(), slider()?.value];
		timeline.setZoom(33.7);

		// The desktop timeline is 1280px wide, less its 16px padding each side, for the edit's 4 seconds
		expect([action, fit, slider()?.value]).toEqual(["120", [200, "200"], "34"]);
	});

	it("leaves the slider under a pointer alone while the edit plays", async () => {
		await mount();
		press("play");
		// The thumb has moved and its input event is still to come
		slider()!.value = "73";
		edit.playbackTime = 0.5;
		await nextFrame();
		await nextFrame();

		expect([time(), slider()!.value]).toEqual(["00:00.5 / 00:04.0", "73"]);
	});

	it("clears the preparing line once the clip that was preparing is deleted", async () => {
		let pending = { pending: 0, total: 0, progress: 1 };
		jest.spyOn(Edit.prototype, "getPendingCaptures").mockImplementation(() => pending);
		await mount();
		jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "queueMicrotask"] });
		pending = { pending: 1, total: 1, progress: 0.4 };
		edit.seek(1);
		const status = () => timeline.element.querySelector(".ss-toolbar-status")?.textContent;
		jest.advanceTimersByTime(499);
		const waiting = status();
		jest.advanceTimersByTime(1000);
		const shown = status();
		pending = { pending: 0, total: 0, progress: 1 };
		jest.useRealTimers();
		await edit.deleteClip(0, 1);

		expect([waiting, shown, status()]).toEqual(["", "Preparing smooth playback · 0 of 1 ready", ""]);
	});

	it("comes back working after a plugin that had the whole timeline leaves", async () => {
		await mount("touch-wide");
		edit.use(ownTimeline());
		const replaced = [toolbars(), where()];
		edit.removePlugin("acme-timeline");
		edit.seek(1);
		press("zoom-in");

		expect([replaced, toolbars(), time(), slider()?.value, where()]).toEqual([[0, "none"], 1, "00:01.0 / 00:04.0", "60", "toolbar"]);
	});
});

it("a timeline made on a disposed edit loads without our transport", async () => {
	await mount();
	timeline.dispose();
	edit.dispose();
	let late: Timeline | undefined;
	const open = async () => {
		late = newTimeline();
		await late.load();
	};

	await expect(open()).resolves.toBeUndefined();
	expect([late && toolbars(late), late?.element.querySelectorAll(".ss-timeline-tracks").length]).toEqual([0, 1]);
});

describe("the areas around our tracks", () => {
	it("stack above the ruler and below the tracks, in order", async () => {
		await mount("desktop", {}, () => edit.removePlugin("transport"));
		edit.use(row("under", "timeline.bottom"));
		edit.use(row("over", "timeline.header"));

		expect(stack()).toEqual(["over", "ss-ruler-tracks-wrapper", "under"]);
	});

	it.each(ROW_AREAS)("a view in %s keeps its nodes and its focus as another comes in ahead of it and goes", async area => {
		await mount("compact");
		const mounted = jest.fn();
		const { mount: show, dispose } = rowView("one");
		const disposed = jest.fn(dispose);
		edit.use(
			row("one", area, {
				mount: container => {
					mounted();
					show(container);
				},
				dispose: disposed
			})
		);
		found("one")?.focus();
		edit.use(row("two", area, {}, "acme-one:one"));
		const during = [focused(), [...timeline.element.querySelectorAll("[data-row]")].map(element => element.getAttribute("data-row"))];
		edit.removePlugin("acme-two");
		resize();
		const after = focused();
		edit.removePlugin("acme-one");

		expect([during, after, mounted.mock.calls.length, disposed.mock.calls.length, found("one")]).toEqual([
			["one", ["two", "one"]],
			"one",
			1,
			1,
			null
		]);
	});

	it.each<Tier>(["compact", "touch-wide"])("our action bar keeps its focus on %s as views come and go around it", async tier => {
		await mount(tier);
		timeline.element.querySelector<HTMLElement>('.ss-action-bar [data-action="undo"]')?.focus();
		const start = [where(), focused()];
		ROW_AREAS.forEach(area => edit.use(row(area, area)));
		const during = [where(), focused()];
		ROW_AREAS.forEach(area => edit.removePlugin(`acme-${area}`));
		resize();

		const at = [tier === "compact" ? "bottom" : "toolbar", "undo"];
		expect([start, during, [where(), focused()]]).toEqual([at, at, at]);
	});

	it.each(ROW_AREAS)("%s goes by the timeline's own tier, whatever the canvas's", async area => {
		await mount("compact");
		edit.use(row("phone", area, { tiers: ["compact"] }));
		edit.use(row("tablet", area, { tiers: ["touch-wide"] }));
		const shown = () => ["phone", "tablet"].filter(found);
		const alone = shown();
		edit.editorState.set({ tier: "desktop" });
		setTier("touch-wide");

		expect([alone, shown()]).toEqual([["phone"], ["tablet"]]);
	});

	it.each<[RowArea, RowArea]>([
		["timeline.header", "timeline.bottom"],
		["timeline.bottom", "timeline.header"],
		["timeline.transport", "timeline.footer"]
	])("one view in %s on tablets and in %s on phones moves between them", async (tablet, phone) => {
		await mount("touch-wide");
		const view = rowView("one");
		edit.use({
			name: "acme-one",
			setup: ({ unstable_areas: areas }) => {
				areas.add(tablet, { id: "tablet", tiers: ["touch-wide"], ...view });
				areas.add(phone, { id: "phone", tiers: ["compact"], ...view });
			}
		});
		const at = () => ROW_AREAS.findLast(area => found("one")?.closest(HOSTS[area]));
		const start = at();
		setTier("compact");
		const moved = at();
		setTier("touch-wide");

		expect([start, moved, at()]).toEqual([tablet, phone, tablet]);
	});

	it("follows a tier that turns as a focused field leaves with its plugin", async () => {
		await mount("touch-wide");
		const input = document.createElement("input");
		edit.use(row("field", "timeline.footer", { mount: container => container.append(input), dispose: () => input.remove() }));
		input.focus();
		// As a keyboard does in some web views. Typing holds the tier until the field goes.
		viewportHeight = 400;
		window.dispatchEvent(new Event("resize"));
		const layout = () => [timeline.element.dataset["ssTier"], timeline.element.style.getPropertyValue("--ss-timeline-padding"), where()];
		const typing = layout();
		edit.removePlugin("acme-field");

		// A phone's time 0 sits at the scroller's centre, which jsdom puts at 0
		expect([typing, layout()]).toEqual([
			["touch-wide", "16px", "toolbar"],
			["compact", "0px", "bottom"]
		]);
	});

	it("stops at a view that brings a new one each time it mounts, and says so", async () => {
		await mount();
		const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
		let made = 0;
		const restless = (areas: PluginAreas): View => ({
			mount: () => {
				made += 1;
				// Ends a loop that nothing else would
				if (made < 5000) areas.replace("timeline.footer", "acme-restless:row", restless(areas));
			},
			dispose: () => undefined
		});
		edit.use({
			name: "acme-restless",
			setup: ({ unstable_areas: areas }) => areas.add("timeline.footer", { id: "row", ...restless(areas) })
		});
		const stopped = made < 5000;
		edit.removePlugin("acme-restless");
		edit.use(row("one", "timeline.footer"));

		expect([stopped, error.mock.calls.length > 0, found("one") !== null]).toEqual([true, true, true]);
	});
});

describe("where the action bar goes", () => {
	it.each<[string, () => HTMLElement[], string, string]>([
		["marks a place for it", () => [slot()], "kit", "toolbar"],
		["marks none", () => [], "bottom", "bottom"]
	])("on a tablet, with a kit's header that %s", async (_, children, at, state) => {
		await mount("touch-wide");
		const ours = [where(), placed()[0]];
		edit.use(kitHeader(...children()));
		const kits = [where(), placed()[0]];
		edit.removePlugin("acme-kit");

		expect([ours, kits, [where(), placed()[0]]]).toEqual([
			["toolbar", "toolbar"],
			[at, state],
			["toolbar", "toolbar"]
		]);
	});

	it.each<[string, () => void]>([
		["removes our transport", () => edit.removePlugin("transport")],
		[
			"takes it out of the area",
			() => edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("timeline.header", "transport:bar") })
		]
	])("on a tablet it goes under the tracks when a host %s", async (_, takeOut) => {
		await mount("touch-wide");
		takeOut();

		expect([where(), placed(), toolbars()]).toEqual(["bottom", ["bottom", false], 0]);
	});

	it("follows a kit's marked element when the kit swaps it, and leaves when it goes", async () => {
		await mount("touch-wide");
		const first = slot();
		edit.use(kitHeader(first));
		const second = slot();
		first.replaceWith(second);
		resize();
		const swapped = [where(), second.contains(timeline.element.querySelector(".ss-action-bar")), first.childElementCount];
		second.remove();
		resize();

		expect([swapped, where(), second.childElementCount]).toEqual([["kit", true, 0], "bottom", 0]);
	});

	it("a plugin's view beside it moves to the element a kit marks next, and leaves while there is none", async () => {
		await mount("touch-wide");
		const first = slot();
		const second = slot();
		edit.use(kitHeader(first));
		const calls: string[] = [];
		const { mount: show, dispose } = rowView("one");
		const view: View = {
			mount: container => {
				calls.push("mount");
				show(container);
			},
			dispose: () => {
				calls.push("dispose");
				dispose();
			}
		};
		edit.use(row("one", "timeline.transport", view));
		const start = first.contains(found("one"));
		first.replaceWith(second);
		resize();
		const moved = [second.contains(found("one")), [...calls]];
		second.remove();
		resize();

		expect([start, moved, calls]).toEqual([true, [true, ["mount"]], ["mount", "dispose"]]);
	});

	it("folds a kit's header away with ours", async () => {
		height = 105;
		await mount("compact");
		edit.use(kitHeader(slot()));

		// The stylesheet hides this row while the timeline is folded
		expect([timeline.element.querySelector(".acme-header")?.closest(".ss-timeline-header") != null, placed(), where()]).toEqual([
			true,
			["bottom", true],
			"bottom"
		]);
	});

	it("tells the editor state once a change, with the bar and the fold together", async () => {
		height = 105;
		await mount("compact");
		const start = placed();
		const seen: unknown[] = [];
		edit.editorState.on(() => seen.push(placed()));
		setTier("touch-wide");
		edit.use(ownTimeline());
		edit.removePlugin("acme-timeline");
		timeline.dispose();

		expect([start, seen]).toEqual([
			["bottom", true],
			[
				["toolbar", false],
				["hidden", false],
				["toolbar", false],
				["hidden", false]
			]
		]);
	});

	it("keeps the editor state hidden where the option turns the bar off", async () => {
		height = 105;
		await mount("compact", { actionBar: "never" });

		expect([where(), placed()]).toEqual(["none", ["hidden", false]]);
	});

	it("counts a plugin's row under the tracks in the room the divider leaves", async () => {
		await mount();
		edit.use(row("one", "timeline.bottom"));
		const under = found("one")?.closest<HTMLElement>(".ss-timeline-bottom");
		if (under) under.getBoundingClientRect = () => ({ height: 40 }) as DOMRect;
		const drag = (type: string, clientY: number) => new MouseEvent(type, { bubbles: true, button: 0, clientY });
		timeline.element.querySelector(".ss-timeline-divider")!.dispatchEvent(drag("pointerdown", 400));
		document.dispatchEvent(drag("pointermove", 2000));
		document.dispatchEvent(drag("pointerup", 2000));

		expect(timeline.element.parentElement?.style.height).toBe("190px");
	});
});

describe("two timelines on one edit", () => {
	const works = (on: Timeline): unknown[] => {
		edit.seek(1);
		const at = time(on);
		edit.pause();
		press("play", on);
		const { isPlaying } = edit;
		edit.pause();
		on.setZoom(50);
		press("zoom-in", on);
		return [toolbars(on), at, isPlaying, slider(on)?.value, on.element.style.getPropertyValue("--ss-timeline-pixels-per-second")];
	};
	const WORKING = [1, "00:01.0 / 00:04.0", true, "60", "60"];

	it("the second has the transport when the first goes between its making and its load", async () => {
		await mount();
		const second = newTimeline();
		timeline.dispose();
		const between = edit.plugins.has("transport");
		await second.load();

		expect([between, works(second)]).toEqual([true, WORKING]);
		second.dispose();
		expect(edit.plugins.has("transport")).toBe(false);
	});

	it("the one loaded last has the areas, and the one before gets them back once it goes", async () => {
		await mount("touch-wide");
		edit.use(row("under", "timeline.bottom"));
		const second = newTimeline();
		await second.load();
		const under = (on: Timeline) => on.element.querySelectorAll('[data-row="under"]').length;
		const both = [toolbars(timeline), toolbars(second), under(timeline), under(second), where(timeline), where(second)];
		const working = works(second);
		second.dispose();

		expect([both, working]).toEqual([[0, 1, 0, 1, "none", "toolbar"], WORKING]);
		expect([works(timeline), under(timeline), where(timeline), placed()]).toEqual([WORKING, 1, "toolbar", ["toolbar", false]]);
	});

	it("the one before goes without taking anything from the last", async () => {
		await mount("touch-wide");
		const second = newTimeline();
		await second.load();
		const undo = second.element.querySelector<HTMLElement>('.ss-action-bar [data-action="undo"]');
		undo?.focus();
		const seen: unknown[] = [];
		edit.editorState.on(() => seen.push(placed()));
		resize();
		timeline.dispose();
		const told = [...seen];

		expect([edit.plugins.has("transport"), told, document.activeElement === undo, works(second), where(second)]).toEqual([
			true,
			[],
			true,
			WORKING,
			"toolbar"
		]);
	});

	it("the slider follows its own timeline's zoom", async () => {
		await mount();
		const second = newTimeline();
		await second.load();
		timeline.setZoom(100);
		const last = [slider(second)?.value, zoom()];
		second.dispose();

		expect([last, slider()?.value, zoom()]).toEqual([["50", 50], "100", 100]);
	});

	it("making a second leaves the zoom of the one that is loaded", async () => {
		await mount();
		timeline.setZoom(120);
		const second = newTimeline();
		const made = [slider()?.value, zoom()];
		second.dispose();
		press("zoom-in");

		expect([made, slider()?.value, timeline.element.style.getPropertyValue("--ss-timeline-pixels-per-second")]).toEqual([["120", 120], "144", "144"]);
	});

	it("while none is loaded, the state has the zoom of the one made or zoomed last", async () => {
		await mount();
		timeline.setZoom(120);
		timeline.dispose();
		const second = newTimeline();
		const made = zoom();
		second.setZoom(80);
		const zoomed = zoom();
		await second.load();

		expect([made, zoomed, zoom(), slider(second)?.value]).toEqual([50, 80, 80, "80"]);
	});

	it("the state follows the last to a plugin's timeline that shows there alone", async () => {
		height = 105;
		await mount("compact");
		edit.use({
			name: "acme-timeline",
			setup: ({ unstable_areas: areas }) =>
				areas.replace("timeline", "timeline", { tiers: ["touch-wide"], mount: () => undefined, dispose: () => undefined })
		});
		const alone = placed();
		width = WIDTHS["touch-wide"];
		const second = newTimeline();
		await second.load();
		const both = [where(second), placed()];
		second.dispose();

		expect([alone, both, placed()]).toEqual([
			["bottom", true],
			["none", ["hidden", false]],
			["bottom", true]
		]);
	});

	it("a plugin's whole timeline shows in the last alone", async () => {
		await mount();
		const second = newTimeline();
		await second.load();
		const host = document.createElement("b");
		edit.use({
			name: "acme-timeline",
			setup: ({ unstable_areas: areas }) =>
				areas.replace("timeline", "timeline", { mount: container => container.append(host), dispose: () => host.remove() })
		});
		const tracks = (on: Timeline) => on.element.querySelectorAll(".ss-timeline-tracks").length;
		const both = [tracks(timeline), tracks(second), second.element.contains(host)];
		second.dispose();

		expect([both, tracks(timeline), timeline.element.contains(host)]).toEqual([[1, 0, true], 0, true]);
	});

	describe("whose `transport` it is", () => {
		const theirs = (): StudioPlugin => ({ ...row("theirs", "timeline.header"), name: "transport" });

		it("one the host installed stays when both go", async () => {
			coarse = false;
			width = WIDTHS.desktop;
			await newEdit();
			edit.use(theirs());
			timeline = newTimeline();
			const second = newTimeline();
			await timeline.load();
			await second.load();
			const shown = [toolbars(second), second.element.querySelectorAll('[data-row="theirs"]').length];
			second.dispose();
			const back = found("theirs") !== null;
			timeline.dispose();

			expect([shown, back, edit.plugins.has("transport")]).toEqual([[0, 1], true, true]);
		});

		it("one the host put in place of ours stays when both go", async () => {
			await mount();
			const second = newTimeline();
			edit.removePlugin("transport");
			const removed = edit.plugins.has("transport");
			edit.use(theirs());
			second.dispose();
			timeline.dispose();

			expect([removed, edit.plugins.has("transport")]).toEqual([false, true]);
		});

		it("ours, held out by a kit, comes back for the timeline that is left and goes with it", async () => {
			coarse = false;
			width = WIDTHS.desktop;
			await newEdit();
			edit.use(kitHeader());
			timeline = newTimeline();
			const second = newTimeline();
			timeline.dispose();
			await second.load();
			const held = [toolbars(second), second.element.querySelectorAll(".acme-header").length];
			edit.removePlugin("acme-kit");
			const back = toolbars(second);
			second.dispose();

			expect([held, back, edit.plugins.has("transport")]).toEqual([[0, 1], 1, false]);
		});

		it("ours, held out by a kit as its last timeline goes, stays gone", async () => {
			await mount();
			const installed = edit.plugins.has("transport");
			edit.use(kitHeader());
			timeline.dispose();
			edit.removePlugin("acme-kit");

			expect([installed, edit.plugins.has("transport")]).toEqual([true, false]);
		});
	});
});
