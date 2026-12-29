/** @jest-environment jsdom */
import { EditorStateStore } from "@core/editor-state";
import { AssetLoadTracker } from "@core/events/asset-load-tracker";
import { EventEmitter } from "@core/events/event-emitter";
import { sec } from "@core/timing/types";
import { Timeline } from "@timeline/timeline";

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";
import pluginRegistries from "./helpers/plugin-registries";

async function mountTimeline() {
	const events = new EventEmitter();
	const config = { timeline: { tracks: [{ clips: [{ id: "clip-1", asset: { type: "html5", html: "<p>Title</p>" }, start: 0, length: 5 }] }] } };
	const edit = {
		events,
		editorState: new EditorStateStore(),
		...pluginRegistries(),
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
	const container = document.createElement("div");
	document.body.appendChild(container);
	const timeline = new Timeline(edit as never, container);
	timeline.registerClipRenderer("html5", { render: () => {} });
	await timeline.load();

	const root = container.querySelector<HTMLElement>(".ss-html-timeline")!;
	const tracks = container.querySelector<HTMLElement>(".ss-timeline-tracks")!;
	// jsdom keeps no scroll position; the rects it reports all sit at 0, so client x is the scroller's own x
	let scrollLeft = 100;
	Object.defineProperty(tracks, "scrollLeft", {
		get: () => scrollLeft,
		set: (value: number) => {
			scrollLeft = Math.max(0, value);
		}
	});
	const pps = () => Number(root.style.getPropertyValue("--ss-timeline-pixels-per-second"));
	return { edit, timeline, root, tracks, pps, ruler: container.querySelector<HTMLElement>(".ss-timeline-ruler")! };
}

/** A touch event with fingers at these client x positions, each on the element at the same index (or the first), as jsdom has no Touch */
function touchEvent(type: string, xs: number[], targets: Element[]): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "touches", { value: xs.map((clientX, i) => ({ clientX, clientY: 60, target: targets[i] ?? targets[0] })) });
	return event;
}

function pointerEvent(type: string, pointerId: number): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		pointerType: { value: "touch" },
		pointerId: { value: pointerId },
		button: { value: 0 },
		buttons: { value: type === "pointerup" ? 0 : 1 },
		clientX: { value: 40 },
		clientY: { value: 60 }
	});
	return event;
}

/** Puts two fingers 100px apart around x 150, then moves them to `to` */
function pinch(target: HTMLElement, to: number[]): void {
	target.dispatchEvent(touchEvent("touchstart", [100, 200], [target]));
	target.dispatchEvent(touchEvent("touchmove", to, [target]));
}

const gesture = (root: HTMLElement, type: string) => {
	const event = new Event(type, { bubbles: true, cancelable: true });
	root.dispatchEvent(event);
	return event.defaultPrevented;
};

afterEach(() => {
	jest.useRealTimers();
	document.body.replaceChildren();
});

