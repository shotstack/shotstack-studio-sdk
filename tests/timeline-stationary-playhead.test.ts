/** @jest-environment jsdom */
import type { Edit } from "@core/edit-session";
import { EditorStateStore } from "@core/editor-state";
import { AssetLoadTracker } from "@core/events/asset-load-tracker";
import { EditEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { sec } from "@core/timing/types";
import { Timeline, type TimelineOptions } from "@timeline/timeline";
import pluginRegistries, { withPluginHost } from "./helpers/plugin-registries";

type Tier = "compact" | "touch-wide" | "desktop";

const WIDTHS: Record<Tier, number> = { compact: 390, "touch-wide": 1100, desktop: 1280 };

function createEdit(duration: number) {
	const events = new EventEmitter();
	const config = {
		timeline: { tracks: [{ clips: [{ id: "clip-1", asset: { type: "html5", html: "<p>Title</p>" }, start: 0, length: duration }] }] }
	};
	// What an undo's reveal finds: a 5 s clip at 30 s
	const player = { clipId: "clip-1", clipConfiguration: { asset: { type: "html5" } }, getStart: () => 30, getLength: () => 5 };
	const edit = {
		events,
		getClipId: () => "clip-1",
		getSelectedClipInfo: () => null,
		getPlayerByClipId: () => player,
		findClipIndices: () => ({ trackIndex: 0, clipIndex: 0 }),
		getPlayerClip: () => player,
		assetLoader: { loadTracker: new AssetLoadTracker() },
		editorState: new EditorStateStore(),
		...pluginRegistries(),
		getInternalEvents: () => events,
		getResolvedEdit: () => config,
		getEdit: () => config,
		selected: false,
		isClipSelected: (): boolean => edit.selected,
		selectClip: jest.fn(),
		clearSelection: jest.fn(),
		getClipGenerationState: () => undefined,
		getClipError: () => null,
		getPendingCaptures: () => ({ pending: 0, total: 0, progress: 1 }),
		getClipCaptureProgress: () => null,
		playbackTime: sec(0),
		totalDuration: sec(duration),
		isPlaying: false,
		play() {
			edit.isPlaying = true;
			events.emit(EditEvent.PlaybackPlay);
		},
		// As the real one: clamp, pause, and the pause event redraws the timeline
		seek: jest.fn((time: number) => {
			edit.playbackTime = sec(Math.max(0, Math.min(time, duration)));
			edit.isPlaying = false;
			events.emit(EditEvent.PlaybackPause);
		})
	};
	return withPluginHost(edit);
}

function pointerEvent(type: string, clientX: number): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, { pointerType: { value: "touch" }, pointerId: { value: 1 }, clientX: { value: clientX }, clientY: { value: 10 } });
	return event;
}

function touchEvent(type: string, xs: number[], target: Element, clientY = 60): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	const touches = xs.map(clientX => ({ clientX, clientY, target }));
	Object.defineProperties(event, { touches: { value: touches }, changedTouches: { value: touches } });
	return event;
}

/** Two fingers 100px apart around x 150 spread to 200px apart: twice the zoom */
function pinch(target: HTMLElement): void {
	target.dispatchEvent(touchEvent("touchstart", [100, 200], target));
	target.dispatchEvent(touchEvent("touchmove", [50, 250], target));
}

let coarse: boolean;
let width: number;
let layoutHeight: number;
let containerHeight: number;
let pointerListeners: Set<() => void>;
let observers: ResizeObserverCallback[];
let frames: Map<number, FrameRequestCallback>;
let mounted: Timeline[];
let scrolls: WeakMap<Element, number>;

const resize = () => observers.forEach(callback => callback([], {} as ResizeObserver));

/** Runs the callbacks queued before this frame, in the order they were requested, as a browser does */
function frame(): void {
	const due = [...frames.values()];
	frames.clear();
	due.forEach(callback => callback(performance.now()));
}

/** A scroll event, with the browser's own scrolling at `reported`: on iOS, that can be from before the timeline's last write */
function scrolled(tracks: HTMLElement, reported?: number): void {
	if (reported !== undefined) scrolls.set(tracks, reported);
	tracks.dispatchEvent(new Event("scroll"));
}

const touch = (target: Element) => target.dispatchEvent(touchEvent("touchstart", [100], target));

