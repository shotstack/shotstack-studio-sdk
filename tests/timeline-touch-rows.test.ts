/**
 * @jest-environment jsdom
 */

import { EditorStateStore } from "@core/editor-state";
import { Timeline, type TimelineOptions } from "@timeline/timeline";
import { TOUCH_MIN_TRACK_HEIGHT, TOUCH_TRACK_HEIGHTS, getTrackHeight } from "@timeline/timeline.types";

import { AssetLoadTracker } from "@core/events/asset-load-tracker";
import { EventEmitter } from "@core/events/event-emitter";
import { sec } from "@core/timing/types";
import pluginRegistries from "./helpers/plugin-registries";

jest.mock("@core/clipboard/paste-from-clipboard", () => ({ pasteFromClipboard: jest.fn() }));

type Tier = "compact" | "touch-wide" | "desktop";

const WIDTHS: Record<Tier, number> = { compact: 390, "touch-wide": 1100, desktop: 1280 };

const ASSETS = [
	{ type: "text", text: "Hi" },
	{ type: "audio", src: "https://example.com/a.mp3" },
	{ type: "luma", src: "https://example.com/l.png" }
];

function createEdit() {
	const events = new EventEmitter();
	const config = {
		timeline: { tracks: ASSETS.map((asset, i) => ({ clips: [{ id: `clip-${i}`, asset, start: 0, length: 2 }] })) }
	};
	return {
		events,
		canUndo: false,
		canRedo: false,
		player: {},
		getSelectedClipInfo: () => null,
		assetLoader: { loadTracker: new AssetLoadTracker() },
		editorState: new EditorStateStore(),
		...pluginRegistries(),
		getInternalEvents: () => events,
		getResolvedEdit: () => config,
		getEdit: () => config,
		isClipSelected: () => false,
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

describe("getTrackHeight", () => {
	it.each([
		["text", 52],
		["rich-text", 52],
		["shape", 52],
		["caption", 52],
		["audio", 56],
		["html", 56],
		["html5", 56],
		["empty", 56],
		["video", 72],
		["image", 72],
		["luma", 72],
		["svg", 72]
	])("sizes a %s row at %i in the touch tiers", (type, height) => {
		expect(getTrackHeight(type, true)).toBe(height);
	});

	it("keeps every touch height at or above the touch minimum", () => {
		expect(Math.min(...Object.values(TOUCH_TRACK_HEIGHTS))).toBe(TOUCH_MIN_TRACK_HEIGHT);
	});
});

describe("Timeline touch rows", () => {
	let coarse: boolean;
	let width: number;
	let pointerListeners: Set<() => void>;
	let observers: ResizeObserverCallback[];
	let mounted: { timeline: Timeline; container: HTMLElement }[];

	beforeEach(() => {
		coarse = true;
		width = WIDTHS["touch-wide"];
		pointerListeners = new Set();
		observers = [];
		mounted = [];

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
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 800 });
		// jsdom lacks pointer capture, which the resize handle takes on pointerdown
		Element.prototype.setPointerCapture = jest.fn();
		Element.prototype.releasePointerCapture = jest.fn();
	});

	afterEach(() => {
		mounted.forEach(({ timeline, container }) => {
			if (timeline.element.isConnected) timeline.dispose();
			container.remove();
		});
		jest.restoreAllMocks();
		delete (Element.prototype as Partial<Element>).setPointerCapture;
		delete (Element.prototype as Partial<Element>).releasePointerCapture;
	});

	async function mount(tier: Tier, options?: TimelineOptions) {
		coarse = tier !== "desktop";
		width = WIDTHS[tier];
		const edit = createEdit();
		const container = document.createElement("div");
		container.getBoundingClientRect = () => ({ width, height: 300 }) as DOMRect;
		document.body.append(container);
		const timeline = new Timeline(edit as never, container, options);
		await timeline.load();
		mounted.push({ timeline, container });
		return { edit, timeline };
	}

	const setTier = (tier: Tier) => {
		coarse = tier !== "desktop";
		width = WIDTHS[tier];
		pointerListeners.forEach(listener => listener());
		observers.forEach(callback => callback([], {} as ResizeObserver));
	};

	const rows = (timeline: Timeline) => Array.from(timeline.element.querySelectorAll<HTMLElement>(".ss-track"));
	const heights = (timeline: Timeline) => rows(timeline).map(row => row.style.height);
	const effective = (timeline: Timeline) =>
		(timeline as unknown as { trackList: { getEffectiveHeights(): number[] } }).trackList.getEffectiveHeights();

	/** Drags a row's resize handle by `delta` px; jsdom reports a zero offsetHeight, so the row starts from 0 */
	function dragRow(row: HTMLElement, delta: number) {
		const handle = row.querySelector<HTMLElement>(".ss-track-resize-handle")!;
		const fire = (type: string, clientY: number) => {
			const e = new Event(type, { bubbles: true });
			Object.defineProperties(e, { button: { value: 0 }, clientY: { value: clientY }, pointerId: { value: 1 } });
			handle.dispatchEvent(e);
		};
		fire("pointerdown", 0);
		fire("pointermove", delta);
		fire("pointerup", delta);
	}

	it.each<Tier>(["compact", "touch-wide"])("renders text, audio and video rows at 52, 56 and 72 in a %s mount", async tier => {
		const { timeline } = await mount(tier);

		expect(heights(timeline)).toEqual(["52px", "56px", "72px"]);
		expect(effective(timeline)).toEqual([52, 56, 72]);
	});

	it("follows the tier both ways, and the effective heights match the DOM at every step", async () => {
		const { timeline } = await mount("compact");

		setTier("desktop");
		expect(heights(timeline)).toEqual(["36px", "48px", "72px"]);
		expect(effective(timeline)).toEqual([36, 48, 72]);

		setTier("touch-wide");
		expect(heights(timeline)).toEqual(["52px", "56px", "72px"]);
		expect(effective(timeline)).toEqual([52, 56, 72]);
	});

	it("keeps the selection when a touch taps or drags a row's resize edge", async () => {
		const { edit, timeline } = await mount("touch-wide");
		const [row] = rows(timeline);
		const touch = (target: Element, ...moves: [string, number][]) => {
			moves.forEach(([type, clientY]) => {
				const e = new Event(type, { bubbles: true });
				Object.defineProperties(e, { button: { value: 0 }, clientY: { value: clientY }, pointerId: { value: 1 }, pointerType: { value: "touch" } });
				target.dispatchEvent(e);
			});
			return edit.clearSelection.mock.calls.length;
		};
		const edge = row.querySelector(".ss-track-resize-handle")!;
		const tapped = touch(edge, ["pointerdown", 0], ["pointerup", 0]);
		const dragged = touch(edge, ["pointerdown", 0], ["pointermove", 90], ["pointerup", 90]);

		expect([tapped, dragged, heights(timeline)[0]]).toEqual([0, 0, "90px"]);
		expect(touch(row, ["pointerdown", 0], ["pointerup", 0])).toBe(1);
	});

	it("moves already-rendered rows on a tier change with no edit event, and with the action bar off", async () => {
		const { timeline, edit } = await mount("desktop", { actionBar: "never" });
		const emit = jest.spyOn(edit.events, "emit");

		setTier("compact");

		expect(heights(timeline)).toEqual(["52px", "56px", "72px"]);
		expect(emit).not.toHaveBeenCalled();
	});

	describe("a custom row height", () => {
		it("is floored at 52 in the touch tiers and restored on desktop", async () => {
			const { timeline } = await mount("desktop");
			dragRow(rows(timeline)[0], 30);
			expect(heights(timeline)[0]).toBe("30px");

			setTier("compact");
			expect(heights(timeline)[0]).toBe("52px");
			expect(effective(timeline)[0]).toBe(52);

			setTier("desktop");
			expect(heights(timeline)[0]).toBe("30px");
			expect(effective(timeline)[0]).toBe(30);
		});

		it("stops a row dragged smaller at 52, and lets a taller drag through", async () => {
			const { timeline } = await mount("compact");

			dragRow(rows(timeline)[2], 30);
			expect(heights(timeline)[2]).toBe("52px");
			expect(effective(timeline)[2]).toBe(52);

			dragRow(rows(timeline)[2], 90);
			expect(heights(timeline)[2]).toBe("90px");
			expect(effective(timeline)[2]).toBe(90);
		});

		it("keeps the 52 floor, not the raw drag value, after a touch-tier drag and a switch to desktop", async () => {
			const { timeline } = await mount("compact");

			dragRow(rows(timeline)[2], 22);
			setTier("desktop");

			expect(heights(timeline)[2]).toBe("52px");
			expect(effective(timeline)[2]).toBe(52);
		});
	});
});
