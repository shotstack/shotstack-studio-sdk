/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { generation } from "@core/generation/generation-plugin";
import type { StudioPlugin } from "@core/plugins";
import { sec } from "@core/timing/types";
import { UIController } from "@core/ui/ui-controller";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import standInCanvas from "./helpers/stand-in-canvas";

jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// A generated image's pending overlay builds a filter that probes WebGL; any property or call on this context returns it
const gl: unknown = new Proxy(() => gl, { get: (_target, key) => (key === "then" ? undefined : gl), apply: () => gl });
Object.assign(HTMLCanvasElement.prototype, { getContext: () => gl });

const canvas = standInCanvas();

let edit: Edit;
let ui: UIController;

/** An image still to generate, with our UI */
async function mount(asset: Clip["asset"] = { type: "image", prompt: "A harbour at dusk" }): Promise<void> {
	edit = new Edit({
		timeline: { tracks: [{ clips: [{ asset, start: 0, length: 2 }] }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
	await edit.load();
	// Measuring text needs a DOM canvas; its size doesn't matter here.
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	ui = UIController.create(edit, canvas, { selectionHandles: false });
	ui.mount(document.body);
}

const shown = () => ({
	bar: document.querySelector(".ss-generate-toolbar.visible") !== null,
	segment: document.querySelector(".visible .ss-toolbar-mode-toggle")?.hasAttribute("data-generative"),
	mode: edit.editorState.get().mode
});

const type = (field: HTMLElement, value: string): void => {
	Object.assign(field, { value });
	field.dispatchEvent(new Event("input", { bubbles: true }));
};
const typePrompt = (prompt: string): void =>
	type(document.querySelector<HTMLInputElement>(".ss-generate-toolbar.visible [data-prompt-input]")!, prompt);

const BARE: StudioPlugin = { name: "acme-bars", setup: () => {} };

const takeBarsOut = (): void => {
	edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "clip-toolbars:bars") });
};

const GENERATING = { bar: true, segment: true, mode: "generate" };
const WITHOUT = { bar: false, segment: false, mode: "asset" };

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

	it("taken out, leaves such a clip on its own bar, with no generate segment or mode", async () => {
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
		edit.use(generation(edit));

		expect([without, shown()]).toEqual([WITHOUT, GENERATING]);
	});

	it.each([
		["our UI goes", () => ui.dispose()],
		["a plugin takes our bars out of `canvas`", takeBarsOut]
	])("applies a prompt typed and still waiting as %s", async (_, leave) => {
		await mount();
		edit.selectClip(0, 0);
		jest.useFakeTimers();
		typePrompt("A harbour at dawn");
		leave();
		await jest.advanceTimersByTimeAsync(1000);

		expect((edit.getEdit().timeline.tracks[0].clips[0].asset as { prompt?: string }).prompt).toBe("A harbour at dawn");
	});

	it.each([
		[
			"a plugin selects another clip as it hears the prompt land",
			"A harbour at dawn",
			() => edit.events.on(EditEvent.ClipUpdated, () => edit.selectClip(0, 1))
		],
		["the edit refuses the prompt", "x".repeat(5000), () => jest.spyOn(console, "error").mockImplementation(() => {})]
	])("bars a plugin takes out of `canvas` all hide and let go of the backtick, even if %s", async (_, prompt, prepare) => {
		await mount();
		await edit.addClip(0, { asset: { type: "text", text: "Neighbour" }, start: 2, length: 1 });
		edit.selectClip(0, 0);
		const bars = [...document.querySelectorAll(".ss-toolbar, .ss-media-toolbar, .ss-generate-toolbar, .ss-clip-toolbar")];
		typePrompt(prompt);
		prepare();
		const visible = () => bars.filter(bar => bar.classList.contains("visible")).length;
		const before = visible();
		takeBarsOut();
		const { mode } = edit.editorState.get();
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "`" }));

		expect([before, visible(), edit.editorState.get().mode]).toEqual([1, 0, mode]);
	});

	describe.each([
		[
			"text",
			async () => {
				await mount({ type: "text", text: "Original" });
				edit.selectClip(0, 0);
				jest.spyOn(edit, "updateClipTemplate").mockImplementation(() => {
					throw new Error("Refused");
				});
				type(document.querySelector<HTMLTextAreaElement>(".ss-toolbar.visible [data-text-edit-area]")!, "Typed");
			}
		],
		[
			"a prompt",
			async () => {
				await mount();
				edit.selectClip(0, 0);
				typePrompt("x".repeat(5000));
			}
		]
	])("with %s waiting that the edit refuses", (_, wait) => {
		it.each([
			["a kit replaces our bars", () => edit.use({ name: "acme-kit", setup: ({ unstable_replace: replace }) => replace("clip-toolbars", BARE) })],
			["our UI goes", () => ui.dispose()]
		])("every bar and a plugin's tool beside them still go, and the refusal is reported, as %s", async (__, leave) => {
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			await wait();
			const dispose = jest.fn();
			edit.use({
				name: "acme-tool",
				setup: ({ unstable_areas: areas }) => areas.add("properties.tools", { id: "own", label: "Own", icon: "", mount: () => {}, dispose })
			});
			const bars = () => document.querySelectorAll(".ss-toolbar, .ss-media-toolbar, .ss-generate-toolbar, .ss-clip-toolbar, .ss-mode-toolbar").length;
			const before = bars();

			leave();

			expect([before > 5, bars(), dispose.mock.calls.length, error.mock.calls.length]).toEqual([true, 0, 1, 1]);
		});
	});

	it.each([
		["a bar held as a panel docks", "desktop", "touch-wide", ".ss-generate-toolbar.visible"],
		["a pane held as its layout goes", "touch-wide", "desktop", ".ss-properties"]
	] as const)("lands a prompt typed in %s on its own clip, once that clip has moved", async (_, before, after, shownIn) => {
		await mount();
		await edit.addClip(0, { asset: { type: "image", prompt: "A quiet street" }, start: 2, length: 2 });
		edit.editorState.set({ tier: before });
		edit.selectClip(0, 0);
		const field = document.querySelector<HTMLInputElement>(`${shownIn} [data-prompt-input]`)!;
		field.focus();
		edit.editorState.set({ tier: after });
		await edit.moveClipById(edit.getClipId(0, 0)!, 0, sec(5));
		jest.useFakeTimers();
		type(field, "A harbour at dawn");
		await jest.advanceTimersByTimeAsync(1000);
		jest.useRealTimers();

		expect(edit.getEdit().timeline.tracks[0]!.clips.map(({ asset }) => (asset as { prompt?: string }).prompt)).toEqual([
			"A quiet street",
			"A harbour at dawn"
		]);
	});

	it.each<[string, Clip["asset"], string, string]>([
		["a prompt", { type: "image", prompt: "Before" }, "generate", ".ss-generate-toolbar.visible [data-prompt-input]"],
		["an image prompt", { type: "text-to-image", prompt: "Before" }, "asset", ".visible [data-prompt-textarea]"],
		["a speech prompt", { type: "text-to-speech", text: "Before", voice: "Matthew" }, "asset", ".visible [data-tts-textarea]"]
	])("lands %s typed just before its field lets go as a panel docks, as one undoable edit", async (_, asset, mode, selector) => {
		await mount(asset);
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode });
		const field = document.querySelector<HTMLElement>(selector)!;
		field.focus();
		edit.editorState.set({ tier: "touch-wide" });
		jest.useFakeTimers();
		type(field, "After");
		field.blur();
		await jest.advanceTimersByTimeAsync(1000);
		jest.useRealTimers();
		const prompt = () => {
			const { prompt: words, text } = edit.getEdit().timeline.tracks[0]!.clips[0]!.asset as { prompt?: string; text?: string };
			return words ?? text;
		};
		const typed = prompt();
		await edit.undo();

		expect([document.querySelector(".ss-properties") !== null, typed, prompt(), edit.canUndo]).toEqual([true, "After", "Before", false]);
	});

	it("docks the panel though the edit refuses the prompt waiting in a held bar, and reports it", async () => {
		await mount();
		edit.selectClip(0, 0);
		const field = document.querySelector<HTMLElement>(".ss-generate-toolbar.visible [data-prompt-input]")!;
		field.focus();
		edit.editorState.set({ tier: "touch-wide" });
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		typePrompt("x".repeat(5000));

		field.blur();

		const bars = document.querySelectorAll(".ss-generate-toolbar.visible:not(.ss-properties *)").length;
		expect([bars, document.querySelector(".ss-properties") !== null, error.mock.calls.map(([name]) => name)]).toEqual([0, true, ["[clip-toolbars]"]]);
	});

	it("docks the panel at once as a plugin takes the bars out of `canvas` while the prompt has the focus, and lands the prompt", async () => {
		await mount();
		edit.selectClip(0, 0);
		document.querySelector<HTMLElement>(".ss-generate-toolbar.visible [data-prompt-input]")!.focus();
		edit.editorState.set({ tier: "touch-wide" });
		typePrompt("A harbour at dawn");

		takeBarsOut();

		const bars = document.querySelectorAll(".ss-generate-toolbar.visible:not(.ss-properties *)").length;
		expect([bars, document.querySelector(".ss-properties") !== null]).toEqual([0, true]);
		await Promise.resolve();
		expect(edit.getEdit().timeline.tracks[0]!.clips[0]!.asset).toMatchObject({ prompt: "A harbour at dawn" });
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
