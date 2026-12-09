/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { UIController } from "@core/ui/ui-controller";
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

describe.each(["text", "rich-text"] as const)("disposing the UI while %s typed into a clip waits to apply", type => {
	let edit: Edit;
	let ui: UIController;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type, text: "Original" }, start: 0, length: 1 },
							{ asset: { type, text: "Neighbour" }, start: 1, length: 1 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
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
		jest.useFakeTimers();
	});

	afterEach(() => {
		ui.dispose();
		edit.dispose();
		jest.useRealTimers();
		jest.restoreAllMocks();
		document.body.replaceChildren();
	});

	const texts = (): unknown[] => edit.getEdit().timeline.tracks[0].clips.map(clip => (clip.asset as { text?: string }).text);

	function typeText(value: string): void {
		const area = document.querySelector<HTMLTextAreaElement>(".ss-toolbar.visible [data-text-edit-area]")!;
		area.value = value;
		area.dispatchEvent(new Event("input", { bubbles: true }));
	}

	it("applies the text as one undoable edit", async () => {
		typeText("Typed");
		ui.dispose();
		await jest.advanceTimersByTimeAsync(1000);

		expect(texts()).toEqual(["Typed", "Neighbour"]);
		await edit.undo();
		expect(texts()).toEqual(["Original", "Neighbour"]);
		expect(edit.canUndo).toBe(false);
	});

	it("records nothing when no text is waiting", async () => {
		ui.dispose();
		await jest.advanceTimersByTimeAsync(1000);

		expect(texts()).toEqual(["Original", "Neighbour"]);
		expect(edit.canUndo).toBe(false);
	});

	it("drops the text quietly when its clip was deleted first", async () => {
		typeText("Typed");
		await edit.deleteClip(0, 0);
		const warn = jest.spyOn(console, "warn");

		expect(() => ui.dispose()).not.toThrow();
		await jest.advanceTimersByTimeAsync(1000);

		expect(texts()).toEqual(["Neighbour"]);
		expect(warn).not.toHaveBeenCalled();
		await edit.undo();
		expect(texts()).toEqual(["Original", "Neighbour"]);
		expect(edit.canUndo).toBe(false);
	});
});
