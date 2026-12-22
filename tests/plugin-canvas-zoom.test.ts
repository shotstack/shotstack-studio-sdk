/**
 * @jest-environment jsdom
 */
import { Canvas } from "@canvas/shotstack-canvas";
import type { ActionWrapper } from "@core/actions";
import { Edit } from "@core/edit-session";
import { UIController } from "@core/ui/ui-controller";

import { mountStudio } from "./helpers/studio-canvas";

const STEP = 1.2;

let edit: Edit;
let canvas: Canvas | undefined;
let ui: UIController | undefined;

const mount = async (): Promise<void> => {
	({ edit, canvas } = await mountStudio());
	ui = UIController.create(edit, canvas);
};
const zoom = () => edit.editorState.get().canvasZoom;
const refusal = (to?: unknown) => edit.actions.can("canvas.zoom", to);
/** The zoom after the action, or its reason where it refuses */
const act = async (to: string) => refusal(to) ?? ((await edit.actions.run("canvas.zoom", to)) && zoom());
const press = (name: string) => {
	document.querySelector<HTMLButtonElement>(`.ss-canvas-zoom-${name}`)!.click();
	return zoom();
};
const wrap = (wrapper: ActionWrapper<unknown>) =>
	edit.use({ name: "acme-wrap", setup: ({ unstable_actions: actions }) => actions.wrap("canvas.zoom", wrapper) });

afterEach(() => {
	ui?.dispose();
	canvas?.dispose();
	edit.dispose();
	ui = undefined;
	canvas = undefined;
	document.body.innerHTML = "";
});

describe("the canvas.zoom action", () => {
	it("canvas.zoom steps and fits as the zoom buttons do", async () => {
		await mount();
		const fitted = zoom();
		const acted = [await act("in"), await act("in"), await act("out"), await act("fit")];
		const pressed = [press("in"), press("in"), press("out"), press("fit")];

		expect(acted).toEqual([fitted * STEP, fitted * STEP * STEP, expect.closeTo(fitted * STEP), fitted]);
		expect(pressed).toEqual(acted);
	});

	it("logs what a plugin throws around a zoom button", async () => {
		await mount();
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		wrap(inner => ({
			...inner,
			run: () => {
				throw new Error("Broken wrapper");
			}
		}));
		press("in");
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});
		const logged = error.mock.calls;
		error.mockRestore();

		expect(logged).toEqual([['Action "canvas.zoom" failed:', new Error("Broken wrapper")]]);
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

	it.each(["closer", 2, undefined])("refuses %p, which is no zoom of ours", async to => {
		await mount();

		expect(refusal(to)).toBe('The zoom is "in", "out" or "fit"');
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

	it("carries each press of our buttons, which a wrapper sees", async () => {
		await mount();
		const seen: unknown[] = [];
		wrap(action => ({
			...action,
			run: to => {
				seen.push(to);
				return action.run(to);
			}
		}));
		["out", "fit", "in"].forEach(press);

		expect(seen).toEqual(["out", "fit", "in"]);
	});

	it("leaves the zoom as it was while a wrapper refuses it, our buttons included", async () => {
		await mount();
		canvas!.setZoom(1);
		wrap(action => ({ ...action, can: () => "Zoom is locked" }));

		expect([await act("in"), press("in"), press("fit")]).toEqual(["Zoom is locked", 1, 1]);
	});
});
