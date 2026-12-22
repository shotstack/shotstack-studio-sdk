/**
 * @jest-environment jsdom
 */
import { AudioPlayer } from "@canvas/players/audio-player";
import type { Player } from "@canvas/players/player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit, Transaction } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { ClipFrame, PluginContext } from "@core/plugins";
import { selectionHandles } from "@core/ui/selection-handles-plugin";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { frames, mountStudio } from "./helpers/studio-canvas";

// Any font loads, with no network
jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockResolvedValue({ family: "Open Sans" }),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: { on: jest.fn(), off: jest.fn() }
	}))
}));

const settle = (ms = 10) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

// The size each SVG was drawn at. One without a size of its own comes out 100 px square.
const svgSizes: Array<[number, number]> = [];
const UNDRAWABLE = 3840;
jest.mock("@shotstack/shotstack-canvas", () => ({
	...jest.requireActual("@shotstack/shotstack-canvas"),
	initResvg: async () => {},
	renderSvgAssetToPng: async (_: unknown, { defaultWidth, defaultHeight }: { defaultWidth: number; defaultHeight: number }) => {
		svgSizes.push([defaultWidth, defaultHeight]);
		await settle(1);
		if (defaultWidth === UNDRAWABLE) throw new Error("Too wide to draw");
		const own = defaultWidth === 1280;
		return { png: new Uint8Array(), width: own ? 100 : defaultWidth, height: own ? 100 : defaultHeight };
	}
}));

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;

const shape = (width: number, height: number): Clip["asset"] => ({ type: "shape", shape: "rectangle", width, height, rectangle: { width, height } });
const SQUARE: Clip = { asset: shape(100, 100), start: 0, length: 2, fit: "none" };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>';

async function mount(...also: Array<(made: Edit) => void>): Promise<void> {
	({ edit, canvas } = await mountStudio(made => {
		context = made.use({ name: "acme-reads", setup: given => given });
		also.forEach(use => use(made));
	}));
	canvas.setZoom(1);
	// The fake context answers for WebGL alone, and text draws on a 2D one
	const getContext = jest.mocked(HTMLCanvasElement.prototype.getContext);
	const webgl = getContext.getMockImplementation();
	const paper = new Proxy({}, { get: () => () => undefined, set: () => true });
	getContext.mockImplementation(function draw(this: HTMLCanvasElement, type: string) {
		return type === "2d" ? paper : webgl?.call(this, type as never);
	} as HTMLCanvasElement["getContext"]);
}

/** The id of a clip added on a new top track, once it has loaded and drawn */
async function add(clip: Partial<Clip> = {}): Promise<string> {
	await edit.addTrack(0, { clips: [{ ...SQUARE, ...clip }] });
	await settle();
	frames(canvas, 2);
	return edit.getClipId(0, 0) as string;
}

const player = (clipId: string): Player => edit.getPlayerByClipId(clipId) as Player;
const round = (value: number): number => Math.round(value * 100) / 100;
const rounded = (frame: ClipFrame | null) =>
	frame && Object.fromEntries(Object.entries(frame).map(([key, value]) => [key, typeof value === "number" ? round(value) : value]));

/** A pointer event over a point in the edit's pixels, on what Pixi finds there */
function pointer(type: string, x: number, y: number, pointerType = "mouse"): void {
	const { rootBoundary } = canvas.application.renderer.events;
	rootBoundary.rootTarget = canvas.application.stage;
	const event = new pixi.FederatedPointerEvent(rootBoundary);
	const nativeEvent = { timeStamp: performance.now(), composedPath: () => [canvas.application.canvas] };
	Object.assign(event, { type, pointerType, pointerId: 1, button: 0, buttons: 1, isPrimary: true, isTrusted: true, nativeEvent });
	const at = canvas.getViewportContainer().toGlobal({ x, y });
	event.global.copyFrom(at);
	event.client.copyFrom(at);
	event.screen.copyFrom(at);
	rootBoundary.mapEvent(event);
}

function drag(from: [number, number], to: [number, number], pointerType?: string): void {
	pointer("pointerdown", ...from, pointerType);
	pointer("pointermove", ...to, pointerType);
}

const GUIDE_COLOUR = 0xff00ff;

