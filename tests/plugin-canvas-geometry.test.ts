/**
 * @jest-environment jsdom
 */
import type { Player } from "@canvas/players/player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit, Transaction } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginContext } from "@core/plugins";
import { selectionHandles } from "@core/ui/selection-handles-plugin";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { frames, mountStudio } from "./helpers/studio-canvas";

const settle = (ms = 10) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

// The size each SVG was drawn at
const svgSizes: Array<[number, number]> = [];
const UNDRAWABLE = 3840;
jest.mock("@shotstack/shotstack-canvas", () => ({
	...jest.requireActual("@shotstack/shotstack-canvas"),
	initResvg: async () => {},
	renderSvgAssetToPng: async (_: unknown, { defaultWidth, defaultHeight }: { defaultWidth: number; defaultHeight: number }) => {
		svgSizes.push([defaultWidth, defaultHeight]);
		await settle(1);
		if (defaultWidth === UNDRAWABLE) throw new Error("Too wide to draw");
		return { png: new Uint8Array(), width: defaultWidth, height: defaultHeight };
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
}

/** The id of a clip added on a new top track, once it has loaded and drawn */
async function add(clip: Partial<Clip> = {}): Promise<string> {
	await edit.addTrack(0, { clips: [{ ...SQUARE, ...clip }] });
	await settle();
	frames(canvas, 2);
	return edit.getClipId(0, 0) as string;
}

const player = (clipId: string): Player => edit.getPlayerByClipId(clipId) as Player;

/** A pointer event over a point in the edit's pixels, on what Pixi finds there */
function pointer(type: string, x: number, y: number): void {
	const { rootBoundary } = canvas.application.renderer.events;
	rootBoundary.rootTarget = canvas.application.stage;
	const event = new pixi.FederatedPointerEvent(rootBoundary);
	const nativeEvent = { timeStamp: performance.now(), composedPath: () => [canvas.application.canvas] };
	Object.assign(event, { type, pointerType: "mouse", pointerId: 1, button: 0, buttons: 1, isPrimary: true, isTrusted: true, nativeEvent });
	const at = canvas.getViewportContainer().toGlobal({ x, y });
	event.global.copyFrom(at);
	event.client.copyFrom(at);
	event.screen.copyFrom(at);
	rootBoundary.mapEvent(event);
}

function drag(from: [number, number], to: [number, number]): void {
	pointer("pointerdown", ...from);
	pointer("pointermove", ...to);
}

beforeEach(() => {
	// jsdom has no canvas text and no image loading
	Object.assign(URL, { createObjectURL: () => "blob:image", revokeObjectURL: () => {} });
	jest.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function load(this: HTMLImageElement) {
		queueMicrotask(() => this.onload?.(new Event("load")));
	});
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	svgSizes.length = 0;
});

afterEach(() => {
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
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
