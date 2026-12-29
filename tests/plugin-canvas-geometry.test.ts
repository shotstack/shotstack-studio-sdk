/**
 * @jest-environment jsdom
 */
import { AudioPlayer } from "@canvas/players/audio-player";
import type { Player } from "@canvas/players/player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { ClipFrame, PluginContext } from "@core/plugins";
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

describe("our selection handles", () => {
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
		await mount();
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
		await mount();
		const id = await add({ asset: { type: "text", text: "Hi", alignment: { horizontal: "left" } }, width: 400, height: 100 });
		edit.selectClip(0, 0);
		frames(canvas, 1);
		// From just past the bottom right corner, 60° about the clip's centre at 640, 360
		drag([850, 420], [693.04, 571.87]);
		pointer("pointerup", 693.04, 571.87);

		expect(edit.getClipById(id)?.transform?.rotate?.angle).toBeCloseTo(60, 1);
	});

	it.each(["mouse", "touch"])("select a clip and drag it in one press of a %s", async pointerType => {
		await mount();
		const id = await add();
		drag([660, 370], [820, 470], pointerType);
		pointer("pointerup", 820, 470, pointerType);

		expect([context.unstable_state.get().selection, offset(id)]).toEqual([[id], { x: 0.125, y: expect.closeTo(-100 / 720) }]);
	});

	it("take a press on the part a skew pushes out of the clip's box", async () => {
		await mount();
		const id = await add({ asset: shape(200, 200), transform: { skew: { x: 30 } } });
		edit.selectClip(0, 0);
		frames(canvas, 1);
		// The box ends at 540, and the top left corner lands at 482
		drag([505, 282], [665, 382]);
		pointer("pointerup", 665, 382);

		expect(offset(id)?.x).toBeCloseTo(0.125);
	});

	it("ignore a sound clip as they snap", async () => {
		await mount();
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
		await mount();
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