type Box = [left: number, top: number, right: number, bottom: number];

/** The box around the guides drawn under `root`, in screen pixels from the frame's top left */
function guides(root: pixi.Container = canvas.application.stage): Box | null {
	const drawn = (node: pixi.Container): pixi.Container[] => {
		const styles = node instanceof pixi.Graphics ? node.context.instructions.map(({ data }) => (data as pixi.FillInstruction["data"]).style) : [];
		return [...(styles.some(style => style?.color === GUIDE_COLOUR) ? [node] : []), ...node.children.flatMap(drawn)];
	};
	const [found] = drawn(root);
	const frame = context.unstable_getFrame()?.frame;
	if (!found || !frame) return null;
	const { left, top, right, bottom } = found.getBounds();
	return [left - frame.left, top - frame.top, right - frame.left, bottom - frame.top].map(round) as Box;
}

/** Where each dash of the guides over the frame starts and ends, down the frame */
function dashes(): Array<[number, number]> {
	const drawn = canvas.overlayContainer.children.flatMap(node => (node instanceof pixi.Graphics ? node.context.instructions : []));
	const rects = drawn.flatMap(({ data }) => (data as pixi.FillInstruction["data"]).path.instructions.filter(({ action }) => action === "rect"));
	return rects.map(({ data: [, top, , height] }) => [top, top + height]);
}

beforeEach(() => {
	// jsdom has no fonts, no canvas text and no image loading
	Object.assign(globalThis, {
		CanvasRenderingContext2D: jest.fn(),
		FontFace: jest.fn(() => ({ load: async () => ({}) }))
	});
	Object.defineProperty(document, "fonts", { value: { add: () => {}, load: async () => [] }, configurable: true });
	Object.assign(URL, { createObjectURL: () => "blob:image", revokeObjectURL: () => {} });
	jest.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function load(this: HTMLImageElement) {
		queueMicrotask(() => this.onload?.(new Event("load")));
	});
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({
		width: 60,
		height: 14,
		lines: ["Hi"],
		lineWidths: [60],
		lineHeight: 14,
		maxLineWidth: 60,
		fontProperties: {}
	} as unknown as pixi.CanvasTextMetrics);
	jest.spyOn(AudioPlayer.prototype, "load").mockResolvedValue(undefined);
	svgSizes.length = 0;
});

afterEach(() => {
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
});

