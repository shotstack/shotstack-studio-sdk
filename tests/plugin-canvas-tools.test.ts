/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { PluginCanvasTool } from "@core/plugins";
import { SelectionHandles } from "@core/ui/selection-handles";
import type * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

let edit: Edit;
let canvas: Canvas;
let calls: unknown[][];

const round = ({ x, y }: { x: number; y: number }) => ({ x: Math.round(x), y: Math.round(y) });

function recording(id = "pen"): PluginCanvasTool {
	return {
		id,
		down: point => calls.push(["down", round(point)]),
		move: point => calls.push(["move", round(point)]),
		up: point => calls.push(["up", round(point)]),
		cancel: () => calls.push(["cancel"])
	};
}

async function mount(tool: PluginCanvasTool = recording(), also?: (made: Edit) => void): Promise<void> {
	calls = [];
	({ edit, canvas } = await mountStudio(made => {
		made.use({ name: "acme-pen", setup: ({ unstable_registerCanvasTool }) => unstable_registerCanvasTool(tool) });
		also?.(made);
	}));
	// jsdom lays nothing out: the canvas element shows its drawing buffer at one CSS pixel per pixel
	const element = canvas.application.canvas;
	element.getBoundingClientRect = () => ({
		left: 0,
		top: 0,
		x: 0,
		y: 0,
		width: element.width,
		height: element.height,
		right: element.width,
		bottom: element.height,
		toJSON: () => ({})
	});
}

afterEach(() => {
	canvas.dispose();
	edit.dispose();
});

/** A pointer event over a point in the edit's pixels, as the browser sends it to the canvas element */
function pointer(type: string, x: number, y: number, { id = 1, pointerType = "mouse", button = 0 } = {}): void {
	const client = canvas.getViewportContainer().toGlobal({ x, y });
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: client.x, clientY: client.y, button });
	Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: pointerType }, isPrimary: { value: id === 1 } });
	canvas.application.canvas.dispatchEvent(event);
}

const touch = (type: string, x: number, y: number, id = 1) => pointer(type, x, y, { id, pointerType: "touch" });

const use = (id: string | null) => edit.actions.run("canvasTool.use", { id });

