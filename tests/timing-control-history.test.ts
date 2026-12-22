/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { ClipToolbar } from "@core/ui/clip-toolbar";
import contextOf from "./helpers/plugin-context";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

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
		toolbar = new ClipToolbar(edit, contextOf(edit));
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

		it("shows a transform field's value again when a plugin refuses the one typed", async () => {
			edit.use({
				name: "acme-lock",
				setup: context => context.unstable_onTransaction({ veto: ({ phase }) => (phase === "commit" ? "Locked" : undefined) })
			});
			const x = container.querySelector(".ss-value-field__input") as HTMLInputElement;
			const shown = x.value;
			x.focus();
			x.value = "100";
			x.blur();
			await settle();

			expect([edit.getDocumentClip(0, 0)?.offset, x.value]).toEqual([undefined, shown]);
		});

		it("shows a transform field's value again when a drag on the canvas is refused as it settles", async () => {
			edit.use({
				name: "acme-lock",
				setup: context => context.unstable_onTransaction({ veto: ({ phase }) => (phase === "commit" ? "Locked" : undefined) })
			});
			const x = container.querySelector(".ss-value-field__input") as HTMLInputElement;
			const shown = x.value;
			const transaction = edit.beginTransaction();
			transaction.update(edit.getClipId(0, 0)!, { offset: { x: 0.1 } });
			toolbar.show(0, 0);
			const previewed = x.value;
			await transaction.commit();

			expect([previewed, x.value]).toEqual(["192", shown]);
		});
	});
});