/** The finger moves by (dx, dy) from where `touch` put it down */
const swipe = (target: Element, dx: number, dy: number) => target.dispatchEvent(touchEvent("touchmove", [100 + dx], target, 60 + dy));

const writes = () => (Object.getOwnPropertyDescriptor(Element.prototype, "scrollLeft")!.set as jest.Mock).mock.calls.length;

/** Every finger lifts and the scroll settles */
function lift(tracks: HTMLElement): void {
	tracks.dispatchEvent(touchEvent("touchend", [], tracks));
	jest.advanceTimersByTime(150);
}

/** The browser's limit: the content between two origin-wide gutters (padding on the right in compact, margin elsewhere), less the visible width */
function maxScroll(tracks: Element): number {
	const root = tracks.closest<HTMLElement>(".ss-html-timeline")!;
	const origin = parseFloat(root.style.getPropertyValue("--ss-timeline-padding")) || 0;
	const content = parseFloat((tracks.firstElementChild as HTMLElement).style.width) || 0;
	return Math.max(0, 2 * origin + content - tracks.clientWidth);
}

beforeEach(() => {
	jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "nextTick", "queueMicrotask"] });
	coarse = true;
	width = WIDTHS.compact;
	layoutHeight = 800;
	containerHeight = 300;
	pointerListeners = new Set();
	observers = [];
	frames = new Map();
	mounted = [];

	let nextFrame = 0;
	jest.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
		nextFrame += 1;
		frames.set(nextFrame, callback);
		return nextFrame;
	});
	jest.spyOn(window, "cancelAnimationFrame").mockImplementation(id => frames.delete(id));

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
			observers.push(callback);
		}
	} as unknown as typeof ResizeObserver;
	Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => layoutHeight });

	jest.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function scrollerWidth(this: Element) {
		return this.classList.contains("ss-timeline-tracks") ? width : 0;
	});
	// A browser clamps scrollLeft to the content and rounds it to a device pixel; a read lays out, and the range growing back later doesn't undo its clamp
	scrolls = new WeakMap();
	jest.spyOn(Element.prototype, "scrollLeft", "get").mockImplementation(function getScroll(this: Element) {
		const value = Math.min(scrolls.get(this) ?? 0, maxScroll(this));
		scrolls.set(this, value);
		return value;
	});
	jest.spyOn(Element.prototype, "scrollLeft", "set").mockImplementation(function setScroll(this: Element, value: number) {
		scrolls.set(this, Math.round(Math.max(0, Math.min(value, maxScroll(this)))));
	});
});

afterEach(() => {
	mounted.forEach(timeline => timeline.dispose());
	document.body.replaceChildren();
	jest.restoreAllMocks();
	jest.useRealTimers();
});

async function mount(tier: Tier, duration = 40, options: TimelineOptions = { actionBar: "never" }) {
	coarse = tier !== "desktop";
	width = tier === "compact" ? width : WIDTHS[tier];
	const edit = createEdit(duration);
	const container = document.createElement("div");
	container.getBoundingClientRect = () => ({ width, height: parseFloat(container.style.height) || containerHeight }) as DOMRect;
	document.body.append(container);
	const timeline = new Timeline(edit as never, container, options);
	timeline.registerClipRenderer("html5", { render: () => {} });
	await timeline.load();
	mounted.push(timeline);

	const find = (selector: string) => timeline.element.querySelector<HTMLElement>(selector)!;
	return {
		edit,
		timeline,
		tracks: find(".ss-timeline-tracks"),
		ruler: find(".ss-timeline-ruler"),
		playhead: find(".ss-playhead"),
		content: find(".ss-tracks-content"),
		origin: () => timeline.element.style.getPropertyValue("--ss-timeline-padding")
	};
}

const setTier = (tier: Tier) => {
	coarse = tier !== "desktop";
	width = WIDTHS[tier];
	pointerListeners.forEach(listener => listener());
	resize();
};