describe("canvas tools", () => {
	it("take presses on the canvas while in use, in the edit's pixels", async () => {
		await mount();
		await use("acme-pen:pen");
		pointer("pointerdown", 100, 50);
		pointer("pointermove", 120, 60);
		pointer("pointerup", 130, 70);

		expect(calls).toEqual([
			["down", { x: 100, y: 50 }],
			["move", { x: 120, y: 60 }],
			["up", { x: 130, y: 70 }]
		]);
	});

	it("get only the main button's presses, and only while in use", async () => {
		await mount();
		pointer("pointerdown", 100, 50);
		pointer("pointerup", 100, 50);
		await use("acme-pen:pen");
		[1, 2].forEach(button => {
			pointer("pointerdown", 100, 50, { button });
			pointer("pointerup", 100, 50, { button });
		});

		expect(calls).toEqual([]);
	});

	it("lose the press they had when another tool comes into use", async () => {
		await mount();
		await use("acme-pen:pen");
		pointer("pointerdown", 100, 50);
		await use(null);
		pointer("pointerup", 100, 50);

		expect(calls).toEqual([["down", { x: 100, y: 50 }], ["cancel"]]);
	});

	it("hide the select tool's handles while in use", async () => {
		await mount();
		const handles = new SelectionHandles(edit);
		handles.mount(canvas.overlayContainer, canvas.application);
		edit.selectClip(0, 0);
		const shown = (container: pixi.Container): boolean =>
			container.visible && container.children.some(child => child.visible && (child.children.length === 0 || shown(child as pixi.Container)));
		const drawn = () => {
			handles.update(0, 0);
			handles.draw();
			return shown(canvas.overlayContainer);
		};
		const before = drawn();
		await use("acme-pen:pen");
		const during = drawn();
		await use(null);
		const after = drawn();
		handles.dispose();

		expect([before, during, after]).toEqual([true, false, true]);
	});

	it("leave nothing else on the canvas taking a press, and give the select tool back when their plugin goes", async () => {
		await mount();
		const hit = () => {
			const { rootBoundary } = canvas.application.renderer.events;
			// As pixi does when a press reaches the canvas
			rootBoundary.rootTarget = canvas.application.stage;
			const { x, y } = canvas.getViewportContainer().toGlobal({ x: 640, y: 360 });
			return rootBoundary.hitTest(x, y);
		};
		const selecting = hit() !== null;
		await use("acme-pen:pen");
		const inUse = [edit.editorState.get().canvasTool, hit()];
		edit.removePlugin("acme-pen");

		expect([selecting, inUse, edit.editorState.get().canvasTool, hit() !== null]).toEqual([true, ["acme-pen:pen", null], null, true]);
	});

	it("refuse a tool nobody registered", async () => {
		await mount();

		expect(edit.actions.can("canvasTool.use", { id: "acme-pen:brush" })).toBe('No canvas tool "acme-pen:brush"');
	});

	it("lose a press the browser cancels, and take the next one", async () => {
		await mount();
		await use("acme-pen:pen");
		pointer("pointerdown", 100, 50);
		pointer("pointercancel", 100, 50);
		pointer("pointerdown", 200, 50);

		expect(calls).toEqual([["down", { x: 100, y: 50 }], ["cancel"], ["down", { x: 200, y: 50 }]]);
	});

	it("leave out a palm resting on the screen while a pen draws", async () => {
		await mount();
		await use("acme-pen:pen");
		pointer("pointerdown", 100, 50, { pointerType: "pen" });
		touch("pointerdown", 600, 400, 2);
		touch("pointermove", 620, 420, 2);
		touch("pointerup", 620, 420, 2);
		pointer("pointerup", 110, 50, { pointerType: "pen" });

		expect(calls).toEqual([
			["down", { x: 100, y: 50 }],
			["up", { x: 110, y: 50 }]
		]);
	});

	describe("on a touch screen", () => {
		it("get one finger once it moves past a tap, from where it landed", async () => {
			await mount();
			await use("acme-pen:pen");
			touch("pointerdown", 100, 50);
			touch("pointermove", 102, 51);
			const waiting = [...calls];
			touch("pointermove", 140, 50);
			touch("pointerup", 150, 50);

			expect([waiting, calls]).toEqual([
				[],
				[
					["down", { x: 100, y: 50 }],
					["move", { x: 140, y: 50 }],
					["up", { x: 150, y: 50 }]
				]
			]);
		});

		it("get a tap", async () => {
			await mount();
			await use("acme-pen:pen");
			touch("pointerdown", 100, 50);
			touch("pointerup", 100, 50);

			expect(calls).toEqual([
				["down", { x: 100, y: 50 }],
				["up", { x: 100, y: 50 }]
			]);
		});

		it.each([
			{ name: "leave two fingers to pinch the canvas", before: [] as [number, number][], heard: [] },
			{
				name: "lose a finger they had when a second one pinches",
				before: [[160, 50]] as [number, number][],
				heard: [["down", { x: 100, y: 50 }], ["move", { x: 160, y: 50 }], ["cancel"]]
			}
		])("$name", async ({ before, heard }) => {
			await mount();
			await use("acme-pen:pen");
			const zoom = edit.editorState.get().canvasZoom;
			touch("pointerdown", 100, 50);
			before.forEach(([x, y]) => touch("pointermove", x, y));
			touch("pointerdown", 400, 300, 2);
			touch("pointermove", 500, 400, 2);
			touch("pointerup", 500, 400, 2);
			touch("pointerup", 100, 50);

			expect([calls, edit.editorState.get().canvasZoom > zoom]).toEqual([heard, true]);
		});
	});

	it("keep the canvas going when one throws, naming its plugin", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		await mount({
			id: "pen",
			down: () => {
				throw new Error("broken");
			}
		});
		await use("acme-pen:pen");
		pointer("pointerdown", 100, 50);
		pointer("pointerup", 100, 50);

		expect(error.mock.calls.filter(([label]) => label === "[acme-pen]")).toHaveLength(1);
		error.mockRestore();
	});
});