describe("timeline pinch", () => {
	it("doubles pixels per second when the fingers spread from 100px to 200px apart", async () => {
		const { tracks, pps } = await mountTimeline();
		expect(pps()).toBe(50);

		pinch(tracks, [50, 250]);

		expect(pps()).toBe(100);
	});

	it("tells the editor state its zoom, from the zoom it starts at", async () => {
		const { edit, timeline, ruler } = await mountTimeline();
		timeline.setZoom(150);
		pinch(ruler, [50, 250]);
		const zoomed = edit.editorState.get().timelineZoom;

		const remounted = new Timeline(edit as never, document.createElement("div"));
		await remounted.load();

		expect([zoomed, edit.editorState.get().timelineZoom]).toEqual([200, 50]);
		remounted.dispose();
	});

	it("holds the zoom to the timeline's limit", async () => {
		const { timeline, ruler, pps } = await mountTimeline();
		timeline.setZoom(150);

		pinch(ruler, [50, 250]);

		expect(pps()).toBe(200);
	});

	it("keeps the time under the fingers' midpoint", async () => {
		const { tracks } = await mountTimeline();
		// Midpoint x 150 at scrollLeft 100 is (150 + 100 - 16) / 50 = 4.68 s
		pinch(tracks, [50, 250]);

		expect(tracks.scrollLeft).toBeCloseTo(16 + 4.68 * 100 - 150);
	});

	it("keeps the time under the midpoint when the scroller sits away from the page's edge", async () => {
		const { tracks } = await mountTimeline();
		tracks.getBoundingClientRect = () => ({ left: 40, top: 0, width: 400, height: 200, right: 440, bottom: 200, x: 40, y: 0, toJSON: () => ({}) });
		// Midpoint x 150 is 110 px into the scroller: (110 + 100 - 16) / 50 = 3.88 s
		pinch(tracks, [50, 250]);

		expect(tracks.scrollLeft).toBeCloseTo(16 + 3.88 * 100 - 110);
	});

	it("widens the tracks at once while playback defers rendering, so the scroll isn't held to the old width", async () => {
		const { timeline, tracks } = await mountTimeline();
		const content = tracks.querySelector<HTMLElement>(".ss-tracks-content")!;
		timeline.beginInteraction();

		pinch(tracks, [50, 250]);
		timeline.endInteraction();

		// 60 s of extended timeline at 100 px/s
		expect(content.style.width).toBe("6000px");
	});

	it("cancels the browser's own zoom and scroll for two fingers only", async () => {
		const { tracks } = await mountTimeline();
		const one = [touchEvent("touchstart", [100], [tracks]), touchEvent("touchmove", [140], [tracks])];
		one.forEach(event => tracks.dispatchEvent(event));
		expect(one.map(event => event.defaultPrevented)).toEqual([false, false]);

		const two = [touchEvent("touchstart", [100, 200], [tracks]), touchEvent("touchmove", [50, 250], [tracks])];
		two.forEach(event => tracks.dispatchEvent(event));
		expect(two.map(event => event.defaultPrevented)).toEqual([true, true]);

		// The finger left after the pinch is a one-finger touch again
		tracks.dispatchEvent(touchEvent("touchend", [250], [tracks]));
		const left = touchEvent("touchmove", [260], [tracks]);
		tracks.dispatchEvent(left);
		expect(left.defaultPrevented).toBe(false);
	});

	it("counts only fingers on the timeline", async () => {
		const { root, tracks, pps } = await mountTimeline();
		const canvas = document.body.appendChild(document.createElement("div"));

		const start = touchEvent("touchstart", [100, 200], [canvas, tracks]);
		tracks.dispatchEvent(start);
		tracks.dispatchEvent(touchEvent("touchmove", [50, 250], [canvas, tracks]));
		expect(start.defaultPrevented).toBe(false);
		expect(pps()).toBe(50);

		// A real pinch, with a third finger resting outside that lifts last
		tracks.dispatchEvent(touchEvent("touchstart", [100, 200, 300], [tracks, tracks, canvas]));
		tracks.dispatchEvent(touchEvent("touchend", [300], [canvas]));
		expect(gesture(root, "gesturestart")).toBe(false);
	});

	it("cancels Safari's gesture events during a pinch, and leaves a trackpad's alone", async () => {
		const { root, tracks } = await mountTimeline();
		expect(gesture(root, "gesturestart")).toBe(false);

		tracks.dispatchEvent(touchEvent("touchstart", [100, 200], [tracks]));
		expect(gesture(root, "gesturestart")).toBe(true);
		expect(gesture(root, "gesturechange")).toBe(true);
	});

	it("ends the gesture when its last finger lifts", async () => {
		const { root, tracks } = await mountTimeline();
		pinch(tracks, [50, 250]);

		tracks.dispatchEvent(touchEvent("touchend", [250], [tracks]));
		expect(gesture(root, "gesturechange")).toBe(true);

		tracks.dispatchEvent(touchEvent("touchend", [], [tracks]));
		expect(gesture(root, "gesturechange")).toBe(false);
	});

	it("cancels a pending lift when a second finger lands, wherever it lands", async () => {
		const { edit, tracks, ruler } = await mountTimeline();
		jest.useFakeTimers();
		tracks.querySelector(".ss-clip")!.dispatchEvent(pointerEvent("pointerdown", 1));

		ruler.dispatchEvent(touchEvent("touchstart", [100, 200], [ruler]));
		jest.advanceTimersByTime(500);

		expect(edit.selectClip).not.toHaveBeenCalled();
	});

	it("treats no finger of a pinch as a tap", async () => {
		const { edit, tracks } = await mountTimeline();
		const clip = tracks.querySelector<HTMLElement>(".ss-clip")!;
		pinch(tracks, [50, 250]);

		tracks.dispatchEvent(touchEvent("touchend", [250], [tracks]));
		clip.dispatchEvent(pointerEvent("pointerup", 2));
		tracks.dispatchEvent(pointerEvent("pointerup", 1));

		expect(edit.selectClip).not.toHaveBeenCalled();
		expect(edit.clearSelection).not.toHaveBeenCalled();
	});

	it("lets a playhead drag end when a pinch interrupts it", async () => {
		const { edit, timeline, root, ruler } = await mountTimeline();
		const handle = root.querySelector<HTMLElement>(".ss-playhead-handle")!;
		Object.assign(handle, { setPointerCapture: jest.fn(), releasePointerCapture: jest.fn() });

		handle.dispatchEvent(pointerEvent("pointerdown", 1));
		ruler.dispatchEvent(touchEvent("touchstart", [100, 200], [ruler]));
		handle.dispatchEvent(pointerEvent("pointerup", 1));
		ruler.dispatchEvent(touchEvent("touchend", [], [ruler]));

		// A playhead still dragging ignores playback
		edit.playbackTime = sec(3);
		timeline.draw();
		expect(root.querySelector<HTMLElement>(".ss-playhead")!.style.getPropertyValue("--playhead-time")).toBe("3");
	});

	it("keeps the browser from zooming the page over the timeline", () => {
		expect(styles).toMatch(/\.ss-html-timeline \{\s*touch-action: pan-x pan-y;/);
	});

	it("leaves ruler ticks out of hit testing, since a zoom rebuilds them under the finger", () => {
		expect(styles).toMatch(/\.ss-ruler-content \{[^}]*pointer-events: none;/);
	});
});