describe("compact timeline: the playhead holds still and time scrolls under it", () => {
	it("puts time 0 under the scroller's centre and holds the playhead there, through a rotation", async () => {
		const { origin, playhead } = await mount("compact");

		expect(origin()).toBe("195px");
		expect(playhead.style.left).toBe("195px");
		expect(playhead.style.transform).toBe("");

		// A phone on its side: wide, but short enough to stay compact
		width = 844;
		layoutHeight = 360;
		resize();

		expect(origin()).toBe("422px");
		expect(playhead.style.left).toBe("422px");
	});

	it.each<Tier>(["touch-wide", "desktop"])("keeps the 16px origin on %s", async tier => {
		const { origin, playhead } = await mount(tier);

		expect(origin()).toBe("16px");
		expect(playhead.style.left).toBe("16px");
	});

	it("scrolls with playback under a resting finger and never seeks on its own scroll's echo, however late or rounded", async () => {
		const { edit, tracks } = await mount("compact");
		edit.playbackTime = sec(3);
		touch(tracks);
		// Under the slop, so still a tap
		swipe(tracks, 4, 1);

		edit.play();
		expect(tracks.scrollLeft).toBe(150);
		scrolled(tracks);

		// 150.65 rounds to 151, and the echo of the write to 150 lands only after it
		edit.playbackTime = sec(3.013);
		frame();
		scrolled(tracks);
		frame();

		expect(tracks.scrollLeft).toBe(151);
		expect(edit.seek).not.toHaveBeenCalled();
		expect(edit.isPlaying).toBe(true);
	});

	it.each<[string, (tracks: HTMLElement) => void]>([
		[
			"touch",
			tracks => {
				touch(tracks);
				swipe(tracks, -30, 0);
			}
		],
		["wheel", tracks => tracks.dispatchEvent(new WheelEvent("wheel", { deltaX: 30, bubbles: true }))],
		["key", tracks => tracks.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))]
	])("pauses where a user's scroll by %s lands, seeking once a frame", async (_, start) => {
		const { edit, tracks } = await mount("compact");
		edit.playbackTime = sec(3);
		edit.play();

		start(tracks);
		scrolled(tracks, 240);
		scrolled(tracks, 250);
		expect(edit.seek).not.toHaveBeenCalled();
		// The play loop mustn't pull the scroll back
		edit.playbackTime = sec(3.02);
		frame();
		frame();

		expect(edit.seek.mock.calls).toEqual([[5]]);
		expect(edit.isPlaying).toBe(false);
		expect(tracks.scrollLeft).toBe(250);
	});

	it("keeps the playhead's time through a zoom, from the API or the toolbar", async () => {
		const { edit, timeline, tracks } = await mount("compact");
		edit.seek(5);

		timeline.setZoom(100);
		expect(tracks.scrollLeft).toBe(500);

		timeline.element.querySelector<HTMLElement>('[data-action="zoom-in"]')!.click();
		expect(tracks.scrollLeft).toBe(600);
		expect(edit.seek).toHaveBeenCalledTimes(1);
	});

	it("corrects the clamp a narrower zoom causes in the same frame, so playback carries on", async () => {
		const { edit, timeline, tracks } = await mount("compact", 8);
		edit.seek(5);
		timeline.setZoom(100);
		edit.play();
		expect(tracks.scrollLeft).toBe(500);

		const slider = timeline.element.querySelector<HTMLInputElement>(".ss-zoom-slider")!;
		slider.value = "50";
		slider.dispatchEvent(new Event("input"));
		frame();
		// The content shrank to 400px and clamped the scroll from 500, then the play loop wrote 250
		scrolled(tracks);
		frame();

		expect(tracks.scrollLeft).toBe(250);
		expect(edit.seek).toHaveBeenCalledTimes(1);
		expect(edit.isPlaying).toBe(true);
	});

	it("pinches about the playhead and keeps its time, though each scroll event reports the write before", async () => {
		const { edit, tracks } = await mount("compact");
		edit.seek(12);
		edit.seek.mockClear();

		tracks.dispatchEvent(touchEvent("touchstart", [100, 200], tracks));
		let previous = tracks.scrollLeft;
		[5, 10, 15].forEach(spread => {
			tracks.dispatchEvent(touchEvent("touchmove", [100 - spread, 200 + spread], tracks));
			const written = tracks.scrollLeft;
			scrolled(tracks, previous);
			previous = written;
			frame();
		});
		lift(tracks);

		expect(edit.seek).not.toHaveBeenCalled();
		expect(edit.playbackTime).toBe(12);
		expect(tracks.scrollLeft).toBe(previous);
	});

	it.each<[number, string, number | undefined]>([
		[50, "where the pan began", 111],
		[200, "where the pan began", 444],
		[200, "the first of two writes still in flight", 448],
		[200, "each write", undefined]
	])("plays on through a vertical swipe at %i px/s, its scroll events reporting %s", async (pps, _, reported) => {
		const { edit, timeline, tracks } = await mount("compact");
		timeline.setZoom(pps);
		edit.playbackTime = sec(2.22);
		edit.play();
		scrolled(tracks, tracks.scrollLeft);
		// The play loop's writes land in the browser after the finger does
		[2.24, 2.26].forEach(time => {
			edit.playbackTime = sec(time);
			frame();
		});
		touch(tracks);
		swipe(tracks, 5, 30);
		const written = writes();
		// iOS drops writes while a finger pans the scroller
		[2.28, 2.3].forEach(time => {
			edit.playbackTime = sec(time);
			frame();
			scrolled(tracks, reported);
		});
		expect(writes()).toBe(written);
		lift(tracks);
		frame();

		expect(edit.seek).not.toHaveBeenCalled();
		expect(edit.isPlaying).toBe(true);
		expect(tracks.scrollLeft).toBe(Math.round(2.3 * pps));
	});

	it("lets go when a drag removes the touched clip before its lift, so playback scrolls again", async () => {
		const { edit, tracks } = await mount("compact");
		const clip = tracks.querySelector(".ss-clip")!;
		touch(clip);
		swipe(clip, -30, 0);
		// A move to another track re-renders the source track, so the lift lands on a node outside the document
		clip.remove();
		clip.dispatchEvent(touchEvent("touchend", [], clip));
		jest.advanceTimersByTime(150);

		edit.playbackTime = sec(5);
		edit.play();
		frame();

		expect(tracks.scrollLeft).toBe(250);
	});

	it("lets go of a touch on the scroller when a trip out of compact takes its lift listener, so playback scrolls on return", async () => {
		const { edit, tracks } = await mount("compact");
		touch(tracks);
		setTier("touch-wide");
		setTier("compact");

		edit.playbackTime = sec(5);
		edit.play();
		frame();

		expect(tracks.scrollLeft).toBe(250);
	});

	it("scrubs through a fling's momentum until its scroll settles", async () => {
		const { edit, tracks } = await mount("compact");
		touch(tracks);
		swipe(tracks, -30, 0);
		scrolled(tracks, 100);
		frame();
		tracks.dispatchEvent(touchEvent("touchend", [], tracks));
		jest.advanceTimersByTime(140);
		scrolled(tracks, 150);
		frame();
		jest.advanceTimersByTime(140);
		scrolled(tracks, 160);
		frame();
		jest.advanceTimersByTime(150);
		scrolled(tracks, 200);
		frame();

		expect(edit.seek.mock.calls).toEqual([[2], [3], [3.2]]);
		expect(tracks.scrollLeft).toBe(160);
	});

	it("keeps a hold while a finger stays down, and ends it on a cancel", async () => {
		const { edit, tracks } = await mount("compact");
		edit.seek(5);
		edit.seek.mockClear();

		// Any second finger on the timeline starts a pinch, so a partial lift on the scroller only ever comes from a pinch's hold
		tracks.dispatchEvent(touchEvent("touchstart", [100, 200], tracks));
		tracks.dispatchEvent(touchEvent("touchend", [200], tracks));
		jest.advanceTimersByTime(150);
		scrolled(tracks, 244);
		expect(tracks.scrollLeft).toBe(244);

		tracks.dispatchEvent(touchEvent("touchcancel", [], tracks));
		jest.advanceTimersByTime(150);

		expect(tracks.scrollLeft).toBe(250);
		expect(edit.seek).not.toHaveBeenCalled();
	});

	it("listens for scrubbing input only while compact, through a reload", async () => {
		const add = jest.spyOn(EventTarget.prototype, "addEventListener");
		const remove = jest.spyOn(EventTarget.prototype, "removeEventListener");
		const touchListeners = (spy: jest.SpyInstance, target: Element) =>
			spy.mock.calls.filter(([type], i) => type === "touchstart" && spy.mock.contexts[i] === target).length;
		expect(touchListeners(add, (await mount("desktop")).tracks)).toBe(0);

		width = WIDTHS.compact;
		const { edit, timeline, tracks } = await mount("compact");
		setTier("touch-wide");
		expect(touchListeners(remove, tracks)).toBe(1);
		setTier("compact");
		timeline.dispose();
		await timeline.load();
		const reloaded = timeline.element.querySelector<HTMLElement>(".ss-timeline-tracks")!;
		touch(reloaded);
		swipe(reloaded, -30, 0);
		scrolled(reloaded, 100);
		frame();

		expect(edit.seek.mock.calls).toEqual([[2]]);
	});

	it.each(["no finger", "a still finger", "a finger that moved sideways"])(
		"plays on through a rotation's stale and late scroll events under %s",
		async finger => {
			const { edit, tracks } = await mount("compact");
			edit.playbackTime = sec(26.08);
			edit.play();
			scrolled(tracks, 1304);
			if (finger !== "no finger") touch(tracks);
			if (finger.endsWith("sideways")) swipe(tracks, -30, 0);

			width = 874;
			layoutHeight = 338;
			resize();
			edit.playbackTime = sec(26.2);
			frame();
			scrolled(tracks, 1304);
			frame();
			scrolled(tracks, 1310);
			frame();

			expect(edit.seek).not.toHaveBeenCalled();
			expect(edit.isPlaying).toBe(true);
			expect(tracks.scrollLeft).toBe(1310);
		}
	);

	it("puts back a scroll no sideways input made: an engine's adjustment during a vertical wheel, or `scrollTo()`", async () => {
		const { edit, timeline, tracks } = await mount("compact");
		edit.seek(5);
		edit.seek.mockClear();

		tracks.dispatchEvent(new WheelEvent("wheel", { deltaY: 30, bubbles: true }));
		scrolled(tracks, 244);
		expect(tracks.scrollLeft).toBe(250);
		timeline.scrollTo(sec(10));

		expect(edit.seek).not.toHaveBeenCalled();
		expect(tracks.scrollLeft).toBe(250);
	});

	it.each<[Tier, number]>([
		["compact", 0],
		["touch-wide", 2]
	])("seeks from a ruler tap and click on %s %i times", async (tier, seeks) => {
		const { edit, ruler } = await mount(tier);
		let captured: number | null = null;
		ruler.setPointerCapture = (id: number) => {
			captured = id;
		};
		ruler.hasPointerCapture = (id: number) => captured === id;

		ruler.dispatchEvent(pointerEvent("pointerdown", 300));
		ruler.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 300 }));

		expect(edit.seek).toHaveBeenCalledTimes(seeks);
	});

	it("reaches the last second at the lowest zoom", async () => {
		// A 1,000px phone on its side
		width = 1000;
		layoutHeight = 360;
		const { edit, timeline, tracks, content, origin } = await mount("compact");

		timeline.setZoom(10);
		expect(origin()).toBe("500px");
		expect(content.style.width).toBe("400px");

		touch(tracks);
		swipe(tracks, -30, 0);
		scrolled(tracks, 390);
		frame();
		scrolled(tracks, 10_000);
		frame();

		expect(edit.seek.mock.calls).toEqual([[39], [40]]);
	});

	it("keeps the playhead's time on screen when it widens to touch-wide", async () => {
		const { edit, tracks, content, playhead, origin } = await mount("compact");
		edit.seek(20);
		expect(tracks.scrollLeft).toBe(1000);

		setTier("touch-wide");

		expect(origin()).toBe("16px");
		// 60 s of extended timeline at 50 px/s
		expect(content.style.width).toBe("3000px");
		const x = parseFloat(playhead.style.left) + Number(playhead.style.transform.match(/translateX\((-?[\d.]+)px\)/)![1]);
		expect(x).toBeGreaterThanOrEqual(0);
		expect(x).toBeLessThanOrEqual(WIDTHS["touch-wide"]);
		expect(edit.seek).toHaveBeenCalledTimes(1);
	});

	it.each([true, false])("keeps its time through a rotation whose clamp reaches the scroll handler first (playing: %s)", async playing => {
		const { edit, tracks } = await mount("compact");
		edit.seek(38);
		edit.seek.mockClear();
		if (playing) edit.play();
		expect(tracks.scrollLeft).toBe(1900);

		// Turned on its side, the phone lays out the wider scroller under the old gutters, which clamps 38 s back to 30.92 s
		width = 844;
		layoutHeight = 360;
		window.dispatchEvent(new Event("resize"));
		expect(tracks.scrollLeft).toBe(1546);
		scrolled(tracks);
		frame();
		resize();
		frame();

		expect(edit.seek).not.toHaveBeenCalled();
		expect(edit.isPlaying).toBe(playing);
		expect(tracks.scrollLeft).toBe(1900);
	});

	it.each([true, false])("reveals an undo's clip by its row alone, leaving the time where it is (playing: %s)", async playing => {
		const { edit, tracks } = await mount("compact");
		edit.seek(5);
		edit.seek.mockClear();
		if (playing) edit.play();

		edit.events.emit(EditEvent.ClipUpdated, { current: { trackIndex: 0, clipIndex: 0 } });
		edit.events.emit(EditEvent.EditUndo);
		scrolled(tracks);
		frame();

		expect(edit.seek).not.toHaveBeenCalled();
		expect(tracks.scrollLeft).toBe(250);
		expect(edit.isPlaying).toBe(playing);
	});
});

