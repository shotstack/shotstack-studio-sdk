/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import { ClipToolbar } from "@core/ui/clip-toolbar";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: { on: jest.fn(), off: jest.fn() }
	}))
}));

global.IntersectionObserver = jest.fn().mockImplementation(() => ({
	observe: jest.fn(),
	unobserve: jest.fn(),
	disconnect: jest.fn()
})) as unknown as typeof IntersectionObserver;
global.ResizeObserver = jest.fn().mockImplementation(() => ({
	observe: jest.fn(),
	unobserve: jest.fn(),
	disconnect: jest.fn()
})) as unknown as typeof ResizeObserver;

// Commands run on a queue, so a history step lands a few ticks after the gesture that caused it.
const settle = (): Promise<void> =>
	new Promise(resolve => {
		setTimeout(resolve, 0);
	});

describe("editing a timing field after an undo", () => {
	let edit: Edit;
	let toolbar: ClipToolbar;
	let container: HTMLDivElement;
	let input: HTMLInputElement;

	async function open(): Promise<void> {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 3 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();

		await edit.updateClip(0, 0, { opacity: 0.5 });
		await edit.undo();

		container = document.createElement("div");
		document.body.appendChild(container);
		toolbar = new ClipToolbar(edit);
		toolbar.mount(container);
		toolbar.show(0, 0);
		input = container.querySelector("[data-start-mount] .ss-timing-value") as HTMLInputElement;
	}

	afterEach(() => {
		toolbar.dispose();
		container.remove();
		edit.dispose();
	});

	function edited(text: string): void {
		input.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
		input.value = text;
		input.blur();
	}

	describe("from a whole-second start", () => {
		beforeEach(() => open());

		it("keeps Redo and records no history step when the field loses focus unchanged", async () => {
			const timing = jest.spyOn(edit, "updateClipTiming");

			edited("0.0s");
			await settle();

			expect(edit.canRedo).toBe(true);
			expect(timing).not.toHaveBeenCalled();
			await edit.redo();
			expect(edit.getDocumentClip(0, 0)?.opacity).toBe(0.5);
		});

		it("commits exactly once when the field loses focus with a new value", async () => {
			const timing = jest.spyOn(edit, "updateClipTiming");

			edited("2");
			await settle();

			expect(timing).toHaveBeenCalledTimes(1);
			expect(edit.getDocumentClip(0, 0)?.start).toBe(2);
			expect(edit.canRedo).toBe(false);
			await edit.undo();
			expect(edit.getDocumentClip(0, 0)?.start).toBe(0);
		});
	});
});
