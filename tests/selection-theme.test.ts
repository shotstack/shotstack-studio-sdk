/**
 * @jest-environment jsdom
 */

import "./helpers/text-encoding";
import { SelectionHandles } from "@core/ui/selection-handles";
import * as pixi from "pixi.js";

import selectOnEdit from "./helpers/selection-handles-edit";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

type Drawn = {
	outline: pixi.Graphics;
	handles: Map<string, pixi.Graphics>;
	edgeHandles: Map<string, pixi.Graphics>;
	isRotating: boolean;
	scaleDirection: string | null;
	edgeDragDirection: string | null;
};

const mouse = { pointerType: "mouse" };
const disposals: (() => void)[] = [];

afterEach(() => disposals.splice(0).forEach(dispose => dispose()));

/** Selection handles on a canvas element carrying the theme, as a page's stylesheet would give it */
async function themed(theme: Record<string, string> = {}, clip: Record<string, unknown> = {}) {
	const rig = await selectOnEdit(clip);
	rig.handles.dispose();
	const canvas = document.body.appendChild(document.createElement("canvas"));
	Object.entries(theme).forEach(([name, value]) => canvas.style.setProperty(name, value));
	const handles = new SelectionHandles(rig.edit);
	handles.mount(new pixi.Container(), { stage: rig.stage, canvas } as unknown as pixi.Application);
	disposals.push(() => {
		handles.dispose();
		rig.edit.dispose();
		canvas.remove();
	});
	const drawn = handles as unknown as Drawn;
	return {
		...rig,
		drawn,
		draw: (): Drawn => {
			handles.update(0, 0);
			handles.draw();
			return drawn;
		}
	};
}

/** Each fill and stroke on a graphic, with the shape it was drawn on */
const marks = (graphic: pixi.Graphics | undefined) =>
	(graphic?.context.instructions ?? []).map(instruction => {
		const { action, data } = instruction as pixi.StrokeInstruction;
		return { action, color: data.style.color, alpha: data.style.alpha, width: data.style.width, shape: data.path.instructions[0]?.data.slice(0, 5) };
	});

describe("the selection on the canvas", () => {
	it("draws the default look with no theme", async () => {
		const { outline, handles, edgeHandles } = (await themed()).draw();

		expect(marks(outline)).toEqual([expect.objectContaining({ action: "stroke", color: 0x0d99ff, width: 1 })]);
		expect(marks(handles.get("topLeft"))).toEqual([expect.objectContaining({ action: "fill", color: 0x0d99ff, shape: [-4, -4, 8, 8, 1] })]);
		expect(marks(edgeHandles.get("top"))).toEqual([expect.objectContaining({ action: "fill", color: 0x0d99ff, shape: [190, -2, 20, 4, 2] })]);
	});

	it("draws in the theme's colours and sizes", async () => {
		const { outline, handles, edgeHandles } = (
			await themed({
				"--ss-selection": "#7d2ae8",
				"--ss-selection-width": "2px",
				"--ss-selection-handle": "#ffffff",
				"--ss-selection-handle-border": "#d1d5db",
				"--ss-selection-handle-size": "12px",
				"--ss-selection-handle-radius": "6px"
			})
		).draw();

		expect(marks(outline)).toEqual([expect.objectContaining({ action: "stroke", color: 0x7d2ae8, width: 2 })]);
		expect(marks(handles.get("topLeft"))).toEqual([
			expect.objectContaining({ action: "fill", color: 0xffffff, shape: [-6, -6, 12, 12, 6] }),
			expect.objectContaining({ action: "stroke", color: 0xd1d5db, width: 1 })
		]);
		expect(marks(edgeHandles.get("top"))).toEqual([
			expect.objectContaining({ action: "fill", color: 0xffffff, shape: [185, -3, 30, 6, 3] }),
			expect.objectContaining({ action: "stroke", color: 0xd1d5db, width: 1 })
		]);
	});

	it("keeps a translucent fill's alpha", async () => {
		const { handles } = (await themed({ "--ss-selection-handle": "rgba(255, 255, 255, 0.5)" })).draw();

		expect(marks(handles.get("topLeft"))[0]).toEqual(expect.objectContaining({ color: 0xffffff, alpha: 0.5 }));
	});

	it("takes the active colour while dragged, handles included", async () => {
		const rig = await themed({ "--ss-selection-active": "#00ff00" });
		rig.press(200, 150, mouse);
		const { outline, handles } = rig.draw();

		expect(marks(outline)[0]).toEqual(expect.objectContaining({ color: 0x00ff00 }));
		expect(marks(handles.get("topLeft"))[0]).toEqual(expect.objectContaining({ color: 0x00ff00 }));
	});

	it("falls back on values it can't read", async () => {
		const { outline, handles } = (
			await themed({
				"--ss-selection": "nonsense",
				"--ss-selection-width": "0.125rem",
				"--ss-selection-handle-size": "Infinity",
				"--ss-selection-handle-radius": "-1px"
			})
		).draw();

		expect(marks(outline)).toEqual([expect.objectContaining({ color: 0x0d99ff, width: 1 })]);
		expect(marks(handles.get("topLeft"))[0]).toEqual(expect.objectContaining({ shape: [-4, -4, 8, 8, 1] }));
	});

	it("resizes from anywhere on a bigger corner handle and rotates past it", async () => {
		const rig = await themed({ "--ss-selection-handle-size": "16px" });
		const { handles } = rig.draw();

		// Outside the circle that fits the square handle, but on the handle
		rig.press(-7, -7, { ...mouse, target: handles.get("topLeft") });
		const onHandle = { scale: rig.drawn.scaleDirection, rotating: rig.drawn.isRotating };
		rig.lift(-7, -7, mouse);
		rig.press(-10, -10, mouse);

		expect(onHandle).toEqual({ scale: "topLeft", rotating: false });
		expect(rig.drawn.isRotating).toBe(true);
	});

	it("resizes from the end of a side handle where a corner's rotate zone reaches it", async () => {
		const rig = await themed({ "--ss-selection-handle-size": "16px" }, { width: 80, height: 60 });
		const { edgeHandles } = rig.draw();

		rig.press(-3, 12, { ...mouse, target: edgeHandles.get("left") });

		expect({ edge: rig.drawn.edgeDragDirection, rotating: rig.drawn.isRotating }).toEqual({ edge: "left", rotating: false });
	});
});