describe("clip frames", () => {
	it("the frame of a scaled, rotated clip", async () => {
		await mount();
		const id = await add({ asset: shape(200, 100), offset: { x: 0.2, y: 0 }, scale: 1.5, transform: { rotate: { angle: 30 } } });

		expect(rounded(context.unstable_getClipFrame(id))).toEqual({
			x: 896,
			y: 360,
			width: 200,
			height: 100,
			rotation: 30,
			skewX: 0,
			skewY: 0,
			scaleX: 1.5,
			scaleY: 1.5,
			pivotX: 100,
			pivotY: 50,
			resizable: false,
			visible: true
		});
	});

	it.each([1, 2])("place a container on a skewed, stretched clip at any zoom, on a screen with %d device pixel(s) to each of its own", async dpr => {
		const before = window.devicePixelRatio;
		Object.defineProperty(window, "devicePixelRatio", { value: dpr, configurable: true });
		await mount();
		const id = await add({ asset: shape(200, 100), fit: "cover", scale: 0.5, transform: { rotate: { angle: 30 }, skew: { x: 20, y: 10 } } });
		const seen = [0.5, 2].map(zoom => {
			canvas.setZoom(zoom);
			frames(canvas, 1);
			const frame = context.unstable_getClipFrame(id);
			const placed = canvas.overlayContainer.addChild(new pixi.Container());
			if (frame) {
				placed.position.set(frame.x, frame.y);
				placed.pivot.set(frame.pivotX, frame.pivotY);
				placed.scale.set(frame.scaleX, frame.scaleY);
				placed.angle = frame.rotation;
				placed.skew.set((frame.skewX * Math.PI) / 180, (frame.skewY * Math.PI) / 180);
			}
			const corner = { x: 200, y: 100 };
			const [ours, theirs] = [placed.toGlobal(corner), player(id).getContainer().toGlobal(corner)];
			return { frame, off: round(Math.hypot(ours.x - theirs.x, ours.y - theirs.y)) };
		});
		Object.defineProperty(window, "devicePixelRatio", { value: before, configurable: true });

		expect(seen.map(({ off }) => off)).toEqual([0, 0]);
		expect(seen[0].frame).toEqual(seen[1].frame);
		expect(seen[0].frame).toMatchObject({ skewX: 20, skewY: 10, scaleX: 3.2, scaleY: 3.6 });
	});

	it("take in a change before the canvas draws it", async () => {
		await mount();
		const id = await add();
		context.unstable_beginTransaction().update(id, { offset: { x: 0.25, y: 0 } });

		expect(context.unstable_getClipFrame(id)?.x).toBe(960);
	});

	it("say where a clip away from the playhead will sit, and that it doesn't show", async () => {
		await mount();
		const id = await add({ start: 1, length: 1, offset: { x: 0.25, y: 0 } });

		expect(context.unstable_getClipFrame(id)).toMatchObject({ x: 960, y: 360, visible: false });
	});

	it("frames skip a clip away from the playhead", async () => {
		await mount();
		const [later, now] = [await add({ start: 1, length: 1 }), await add()];
		const showing = () => context.unstable_getClipFrames().map(({ clipId }) => clipId);
		const first = showing();
		edit.seek(1.5);

		const whole = edit.getClipId(2, 0);
		expect([first, showing()]).toEqual([
			[now, whole],
			[now, later, whole]
		]);
		expect(context.unstable_getClipFrames()[0]).toEqual({ ...context.unstable_getClipFrame(now), clipId: now });
	});

	it("leave out clips that only make sound", async () => {
		await mount();
		const sound = await add({ asset: { type: "audio", src: "https://example.com/a.mp3" } });
		const shown = edit.getClipId(1, 0) as string;

		expect([sound, "nowhere", shown].map(id => context.unstable_getClipFrame(id)?.visible)).toEqual([undefined, undefined, true]);
		expect([sound, shown].map(id => context.unstable_getClipRect(id) !== null)).toEqual([false, true]);
		expect(context.unstable_getClipFrames().map(({ clipId }) => clipId)).toEqual([shown]);
	});

	it("keep to the playhead while a thumbnail draws another time", async () => {
		await mount();
		const id = await add({ length: 1 });
		const during: Array<[boolean, boolean | undefined]> = [];
		jest.spyOn(canvas.application.renderer.extract, "base64").mockImplementation(async () => {
			during.push([player(id).isActive(), context.unstable_getClipFrame(id)?.visible]);
			return "data:,";
		});
		await context.unstable_thumbnail(1.5);

		expect(during).toEqual([[false, true]]);
	});
});