describe.each<Tier>(["touch-wide", "desktop"])("%s timeline: the playhead rides the content", tier => {
	it("scrolls without seeking, the playhead moving with the content", async () => {
		const { edit, tracks, playhead } = await mount(tier);

		tracks.scrollLeft = 300;
		scrolled(tracks);
		frame();

		expect(edit.seek).not.toHaveBeenCalled();
		expect(playhead.style.transform).toBe("translateX(-300px)");
	});

	it("pinches about the fingers' midpoint", async () => {
		const { tracks } = await mount(tier);
		tracks.scrollLeft = 100;

		pinch(tracks);

		// Midpoint x 150 at scrollLeft 100 is (150 + 100 - 16) / 50 = 4.68 s
		expect(tracks.scrollLeft).toBe(Math.round(16 + 4.68 * 100 - 150));
	});
});

describe("a tier that turns while a plugin's timeline shows", () => {
	it("leaves ours at its own start once the plugin goes", async () => {
		const { edit, timeline, origin } = await mount("compact");
		const { plugins } = edit as unknown as Pick<Edit, "plugins">;
		plugins.use({
			name: "acme-timeline",
			setup: ({ unstable_areas: areas }) => areas.replace("timeline", "timeline", { mount: () => undefined, dispose: () => undefined })
		});
		setTier("desktop");
		plugins.remove("acme-timeline");

		expect([origin(), timeline.element.querySelector<HTMLElement>(".ss-playhead")?.style.left]).toEqual(["16px", "16px"]);
	});
});

