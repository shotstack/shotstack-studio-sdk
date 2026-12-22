/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { sec } from "@core/timing/types";
import { UIController } from "@core/ui/ui-controller";
import * as pixi from "pixi.js";

jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

describe.each(["text", "rich-text"] as const)("while %s typed into a clip waits to apply", type => {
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

	const takeBarsOut = (): void => {
		edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "clip-toolbars:bars") });
	};

	it("disposing the UI applies the text as one undoable edit", async () => {
		typeText("Typed");
		ui.dispose();
		await jest.advanceTimersByTimeAsync(1000);

		expect(texts()).toEqual(["Typed", "Neighbour"]);
		await edit.undo();
		expect(texts()).toEqual(["Original", "Neighbour"]);
		expect(edit.canUndo).toBe(false);
	});

	it("disposing the UI records nothing when no text is waiting", async () => {
		ui.dispose();
		await jest.advanceTimersByTimeAsync(1000);

		expect(texts()).toEqual(["Original", "Neighbour"]);
		expect(edit.canUndo).toBe(false);
	});

	it("a plugin taking our bars out of `canvas` applies the text as one undoable edit, and nothing after it", async () => {
		const changed = jest.fn();
		edit.events.on(EditEvent.EditChanged, changed);
		typeText("Typed");
		takeBarsOut();
		await jest.advanceTimersByTimeAsync(0);
		const asTheyLeft = [texts(), changed.mock.calls.length];
		await jest.advanceTimersByTimeAsync(1000);

		expect([asTheyLeft, texts(), changed.mock.calls.length]).toEqual([[["Typed", "Neighbour"], 1], ["Typed", "Neighbour"], 1]);
		await edit.undo();
		expect([texts(), edit.canUndo]).toEqual([["Original", "Neighbour"], false]);
	});

	it("a size typed in a bar held as a panel docks reaches no other clip as its own is deleted", async () => {
		const neighbour = edit.getEdit().timeline.tracks[0].clips[1].asset;
		const size = document.querySelector<HTMLInputElement>(".ss-toolbar.visible [data-size-input]")!;
		size.focus();
		size.value = "99";
		edit.editorState.set({ tier: "touch-wide" });

		await edit.deleteClip(0, 0);
		await jest.advanceTimersByTimeAsync(1000);

		expect([document.activeElement === size, edit.getEdit().timeline.tracks[0].clips.map(({ asset }) => asset)]).toEqual([false, [neighbour]]);
	});

	describe.each([
		["a bar held as a panel docks", "desktop", "touch-wide", ".ss-toolbar.visible"],
		["a pane held as its layout goes", "touch-wide", "desktop", ".ss-properties .ss-plugin-tool:not([hidden])"],
		["a docked pane", "touch-wide", "touch-wide", ".ss-properties .ss-plugin-tool:not([hidden])"]
	] as const)("in %s, as its clip moves after its neighbour", (_, before, after, shown) => {
		let area: HTMLTextAreaElement;
		/** Every clip's text and size, in order */
		const clips = () =>
			edit.getEdit().timeline.tracks[0].clips.map(({ asset }) => {
				const { text, font } = asset as { text?: string; font?: { size?: number } };
				return [text, font?.size];
			});
		const write = (value: string): void => {
			area.value = value;
			area.dispatchEvent(new Event("input", { bubbles: true }));
		};
		const move = () => edit.moveClipById(edit.getClipId(0, 0)!, 0, sec(3));

		beforeEach(() => {
			edit.editorState.set({ tier: before });
			area = document.querySelector<HTMLTextAreaElement>(`${shown} [data-text-edit-area]`)!;
			area.focus();
			edit.editorState.set({ tier: after });
		});

		it.each([
			["typed after the move", () => move().then(() => write("Typed"))],
			[
				"waiting as it moves",
				() => {
					write("Typed");
					return move();
				}
			]
		])("text %s lands on its own clip, and the field keeps the focus", async (__, act) => {
			await act();
			await jest.advanceTimersByTimeAsync(1000);

			expect([clips(), document.activeElement === area, area.isConnected]).toEqual([
				[
					["Neighbour", undefined],
					["Typed", undefined]
				],
				true,
				true
			]);
		});

		it("text typed once the move is undone lands on its own clip", async () => {
			await move();
			await edit.undo();
			write("Typed");
			await jest.advanceTimersByTimeAsync(1000);

			expect(clips()).toEqual([
				["Typed", undefined],
				["Neighbour", undefined]
			]);
		});
	});

	it.each([
		["after its clip moves", false],
		["once that move is undone", true]
	])("a size typed in a bar held as a panel docks lands on its own clip %s", async (_, undone) => {
		const size = document.querySelector<HTMLInputElement>(".ss-toolbar.visible [data-size-input]")!;
		size.focus();
		edit.editorState.set({ tier: "touch-wide" });
		await edit.moveClipById(edit.getClipId(0, 0)!, 0, sec(3));
		if (undone) await edit.undo();
		size.value = "99";
		size.blur();
		await jest.advanceTimersByTimeAsync(1000);

		const clips = edit.getEdit().timeline.tracks[0].clips.map(({ asset }) => {
			const { text, font } = asset as { text?: string; font?: { size?: number } };
			return [text, font?.size];
		});
		const own = ["Original", 99];
		expect(clips).toEqual(undone ? [own, ["Neighbour", undefined]] : [["Neighbour", undefined], own]);
	});

	it("an undo drops the text still waiting where no layout is held, and the redo stays", async () => {
		await edit.updateClip(0, 1, { opacity: 0.5 });
		typeText("Typed");
		await edit.undo();
		await jest.advanceTimersByTimeAsync(1000);

		expect([texts(), edit.canRedo]).toEqual([["Original", "Neighbour"], true]);
	});

	describe("in a bar held as a panel docks", () => {
		let area: HTMLTextAreaElement;
		const docked = () => document.querySelector(".ss-properties [data-text-edit-area]") !== null;
		const onCanvas = () => document.querySelectorAll(".ss-toolbar.visible:not(.ss-properties *)").length;

		beforeEach(() => {
			area = document.querySelector<HTMLTextAreaElement>(".ss-toolbar.visible [data-text-edit-area]")!;
			area.focus();
			edit.editorState.set({ tier: "touch-wide" });
		});

		it.each([
			["", false],
			[", though its clip moves in between", true]
		])("text typed just before the field lets go lands as one undoable edit%s", async (_, moves) => {
			typeText("Typed");
			if (moves) await edit.moveClipById(edit.getClipId(0, 0)!, 0, sec(3));
			area.blur();
			const swapped = [onCanvas(), docked()];
			await jest.advanceTimersByTimeAsync(1000);
			const typed = texts();
			await edit.undo();

			const inOrder = (own: string) => (moves ? ["Neighbour", own] : [own, "Neighbour"]);
			expect([swapped, typed, texts(), edit.canUndo]).toEqual([[0, true], inOrder("Typed"), inOrder("Original"), moves]);
		});

		it("text typed lands though the layout turned back, with a redraw held meanwhile", async () => {
			typeText("Typed");
			edit.selectClip(0, 0);
			edit.editorState.set({ tier: "desktop" });

			area.blur();
			const bars = [onCanvas(), docked()];
			await jest.advanceTimersByTimeAsync(1000);

			expect([bars, texts()]).toEqual([
				[1, false],
				["Typed", "Neighbour"]
			]);
		});

		it.each<[string, () => Promise<unknown>, string, boolean]>([
			[
				"before an undo goes, and the redo stays",
				() => {
					typeText("Typed");
					return edit.undo();
				},
				"Original",
				true
			],
			[
				"before a redo goes",
				async () => {
					await edit.undo();
					typeText("Typed");
					await edit.redo();
				},
				"Original",
				false
			],
			["after an undo lands", () => edit.undo().then(() => typeText("Typed")), "Typed", false]
		])("text typed %s as the field lets go", async (_, act, text, canRedo) => {
			await edit.moveClipById(edit.getClipId(0, 0)!, 0, sec(0.5));
			await act();
			area.blur();
			await jest.advanceTimersByTimeAsync(1000);

			expect([texts(), edit.canRedo, docked()]).toEqual([[text, "Neighbour"], canRedo, true]);
		});

		it.each<[string, () => void]>([
			[
				"by throwing",
				() =>
					jest.spyOn(edit, "updateClipTemplate").mockImplementation(() => {
						throw new Error("Refused");
					})
			],
			[
				"by returning to the field",
				() => {
					const refuse = () => {
						area.focus();
						throw new Error("Refused");
					};
					jest.spyOn(edit, "updateClipTemplate").mockImplementation(refuse);
				}
			]
		])("text the edit refuses %s is reported, and the panel still docks", async (_, refuse) => {
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			refuse();
			typeText("Typed");

			area.blur();
			const at = [onCanvas(), docked(), document.activeElement === area];
			await jest.advanceTimersByTimeAsync(0);

			expect([...at, error.mock.calls]).toEqual([0, true, false, [["[toolbar]", new Error("Refused")]]]);
		});

		it("the panel docks at once as a plugin takes our bars out of `canvas`, and the text lands", async () => {
			typeText("Typed");

			takeBarsOut();
			const swapped = [onCanvas(), docked()];
			await jest.advanceTimersByTimeAsync(1000);

			expect([swapped, texts()]).toEqual([
				[0, true],
				["Typed", "Neighbour"]
			]);
		});
	});

	it("disposing the UI drops the text quietly when its clip was deleted first", async () => {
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