describe("alignment guides", () => {
	it("guides show and clear", async () => {
		await mount();
		const seen = [guides()];
		const { show, clear } = context.unstable_guides;
		show("canvas", "x", 640);
		seen.push(guides());
		clear();
		seen.push(guides());
		show("clip", "y", 100, { start: 50, end: 250 });
		seen.push(guides());

		// The last dash ends 4 px short, where its gap starts
		expect(seen).toEqual([null, [639, 0, 641, 720], null, [50, 99, 246, 101]]);
	});

	it("go with a plugin that left them showing, which can draw no more", async () => {
		await mount();
		context.unstable_guides.show("canvas", "y", 360);
		const before = guides();
		edit.removePlugin("acme-reads");
		const after = guides();
		context.unstable_guides.show("canvas", "y", 360);

		expect([before, after, guides()]).toEqual([[0, 359, 1280, 361], null, null]);
	});

	it("wait on their plugin once, however many it shows", async () => {
		await mount();
		const added = jest.spyOn(context.signal, "addEventListener");
		[100, 200, 300].forEach(position => context.unstable_guides.show("canvas", "x", position));

		expect(added).toHaveBeenCalledTimes(1);
	});

	it("stay out of a capture taken while they show", async () => {
		await mount();
		context.unstable_guides.show("canvas", "x", 640);
		const captured: Array<number[] | null> = [];
		jest.spyOn(canvas.application.renderer.extract, "base64").mockImplementation(async options => {
			captured.push(guides((options as { target: pixi.Container }).target));
			return "data:,";
		});
		await edit.captureFrame();

		expect([captured, guides()]).toEqual([[null], [639, 0, 641, 720]]);
	});

	it.each<[string, Parameters<PluginContext["unstable_guides"]["show"]>, Box]>([
		["at the frame's edge", ["canvas", "x", 1280], [1279, 0, 1280, 720]],
		["to a clip hanging off it", ["clip", "x", 100, { start: -25, end: 745 }], [99, 0, 101, 720]]
	])("draw nothing past the frame %s", async (_, guide, box) => {
		await mount();
		context.unstable_guides.show(...guide);

		expect(guides()).toEqual(box);
	});

	it("draw nothing for a place that isn't a number of pixels", async () => {
		await mount();
		context.unstable_guides.show("canvas", "x", NaN);

		expect(guides()).toBeNull();
	});

	it.each<[string, { start: number; end: number }, Array<[number, number]>]>([
		[
			"down",
			{ start: -25, end: 55 },
			[
				[0, 1],
				[5, 11],
				[15, 21],
				[25, 31],
				[35, 41],
				[45, 51]
			]
		],
		[
			"up",
			{ start: 55, end: -25 },
			[
				[49, 55],
				[39, 45],
				[29, 35],
				[19, 25],
				[9, 15],
				[0, 5]
			]
		]
	])("dash from where their bounds start, %s the frame", async (_, bounds, expected) => {
		await mount();
		context.unstable_guides.show("clip", "x", 100, bounds);

		expect(dashes()).toEqual(expected);
	});

	it.each([
		["far off both sides", { start: -1e7, end: 1e7 }],
		["on for ever", { start: 0, end: Infinity }]
	])("draw only the dashes in the frame for bounds that run %s", async (_, bounds) => {
		await mount();
		const began = performance.now();
		context.unstable_guides.show("clip", "x", 100, bounds);
		const quick = performance.now() - began < 500;

		expect([quick, dashes().length]).toEqual([true, 72]);
	});
});