describe("folding a compact timeline", () => {
	const control = (timeline: Timeline, name: string) => timeline.element.querySelector<HTMLButtonElement>(`.ss-action-bar [data-action="${name}"]`)!;

	it("moves neither the scroll, the origin nor the time as it folds, opens its tracks and hides them", async () => {
		const { edit, timeline, tracks, origin } = await mount("compact", 40, { actionBar: "auto" });
		edit.seek(12);
		const at = { scroll: tracks.scrollLeft, origin: origin() };
		expect(at.scroll).toBe(600);
		edit.seek.mockClear();

		containerHeight = 105;
		resize();
		expect(timeline.element.hasAttribute("data-ss-folded")).toBe(true);
		control(timeline, "tracks").click();
		expect(timeline.element.hasAttribute("data-ss-folded")).toBe(true);
		control(timeline, "tracks").click();
		frame();
		frame();

		expect(timeline.element.hasAttribute("data-ss-folded")).toBe(true);
		expect({ scroll: tracks.scrollLeft, origin: origin() }).toEqual(at);
		expect(edit.seek).not.toHaveBeenCalled();
	});
});

describe("a selection that clears", () => {
	it("is drawn cleared at once, whatever cleared it", async () => {
		const { edit, timeline } = await mount("desktop");
		const selected = () => timeline.element.querySelectorAll(".ss-clip.selected").length;
		edit.selected = true;
		edit.events.emit(EditEvent.ClipSelected, {});
		expect(selected()).toBe(1);

		edit.selected = false;
		edit.events.emit(EditEvent.SelectionCleared);

		expect(selected()).toBe(0);
	});
});
