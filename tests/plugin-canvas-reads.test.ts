/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Player } from "@canvas/players/player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { frames, mountStudio } from "./helpers/studio-canvas";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;

const SQUARE: Clip = {
	asset: { type: "shape", shape: "rectangle", width: 100, height: 100, rectangle: { width: 100, height: 100 } },
	start: 0,
	length: 2,
	fit: "none"
};

/** The studio's clip, which a shape without a size of its own spreads over the whole frame, under a 100 px square in the middle */
async function mount(): Promise<void> {
	({ edit, canvas } = await mountStudio(made =>
		made.use({
			name: "acme-reads",
			setup: given => {
				context = given;
			}
		})
	));
	await edit.addTrack(0, { clips: [SQUARE] });
	frames(canvas, 1);
	// Laid out 100 px in and 50 px down, at one CSS pixel per pixel of its drawing buffer
	const element = canvas.application.canvas;
	element.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 50, width: element.width, height: element.height });
}

afterEach(() => {
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
});

const tick = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

function pending(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>(done => {
		resolve = done;
	});
	return { promise, resolve };
}

/** Where a point in the edit's pixels shows on screen */
function client(x: number, y: number): [number, number] {
	const shown = canvas.getViewportContainer().toGlobal({ x, y });
	return [shown.x + 100, shown.y + 50];
}

describe("canvas reads", () => {
	it("find the clip on top at a point on screen, or none outside the frame or once the clips end", async () => {
		await mount();
		const found = [client(640, 360), client(480, 300), client(-40, -40)].map(([x, y]) => context.unstable_clipAt(x, y));
		edit.seek(2);

		expect([found, context.unstable_clipAt(...client(640, 360))]).toEqual([[edit.getClipId(0, 0), edit.getClipId(1, 0), null], null]);
	});

	it("find the clip under a part of it that takes presses of its own, as text being edited does", async () => {
		await mount();
		const part = new pixi.Container({ eventMode: "static", hitArea: new pixi.Rectangle(0, 0, 100, 100) });
		edit.getPlayerByClipId(edit.getClipId(0, 0)!)!.getContainer().addChild(part);
		frames(canvas, 1);

		expect(context.unstable_clipAt(...client(640, 360))).toBe(edit.getClipId(0, 0));
	});

	it("find no clip off the canvas, where a zoomed-in frame runs on out of sight", async () => {
		await mount();
		canvas.setZoom(4);
		const { width, height } = canvas.application.canvas;
		// The frame's middle at the canvas's, so the frame runs past every edge
		canvas.getViewportContainer().position.set(width / 2 - 640 * 4, height / 2 - 360 * 4);
		frames(canvas, 1);
		const [x, y] = [100 + width / 2, 50 + height / 2];
		const edges = [
			[100, y],
			[99 + width, y],
			[x, 50],
			[x, 49 + height]
		];
		const beyond = [
			[99, y],
			[100 + width, y],
			[x, 49],
			[x, 50 + height]
		];

		expect([edges, beyond].map(points => points.map(([px, py]) => context.unstable_clipAt(px, py)))).toEqual([
			Array(4).fill(edit.getClipId(1, 0)),
			Array(4).fill(null)
		]);
	});

	it("give a clip's box on screen, or null while it doesn't show", async () => {
		await mount();
		const clipId = edit.getClipId(0, 0)!;
		const box = (from: [number, number], to: [number, number]) => [...from, to[0] - from[0], to[1] - from[1]].map(Math.round);
		const shown = [clipId, edit.getClipId(1, 0)!].map(id => {
			const rect = context.unstable_getClipRect(id);
			return rect && [rect.x, rect.y, rect.width, rect.height].map(Math.round);
		});
		edit.seek(2);

		expect([shown, context.unstable_getClipRect(clipId), context.unstable_getClipRect("gone")]).toEqual([
			[box(client(590, 310), client(690, 410)), box(client(0, 0), client(1280, 720))],
			null,
			null
		]);
	});

	it("hand over the canvas element, and settle once the assets have loaded", async () => {
		await mount();
		const loading = pending();
		jest.spyOn(edit, "whenSettled").mockReturnValueOnce(loading.promise);
		const settled = jest.fn();
		context.unstable_whenSettled().then(settled);
		await tick();
		const waited = settled.mock.calls.length;
		loading.resolve();
		await tick();

		expect([waited, settled.mock.calls.length, context.unstable_getCanvasElement()]).toEqual([0, 1, canvas.application.canvas]);
	});
});

