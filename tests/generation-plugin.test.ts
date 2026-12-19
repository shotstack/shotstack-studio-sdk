/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { generation } from "@core/generation/generation-plugin";
import { UIController } from "@core/ui/ui-controller";
import type { Clip } from "@schemas";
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

// A generated image's pending overlay builds a filter that probes WebGL; any property or call on this context returns it
const gl: unknown = new Proxy(() => gl, { get: (_target, key) => (key === "then" ? undefined : gl), apply: () => gl });
Object.assign(HTMLCanvasElement.prototype, { getContext: () => gl });

const canvas = {
	setUIController: jest.fn(),
	getLayoutTier: () => undefined,
	setStageReserve: jest.fn(),
	getContentBounds: () => ({ top: 0, left: 0, right: 1920, bottom: 1080 })
} as unknown as Canvas;

let edit: Edit;
let ui: UIController;

/** An image still to generate, with our UI */
async function mount(asset: Clip["asset"] = { type: "image", prompt: "A harbour at dusk" }, before?: (made: Edit) => void): Promise<void> {
	edit = new Edit({
		timeline: { tracks: [{ clips: [{ asset, start: 0, length: 2 }] }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
	await edit.load();
	before?.(edit);
	// Measuring text needs a DOM canvas; its size doesn't matter here.
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	ui = UIController.create(edit, canvas, { selectionHandles: false });
	ui.mount(document.body);
}

const shown = () => ({
	bar: document.querySelector(".ss-generate-toolbar")?.classList.contains("visible"),
	segment: document.querySelector(".visible .ss-toolbar-mode-toggle")?.hasAttribute("data-generative"),
	tool: edit.editorState.get().tool
});

const GENERATING = { bar: true, segment: true, tool: "prompt" };
const WITHOUT = { bar: false, segment: false, tool: "fit" };

afterEach(() => {
	ui.dispose();
	edit.dispose();
	jest.useRealTimers();
	jest.restoreAllMocks();
	document.body.replaceChildren();
});

describe("the generation plugin", () => {
	it("is in by default: a clip still to generate opens on the generate bar", async () => {
		await mount();
		edit.selectClip(0, 0);

		expect(shown()).toEqual(GENERATING);
	});

	it("taken out, leaves such a clip on its own bar, with no generate segment or Prompt tool", async () => {
		await mount();
		edit.removePlugin("generation");
		edit.selectClip(0, 0);

		expect(shown()).toEqual(WITHOUT);
	});

	it("taken out while its bar shows, puts the clip's own bar in its place until it is back", async () => {
		await mount();
		edit.selectClip(0, 0);
		edit.removePlugin("generation");
		const without = shown();
		edit.use(generation());

		expect([without, shown()]).toEqual([WITHOUT, GENERATING]);
	});

	it.each([
		{ host: false, left: false },
		{ host: true, left: true }
	])("goes with our UI unless the host installed it: $host", async ({ host, left }) => {
		await mount(undefined, made => host && made.use(generation()));
		ui.dispose();

		expect(edit.plugins.has("generation")).toBe(left);
	});

	it("leaves the bars alone when another plugin comes, so text typed and still to apply lands", async () => {
		await mount({ type: "text", text: "Original" });
		edit.selectClip(0, 0);
		jest.useFakeTimers();
		const area = document.querySelector<HTMLTextAreaElement>(".ss-toolbar.visible [data-text-edit-area]")!;
		area.value = "Typed";
		area.dispatchEvent(new Event("input", { bubbles: true }));
		edit.use({ name: "acme-other", setup: () => {} });
		await jest.advanceTimersByTimeAsync(1000);

		expect((edit.getEdit().timeline.tracks[0].clips[0].asset as { text?: string }).text).toBe("Typed");
	});
});