describe("our selection handles", () => {
	const mountHandles = () => mount(made => made.use(selectionHandles(made)));
	const history = (): number => (edit as unknown as { commandHistory: unknown[] }).commandHistory.length;
	const offset = (id: string) => edit.getClipById(id)?.offset;

	/** The width on screen of the corner handle on the selected clip, drawn at `x, y` in its own pixels */
	function handleWidth(id: string): number {
		const corner = player(id).getContainer().toGlobal({ x: 0, y: 0 });
		const under = (node: pixi.Container): pixi.Container[] => (node.children.length ? node.children.flatMap(under) : [node]);
		const boxes = under(canvas.overlayContainer)
			.filter(node => node instanceof pixi.Graphics && node.cursor?.includes("resize") === false && node.eventMode === "static")
			.map(node => node.getBounds());
		const handle = boxes.find(box => Math.hypot(box.x + box.width / 2 - corner.x, box.y + box.height / 2 - corner.y) < 0.5);
		return handle ? round(handle.width) : NaN;
	}

	it.each([
		["a shape without a size", { asset: shape(100, 100), fit: undefined }],
		["html without a size", { asset: { type: "html", html: '<p data-html-type="text">Hi</p>', width: 400, height: 100 }, fit: undefined }],
		["an svg without a size", { asset: { type: "svg", src: SVG }, fit: undefined }],
		["an svg with one", { asset: { type: "svg", src: SVG }, width: 300, height: 200 }],
		["text", { asset: { type: "text", text: "Hi" }, width: 400, height: 100, scale: 1.5 }],
		["a scaled shape", { scale: 2 }]
	] as Array<[string, Partial<Clip>]>)("are 8 px on %s at any zoom", async (_, clip) => {
		await mountHandles();
		const id = await add(clip);
		edit.selectClip(0, 0);
		const widths = [0.5, 2].map(zoom => {
			canvas.setZoom(zoom);
			frames(canvas, 1);
			return handleWidth(id);
		});

		expect(widths).toEqual([8, 8]);
	});

	it("turn a clip about its own centre, wherever its text sits in it", async () => {
		await mountHandles();
		const id = await add({ asset: { type: "text", text: "Hi", alignment: { horizontal: "left" } }, width: 400, height: 100 });
		edit.selectClip(0, 0);
		frames(canvas, 1);
		// From just past the bottom right corner, 60° about the clip's centre at 640, 360
		drag([850, 420], [693.04, 571.87]);
		pointer("pointerup", 693.04, 571.87);

		expect(edit.getClipById(id)?.transform?.rotate?.angle).toBeCloseTo(60, 1);
	});

	it.each(["mouse", "touch"])("select a clip and drag it in one press of a %s", async pointerType => {
		await mountHandles();
		const id = await add();
		drag([660, 370], [820, 470], pointerType);
		pointer("pointerup", 820, 470, pointerType);

		expect([context.unstable_state.get().selection, offset(id)]).toEqual([[id], { x: 0.125, y: expect.closeTo(-100 / 720) }]);
	});

	it("take a press on the part a skew pushes out of the clip's box", async () => {
		await mountHandles();
		const id = await add({ asset: shape(200, 200), transform: { skew: { x: 30 } } });
		edit.selectClip(0, 0);
		frames(canvas, 1);
		// The box ends at 540, and the top left corner lands at 482
		drag([505, 282], [665, 382]);
		pointer("pointerup", 665, 382);

		expect(offset(id)?.x).toBeCloseTo(0.125);
	});

	it("keep a drag under way when their plugin goes, as one undo step", async () => {
		await mountHandles();
		const id = await add();
		const steps = history();
		drag([660, 370], [820, 470]);
		edit.removePlugin("selection-handles");
		await settle();
		const kept = [offset(id)?.x, history() - steps];
		await edit.undo();

		expect([kept, offset(id)]).toEqual([[0.125, 1], undefined]);
	});

	it("ignore a sound clip as they snap", async () => {
		await mountHandles();
		await add({ asset: { type: "audio", src: "https://example.com/a.mp3" } });
		await edit.updateClip(0, 0, { offset: { x: 0.1, y: 0 } });
		const id = await add();
		// Centres the clip 3 px past where the sound clip would sit
		drag([640, 360], [771, 460]);
		pointer("pointerup", 771, 460);

		expect(offset(id)?.x).toBeCloseTo(131 / 1280, 4);
	});

	it.each([
		[0.5, [319.5, 0, 320.5, 360]],
		[2, [1278, 0, 1282, 1440]]
	])("show a guide that grows with the frame, at a zoom of %d", async (zoom, box) => {
		await mountHandles();
		// Where the page still shows it at a zoom of 2
		await add({ offset: { x: -0.3, y: 0.3 } });
		canvas.setZoom(zoom);
		frames(canvas, 1);
		// The clip's centre comes within 3 px of the frame's
		drag([256, 144], [643, 144]);
		const drawn = guides() ?? [];
		const size = [1280, 720, 1280, 720].map(px => px * zoom);

		// The page shows none of a guide past the frame
		expect(drawn.map((edge, i) => Math.min(Math.max(edge, 0), size[i]))).toEqual(box);
	});
});