describe("thumbnails", () => {
	let clipIds: { first: string; later: string; under: string };
	let drawn: { shown: string[]; resolution?: number }[];

	const shown = () => [clipIds.first, clipIds.later, clipIds.under].filter(id => edit.getPlayerByClipId(id)!.getContainer().visible);

	/** The square again from 2 s, with the playhead at 2.5 s, where only it shows */
	async function mountLater(): Promise<void> {
		await mount();
		await edit.addClip(0, { ...SQUARE, start: 2 });
		clipIds = { first: edit.getClipId(0, 0)!, later: edit.getClipId(0, 1)!, under: edit.getClipId(1, 0)! };
		edit.seek(2.5);
		drawn = [];
		jest.spyOn(canvas.application.renderer.extract, "base64").mockImplementation(async options => {
			drawn.push({ shown: shown(), resolution: (options as { resolution?: number }).resolution });
			return "data:image/png;base64,AAAA";
		});
	}

	it("draw the edit at a time, with the playhead and the canvas left where they are", async () => {
		await mountLater();
		const heard: unknown[] = [];
		context.unstable_state.on(state => heard.push(state.playhead));
		context.on("playback:pause", () => heard.push("pause"));

		await expect(context.unstable_thumbnail(0)).resolves.toBe("data:image/png;base64,AAAA");

		expect([drawn.map(draw => draw.shown), edit.playbackTime, heard, shown(), canvas.application.ticker.started]).toEqual([
			[[clipIds.first, clipIds.under]],
			2.5,
			[],
			[clipIds.later],
			false
		]);
	});

	it("hold the canvas still while drawing, and draw the playhead's frame again before it moves", async () => {
		await mountLater();
		canvas.application.ticker.start();
		const steps: unknown[][] = [];
		jest.spyOn(Player.prototype, "prepareStaticRender").mockImplementation(async function prepare(this: Player) {
			steps.push(["prepare", this.clipId, this.getStart() + this.getPlaybackTime(), canvas.application.ticker.started]);
		});
		jest.spyOn(Player.prototype, "endStaticRender").mockImplementation(function end(this: Player) {
			steps.push(["end", this.clipId]);
		});

		await context.unstable_thumbnail(0.5);

		expect([steps, canvas.application.ticker.started]).toEqual([
			[
				["prepare", clipIds.first, 0.5, false],
				["prepare", clipIds.under, 0.5, false],
				["end", clipIds.first],
				["end", clipIds.under],
				["prepare", clipIds.later, 2.5, false],
				["end", clipIds.later]
			],
			true
		]);
	});

	it("wait for assets to load with the canvas still drawing, as captures wait for them", async () => {
		await mountLater();
		canvas.application.ticker.start();
		const loads = [pending(), pending()];
		jest
			.spyOn(edit, "whenSettled")
			.mockReturnValueOnce(loads[0].promise)
			.mockReturnValueOnce(Promise.resolve())
			.mockReturnValueOnce(Promise.resolve())
			.mockReturnValueOnce(loads[1].promise);
		const thumbnail = context.unstable_thumbnail(0.5);
		await tick();
		const whileLoading = [canvas.application.ticker.started, drawn.length];
		loads[0].resolve();
		await thumbnail;
		const capture = edit.captureFrame();
		await tick();
		whileLoading.push(drawn.length);
		loads[1].resolve();
		await capture;

		expect([whileLoading, drawn.map(draw => draw.shown)]).toEqual([
			[true, 0, 1],
			[[clipIds.first, clipIds.under], [clipIds.later]]
		]);
	});

	it("take turns with each other and with captures, so each draws its own time", async () => {
		await mountLater();

		await Promise.all([context.unstable_thumbnail(0.5), context.unstable_thumbnail(3), edit.captureFrame(), edit.captureViewport()]);

		expect(drawn.map(draw => draw.shown)).toEqual([[clipIds.first, clipIds.under], [clipIds.later], [clipIds.later], [clipIds.later]]);
	});

	it("draw at the width asked for, or the edit's own", async () => {
		await mountLater();

		await context.unstable_thumbnail(0, { width: 320 });
		await context.unstable_thumbnail(0);

		expect(drawn.map(draw => draw.resolution)).toEqual([0.25, 1]);
	});

	it("put the canvas back when a draw fails, and let the next one draw", async () => {
		await mountLater();
		canvas.application.ticker.start();
		jest.spyOn(canvas.application.renderer.extract, "base64").mockRejectedValueOnce(new Error("No frame"));

		await expect(context.unstable_thumbnail(0)).rejects.toThrow("No frame");
		const after = [shown(), canvas.application.ticker.started];

		await expect(context.unstable_thumbnail(0)).resolves.toBe("data:image/png;base64,AAAA");
		expect(after).toEqual([[clipIds.later], true]);
	});
});
