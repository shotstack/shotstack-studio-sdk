/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { ShotstackEdit } from "@core/shotstack-edit";
import { UIController } from "@core/ui/ui-controller";
import type { Asset } from "@schemas";
import * as pixi from "pixi.js";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// Text editing and schema validation stay real; rendering needs no GPU or font downloads.
jest.mock("@shotstack/shotstack-canvas", () => ({
	...jest.requireActual("@shotstack/shotstack-canvas"),
	createTextEngine: async () => ({
		validate: (value: unknown) => ({ value }),
		createRenderer: () => ({ render: async () => {} }),
		renderFrame: async () => [],
		destroy: () => {}
	})
}));

// jsdom loads no fonts, and a text clip loads its font again once its text changes
Object.assign(globalThis, {
	FontFace: class {
		load(): Promise<this> {
			return Promise.resolve(this);
		}
	}
});
Object.defineProperty(document, "fonts", { value: { add: () => {} } });

type Bar = { asset: Asset; field: string; property: string; mode?: string };
const prompted: Asset = { type: "text-to-image", prompt: "Original", width: 512, height: 512 };
const bars: Record<string, Bar> = {
	text: { asset: { type: "text", text: "Original" }, field: ".ss-toolbar.visible [data-text-edit-area]", property: "text" },
	"rich-text": { asset: { type: "rich-text", text: "Original" }, field: ".ss-toolbar.visible [data-text-edit-area]", property: "text" },
	"text-to-image": { asset: prompted, field: ".ss-tti-toolbar [data-prompt-textarea]", property: "prompt", mode: "asset" },
	generate: { asset: prompted, field: ".ss-generate-toolbar.visible [data-prompt-input]", property: "prompt" }
};

const cases = [Edit, ShotstackEdit].flatMap(EditClass => Object.keys(bars).map(bar => [EditClass.name, bar, EditClass] as const));

describe.each(cases)("on %s, a placeholder typed into the %s bar", (_, name, EditClass) => {
	const { asset, field, property, mode } = bars[name];
	let edit: Edit;
	let ui: UIController;

	beforeEach(async () => {
		edit = new EditClass({
			timeline: { tracks: [{ clips: [{ asset, start: 0, length: 1 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" },
			merge: [{ find: "NAME", replace: "Jane" }]
		});
		await edit.load();
		// Measuring text needs a DOM canvas; its size doesn't matter here.
		jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
		const canvas = {
			setUIController: jest.fn(),
			getLayoutTier: () => undefined,
			setStageReserve: jest.fn(),
			getContentBounds: () => ({ top: 0, left: 0, right: 1920, bottom: 1080 })
		} as unknown as Canvas;
		ui = UIController.create(edit, canvas, { selectionHandles: false });
		ui.mount(document.body);
		edit.selectClip(0, 0);
		if (mode) document.querySelector<HTMLButtonElement>(`.visible .ss-toolbar-mode-btn[data-mode="${mode}"]`)!.click();
		jest.useFakeTimers();
	});

	afterEach(() => {
		ui.dispose();
		edit.dispose();
		jest.useRealTimers();
		jest.restoreAllMocks();
		document.body.replaceChildren();
	});

	const typed = (clip: unknown): unknown => (clip as { asset: Record<string, unknown> }).asset[property];
	const exportedAndShown = (): unknown[] => [typed(edit.getEdit().timeline.tracks[0].clips[0]), typed(edit.getResolvedClip(0, 0))];

	it("leaves with its undo, and comes back with its redo", async () => {
		const area = document.querySelector<HTMLTextAreaElement>(field)!;
		area.value = "Hi {{ NAME }}";
		area.dispatchEvent(new Event("input", { bubbles: true }));
		// The longest wait any of the bars gives typing
		await jest.advanceTimersByTimeAsync(300);
		expect(exportedAndShown()).toEqual(["Hi {{ NAME }}", "Hi Jane"]);

		await edit.undo();
		expect([exportedAndShown(), edit.canUndo]).toEqual([["Original", "Original"], false]);

		await edit.redo();
		expect(exportedAndShown()).toEqual(["Hi {{ NAME }}", "Hi Jane"]);
	});
});
