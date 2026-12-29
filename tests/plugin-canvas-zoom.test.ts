/**
 * @jest-environment jsdom
 */
import { Canvas } from "@canvas/shotstack-canvas";
import type { ActionWrapper } from "@core/actions";
import { Edit } from "@core/edit-session";

import { mountStudio } from "./helpers/studio-canvas";

const STEP = 1.2;

let edit: Edit;
let canvas: Canvas | undefined;

const mount = async (): Promise<void> => {
	({ edit, canvas } = await mountStudio());
};
const zoom = () => edit.editorState.get().canvasZoom;
const refusal = (to?: unknown) => edit.actions.can("canvas.zoom", to);
/** The zoom after the action, or its reason where it refuses */
const act = async (to: string | number) => (await edit.actions.run("canvas.zoom", to)) ?? zoom();
const wrap = (wrapper: ActionWrapper<unknown>) => edit.use({ name: "acme-wrap", setup: ({ actions }) => actions.wrap("canvas.zoom", wrapper) });

afterEach(() => {
	canvas?.dispose();
	edit.dispose();
	canvas = undefined;
	document.body.innerHTML = "";
});

describe("the canvas.zoom action", () => {
	it("canvas.zoom steps by a fifth, and fits", async () => {
		await mount();
		const fitted = zoom();
		const acted = [await act("in"), await act("in"), await act("out"), await act("fit")];

		expect(acted).toEqual([fitted * STEP, fitted * STEP * STEP, expect.closeTo(fitted * STEP), fitted]);
	});

	it("zooms to an exact scale, within the limits, with the frame in the middle", async () => {
		await mount();
		canvas!.setZoom(3);
		const acted = [await act(0.5), await act(0.01), await act(9), await act(1.25)];
		const { frame, stage } = canvas!.getFrame()!;

		expect([acted, frame.left + frame.right, frame.top + frame.bottom]).toEqual([
			[0.5, 0.1, 4, 1.25],
			expect.closeTo(stage.left + stage.right),
			expect.closeTo(stage.top + stage.bottom)
		]);
	});

	it("refuses until a canvas has loaded, and once it is disposed", async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { format: "mp4", size: { width: 1280, height: 720 } }
		});
		const none = refusal("in");
		canvas = new Canvas(edit);
		const unloaded = refusal("in");
		edit.dispose();
		await mount();
		const loaded = refusal("in");
		canvas.dispose();
		canvas = undefined;

		expect([none, unloaded, loaded, refusal("in")]).toEqual(["No canvas is loaded", "No canvas is loaded", undefined, "No canvas is loaded"]);
	});

	it.each(["closer", NaN, undefined])("refuses %p, which is no zoom of ours", async to => {
		await mount();

		expect(refusal(to)).toBe('The zoom is "in", "out", "fit" or a scale');
	});

	it("zooms the canvas loaded last, and not one that is only made", async () => {
		await mount();
		const first = canvas!;
		const last = new Canvas(edit);
		const zooms = () => [first.getZoom(), last.getZoom()];
		const before = zooms();
		await act("in");
		const made = zooms();
		await last.load();
		const fits = last.getZoom();
		await act("in");

		expect([made, zooms()]).toEqual([
			[before[0] * STEP, before[1]],
			[before[0] * STEP, fits * STEP]
		]);
		last.dispose();
	});

	it("leaves the zoom as it was while a wrapper refuses it", async () => {
		await mount();
		canvas!.setZoom(1);
		wrap(action => ({ ...action, can: () => "Zoom is locked" }));

		expect([await act("in"), zoom()]).toEqual(["Zoom is locked", 1]);
	});
});