describe("a clip drawn at its own size", () => {
	const svg = { asset: { type: "svg", src: SVG }, width: 300, height: 200 } as Partial<Clip>;
	const sprites = (id: string) =>
		player(id)
			.getContentContainer()
			.children.filter(child => child instanceof pixi.Sprite);
	const drawings = (id: string): number => sprites(id).length;
	/** What the clip shows: its drawing, or the placeholder for one that failed */
	const shows = (id: string): string[] => {
		const { children, mask } = player(id).getContentContainer();
		return children.filter(child => child !== mask).map(child => (child instanceof pixi.Sprite ? "drawing" : "placeholder"));
	};

	it("draws again once each change to its size settles, undo and redo included", async () => {
		await mount();
		const id = await add(svg);
		const resize = context.unstable_beginTransaction();
		resize.update(id, { width: 400 });
		resize.update(id, { width: 500 });
		await settle();
		const live = [...svgSizes];
		await resize.commit();
		await settle();
		await edit.undo();
		await settle();
		await edit.redo();
		await settle();
		await edit.updateClip(0, 0, { height: 400 });
		await settle();
		await edit.updateClip(0, 0, { opacity: 0.5 });
		await settle();

		expect(live).toEqual([[300, 200]]);
		expect(svgSizes.slice(1)).toEqual([
			[500, 200],
			[300, 200],
			[500, 200],
			[500, 400]
		]);
	});

	it("ends on its last size, drawn once, when the changes come faster than it draws", async () => {
		await mount();
		await edit.addTrack(0, { clips: [{ ...SQUARE, ...svg }] });
		const seen = async () => {
			await settle(30);
			return [svgSizes.at(-1), drawings(edit.getClipId(0, 0) as string)];
		};
		// The first size is still drawing
		await Promise.all([400, 500, 600].map(width => edit.updateClip(0, 0, { width })));
		const grown = await seen();
		await Promise.all([edit.undo(), edit.undo(), edit.undo()]);

		expect([grown, await seen()]).toEqual([
			[[600, 200], 1],
			[[300, 200], 1]
		]);
	});

	it.each<[string, Partial<Clip>, [number, number]]>([
		["a width and a height", svg, [500, 500]],
		["a width alone", { asset: svg.asset, width: 300 }, [300, 500]]
	])("shows its old drawing until the new one is ready, with %s", async (_, clip, widths) => {
		await mount();
		const id = await add(clip);
		const [old] = sprites(id);
		const { texture } = old;
		let finish = (): void => {};
		jest.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementationOnce(function hold(this: HTMLImageElement) {
			finish = () => this.onload?.(new Event("load"));
		});
		const seen = () => {
			frames(canvas, 1);
			return [sprites(id).map(sprite => sprite === old), texture.destroyed, player(id).getSize().width];
		};
		await edit.updateClip(0, 0, { width: 500 });
		await settle();
		const during = seen();
		finish();
		await settle();

		expect([during, seen()]).toEqual([
			[[true], false, widths[0]],
			[[false], true, widths[1]]
		]);
	});

	it.each<[string, number[], string[], string | null, number]>([
		["the last can", [UNDRAWABLE, 400], ["drawing"], null, 0],
		["the last can't", [400, UNDRAWABLE], ["placeholder"], "Too wide to draw", 1],
		["the last can't again", [UNDRAWABLE, 400, UNDRAWABLE], ["placeholder"], "Too wide to draw", 1]
	])("tells of the last size alone when the changes come faster than it draws and %s be drawn", async (_, widths, shown, error, times) => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		await mount();
		const id = await add(svg);
		const failed = jest.fn();
		edit.events.on(EditEvent.ClipLoadFailed, failed);
		await Promise.all(widths.map(width => edit.updateClip(0, 0, { width })));
		await settle(30);
		const ended = [shows(id), player(id).loadError, failed.mock.calls.length, logged.mock.calls.length];
		const drawn = svgSizes.map(([width]) => width);
		await edit.updateClip(0, 0, { width: 500 });
		await settle();

		expect(ended).toEqual([shown, error, times, times]);
		// One at a time, less any replaced while it waited
		expect(drawn).toEqual([300, widths[0], widths.at(-1)]);
		expect([shows(id), player(id).loadError]).toEqual([["drawing"], null]);
	});

	it("is in a capture taken straight after its size changes", async () => {
		await mount();
		const id = await add(svg);
		const [old] = sprites(id);
		const captured: boolean[][] = [];
		jest.spyOn(canvas.application.renderer.extract, "base64").mockImplementation(async () => {
			captured.push(sprites(id).map(sprite => sprite === old));
			return "data:,";
		});
		await edit.updateClip(0, 0, { width: 400 });
		await edit.captureFrame();

		expect(captured).toEqual([[false]]);
	});

	it("keeps a change it can't be drawn at, showing the clip failed", async () => {
		jest.spyOn(console, "error").mockImplementation(() => {});
		await mount();
		const id = await add(svg);
		await edit.updateClip(0, 0, { width: UNDRAWABLE });
		await settle();
		const failed = [edit.getClipById(id)?.width, player(id).loadError];
		// Rich text checks the new size before it draws
		jest.spyOn(player(id), "notifyDimensionsChanged").mockImplementation(() => {
			throw new Error("Too wide to check");
		});
		const changed = await edit.updateClip(0, 0, { width: 400 }).then(({ status }) => status, String);

		expect([failed, changed]).toEqual([[UNDRAWABLE, "Too wide to draw"], "success"]);
	});

	it.each<[string, (held: Transaction, id: string) => unknown]>([
		["is cancelled", held => held.cancel()],
		["ends where it began", (held, id) => held.update(id, { width: 300 }) && held.commit()]
	])("goes back to its size when a resize that another change drew %s", async (_, end) => {
		await mount();
		const id = await add(svg);
		const held = context.unstable_beginTransaction();
		held.update(id, { width: 600 });
		await edit.addTrack(0, { clips: [SQUARE] });
		await settle(30);
		const during = svgSizes.at(-1);
		await end(held, id);
		await settle(30);

		expect([during, svgSizes.at(-1), drawings(id)]).toEqual([[600, 200], [300, 200], 1]);
	});

	it("goes back to its size when a plugin refuses a new one that a load drew", async () => {
		await mount();
		const id = await add(svg);
		let finishLoad = (): void => {};
		jest.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementationOnce(function hold(this: HTMLImageElement) {
			finishLoad = () => this.onload?.(new Event("load"));
		});
		await edit.addTrack(0, { clips: [{ ...SQUARE, asset: { type: "svg", src: SVG }, width: 50, height: 50 }] });
		await settle();
		let rounds = 0;
		context.unstable_onTransaction({
			// Each append gives the load time to finish before the refusal
			append: () => {
				finishLoad();
				rounds += 1;
				return [{ id, updates: { opacity: rounds / 10 } }];
			},
			veto: () => (rounds === 8 ? "Too wide" : undefined)
		});
		const { status } = await edit.updateClip(1, 0, { width: 600 });
		await settle(30);

		expect([status, svgSizes, drawings(id)]).toEqual([
			"noop",
			[
				[300, 200],
				[50, 50],
				[600, 200],
				[300, 200]
			],
			1
		]);
	});

	it("says once that it can't be drawn at its new size", async () => {
		jest.spyOn(console, "error").mockImplementation(() => {});
		await mount();
		await add(svg);
		const [failed, status] = [jest.fn(), jest.fn()];
		edit.events.on(EditEvent.ClipLoadFailed, failed);
		context.unstable_onClipStatus(status);
		await edit.updateClip(0, 0, { width: UNDRAWABLE });
		await settle();
		await edit.updateClip(0, 0, { opacity: 0.5 });
		await settle();

		expect(failed.mock.calls).toEqual([[{ trackIndex: 0, clipIndex: 0, error: "Too wide to draw", assetType: "svg" }]]);
		expect(status).toHaveBeenCalledTimes(1);
	});

	it("doesn't say again that a clip failed to load as its size changes", async () => {
		await mount();
		player(await add()).loadError = "Not found";
		const failed = jest.fn();
		edit.events.on(EditEvent.ClipLoadFailed, failed);
		await edit.updateClip(0, 0, { width: 400 });
		await settle();

		expect(failed).not.toHaveBeenCalled();
	});

	it.each([
		["draws", [400]],
		["waits to draw", [400, 500]],
		["fails to draw", [UNDRAWABLE]]
	])("logs nothing and makes nothing more when it's deleted while it %s", async (_, widths) => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		await mount();
		const [{ texture }] = sprites(await add(svg));
		const textures = jest.spyOn(pixi.Texture, "from");
		await Promise.all(widths.map(width => edit.updateClip(0, 0, { width })));
		await edit.deleteClip(0, 0);
		await settle(30);

		expect(logged.mock.calls).toEqual([]);
		// The drawing under way as it's deleted is the last, and goes unused
		expect([svgSizes.length, textures.mock.calls.length, texture.destroyed]).toEqual([2, 0, true]);
	});

	it("draws again once when the handles let go of it", async () => {
		await mount(made => made.use(selectionHandles(made)));
		await add(svg);
		edit.selectClip(0, 0);
		frames(canvas, 1);
		drag([790, 460], [840, 460]);
		pointer("pointermove", 890, 460);
		await settle();
		const live = [...svgSizes];
		pointer("pointerup", 890, 460);
		await settle();

		expect([live, svgSizes.slice(1)]).toEqual([[[300, 200]], [[400, 200]]]);
	});
});
