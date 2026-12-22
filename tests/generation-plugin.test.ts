/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { generation } from "@core/generation/generation-plugin";
import type { StudioPlugin } from "@core/plugins";
import { sec } from "@core/timing/types";
import { GenerateToolbar } from "@core/ui/generate-toolbar";
import type { LayoutTier } from "@core/ui/layout-tier";
import { PROMPT_TOOL } from "@core/ui/tool-views";
import { UIController } from "@core/ui/ui-controller";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";
import { TIMELINE_PADDING } from "@timeline/timeline.types";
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
async function mount(asset: Clip["asset"] = { type: "image", prompt: "A harbour at dusk" }, before?: (made: Edit) => void): Promise<void> {
	edit = new Edit({
		timeline: { tracks: [{ clips: [{ asset, start: 0, length: 2 }] }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
	// jsdom decodes no images
	jest.spyOn(edit.assetLoader, "load").mockResolvedValue(pixi.Texture.WHITE);
	jest.spyOn(edit.assetLoader, "rejectAsset").mockResolvedValue(undefined);
	await edit.load();
	before?.(edit);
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

/** Takes a piece of ours out for a kit's, then brings it back, so it hears everything after the others do */
const restore = (piece: string): void => {
	edit.use({ name: "acme-kit", setup: ({ unstable_replace: replace }) => replace(piece, BARE) });
	edit.removePlugin("acme-kit");
};
/** The pieces that Prompt and the generate bar show in, or come from */
const PIECES = ["generation", "clip-toolbars", "properties-panel"];

/** The clip's words, whichever property holds them */
const words = (): string | undefined => {
	const { prompt, text } = edit.getEdit().timeline.tracks[0]!.clips[0]!.asset as { prompt?: string; text?: string };
	return prompt ?? text;
};
/** A bar of ours for each clip still to generate, with the field that holds the clip's words */
const FIELDS: [name: string, asset: Clip["asset"], mode: string, field: string][] = [
	["a prompt", { type: "image", prompt: "Before" }, "generate", ".ss-generate-toolbar.visible [data-prompt-input]"],
	["an image prompt", { type: "text-to-image", prompt: "Before" }, "asset", ".visible [data-prompt-textarea]"],
	["a speech prompt", { type: "text-to-speech", text: "Before", voice: "Matthew" }, "asset", ".visible [data-tts-textarea]"]
];
/** Where a panel docks, its Prompt tool holds each clip's words */
const DOCKED_FIELD = ".ss-properties [data-prompt-input]";
const NEIGHBOUR: Clip = { asset: { type: "text", text: "Neighbour" }, start: 2, length: 1 };

const visibleBars = (): string[] => [...document.querySelectorAll(".visible")].map(({ className }) => className);
const segments = (): string[] =>
	[...document.querySelectorAll<HTMLElement>(".visible .ss-toolbar-mode-btn:not([hidden])")].map(button => button.dataset["mode"]!);
const firstTool = (): string | undefined => document.querySelector<HTMLElement>(".ss-properties-tool")?.dataset["tool"];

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

	describe("with a clip still to generate selected before our UI", () => {
		it("opens it on the generate bar", async () => {
			await mount(undefined, made => made.selectClip(0, 0));

			expect(shown()).toEqual(GENERATING);
		});

		it("opens it on Prompt, held for the selection, where a panel docks", async () => {
			await mount(undefined, made => {
				made.editorState.set({ tier: "touch-wide" });
				made.selectClip(0, 0);
			});

			const { tool, heldTool, picked } = edit.editorState.get();
			expect([firstTool(), tool, heldTool, picked]).toEqual([PROMPT_TOOL, PROMPT_TOOL, PROMPT_TOOL, { mode: "generate", tool: null }]);
		});

		it("opens it on the generate bar as our UI is created again, with nothing picked", async () => {
			const again = () => {
				ui.dispose();
				ui = UIController.create(edit, canvas, { selectionHandles: false });
				ui.mount(document.body);
				return shown();
			};
			await mount();
			ui.dispose();
			edit.selectClip(0, 0);

			expect([again(), again()]).toEqual([GENERATING, GENERATING]);
		});
	});

	it("keeps the asset mode a user went back to on a clip still to generate, as it is taken out and restored", async () => {
		await mount();
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode: "asset" });

		restore("generation");

		expect([shown(), edit.editorState.get().picked]).toEqual([
			{ bar: false, segment: true, mode: "asset" },
			{ mode: "asset", tool: null }
		]);
	});

	it.each([
		["mode", "toolbar.mode", { mode: "clip" }, { mode: "clip", tool: null }],
		["tool", "properties.tool", { tool: "clip-toolbars:timing" }, { mode: "asset", tool: "clip-toolbars:timing" }]
	])("keeps a %s picked for a clip still to generate while it was out", async (_, action, pick, picked) => {
		await mount();
		edit.removePlugin("generation");
		edit.selectClip(0, 0);
		edit.actions.run(action, pick);

		edit.use(generation());

		expect([edit.editorState.get().picked, edit.editorState.get().heldTool]).toEqual([picked, null]);
	});

	describe("with a second clip still to generate, switched to the clip mode", () => {
		const mode = () => [edit.editorState.get().picked.mode, edit.editorState.get().heldTool, edit.getSelectedClipInfo()?.clipIndex];
		beforeEach(async () => {
			await mount();
			await edit.addClip(0, { asset: { type: "image", prompt: "A lighthouse" }, start: 2, length: 2 });
			edit.selectClip(0, 1);
			edit.actions.run("properties.tool", { tool: null, selection: true });
			edit.actions.run("toolbar.mode", { mode: "clip" });
		});

		it.each([
			["", () => {}],
			[", the plugin put in after it was selected", () => restore("generation")]
		])("stays there as the clip before it is deleted, and as that is undone%s", async (_, act) => {
			act();
			await edit.deleteClip(0, 0);
			const moved = mode();
			await edit.undo();

			expect([moved, mode()]).toEqual([
				["clip", null, 0],
				["clip", null, 1]
			]);
		});

		it.each([
			["", () => edit.deleteClip(0, 0), 0],
			[", the plugin put in since", () => restore("generation"), 1]
		])("opens on its prompt when it's selected again where it is%s", async (_, act, index) => {
			await act();
			const before = mode();
			edit.selectClip(0, index);

			expect([before, mode()]).toEqual([
				["clip", null, index],
				["generate", PROMPT_TOOL, index]
			]);
		});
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
		edit.use(generation());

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
			const after = bars();
			await new Promise(resolve => {
				setTimeout(resolve);
			});

			expect([before > 5, after, dispose.mock.calls.length, error.mock.calls.length]).toEqual([true, 0, 1, 1]);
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

	it.each(FIELDS)("lands %s typed just before its field lets go as a panel docks, as one undoable edit", async (_, asset, mode, selector) => {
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
		const typed = words();
		await edit.undo();

		expect([document.querySelector(".ss-properties") !== null, typed, words(), edit.canUndo]).toEqual([true, "After", "Before", false]);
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
		expect([bars, document.querySelector(".ss-properties") !== null, error.mock.calls.map(([name]) => name)]).toEqual([0, true, ["[toolbar]"]]);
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

	describe.each(["desktop", "touch-wide"] as const)("on %s", tier => {
		it.each(
			FIELDS.flatMap(([name, ...field]) =>
				[
					["is taken out", () => edit.removePlugin("generation")] as const,
					["gives way to a kit", () => edit.use({ name: "acme-kit", setup: ({ unstable_replace: replace }) => replace("generation", BARE) })] as const
				].map(([how, leave]) => [name, how, leave, ...field] as const)
			)
		)("applies %s typed and still waiting as it %s", async (_, __, leave, asset, mode, selector) => {
			await mount(asset);
			edit.editorState.set({ tier });
			edit.selectClip(0, 0);
			edit.actions.run("toolbar.mode", { mode });
			jest.useFakeTimers();
			type(document.querySelector<HTMLElement>(tier === "desktop" ? selector : DOCKED_FIELD)!, "After");
			leave();
			await jest.advanceTimersByTimeAsync(1000);

			expect(words()).toBe("After");
		});
	});

	it.each(FIELDS)("applies %s as its field lets go of the focus, so an undo takes that back first", async (_, asset, mode, selector) => {
		await mount(asset);
		await edit.addClip(0, NEIGHBOUR);
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode });
		const field = document.querySelector<HTMLElement>(selector)!;
		field.focus();
		type(field, "After");
		field.blur();
		const typed = words();
		await edit.undo();

		expect([typed, words(), edit.getEdit().timeline.tracks[0]!.clips.length]).toEqual(["After", "Before", 2]);
	});

	it.each(FIELDS)("lands %s typed in a held bar on its own clip though that moves, and drops it for an undo", async (_, asset, mode, selector) => {
		await mount(asset);
		await edit.addClip(0, NEIGHBOUR);
		const clipId = edit.getClipId(0, 0)!;
		const typed = () => {
			const { prompt, text } = edit.getResolvedClipById(clipId)!.asset as { prompt?: string; text?: string };
			return prompt ?? text;
		};
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode });
		const field = document.querySelector<HTMLElement>(selector)!;
		field.focus();
		edit.editorState.set({ tier: "touch-wide" });
		jest.useFakeTimers();

		type(field, "After");
		await edit.moveClipById(clipId, 0, sec(5));
		await jest.advanceTimersByTimeAsync(1000);
		const moved = [edit.getClipId(0, 1) === clipId, typed(), edit.getResolvedClip(0, 0)?.asset];
		type(field, "Later");
		await edit.undo();
		field.blur();
		await jest.advanceTimersByTimeAsync(1000);

		expect([moved, typed(), edit.canRedo]).toEqual([[true, "After", expect.objectContaining({ text: "Neighbour" })], "Before", true]);
	});

	// Not the generate bar, which fills its field from the clip on every edit, a move included
	it.each(FIELDS.slice(1))("leaves %s the edit refused in a held bar's field as its clip moves", async (_, asset, mode, selector) => {
		await mount(asset);
		await edit.addClip(0, NEIGHBOUR);
		edit.use({
			name: "acme-lock",
			setup: ({ unstable_actions: actions }) => actions.wrap("clip.template", action => ({ ...action, can: () => "Locked" }))
		});
		jest.spyOn(console, "error").mockImplementation(() => {});
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode });
		const field = document.querySelector<HTMLTextAreaElement>(selector)!;
		field.focus();
		edit.editorState.set({ tier: "touch-wide" });
		jest.useFakeTimers();
		type(field, "After");
		await jest.advanceTimersByTimeAsync(1000);
		await edit.moveClipById(edit.getClipId(0, 0)!, 0, sec(5));

		expect([field.value, words(), document.activeElement === field]).toEqual(["After", "Neighbour", true]);
	});

	it.each(FIELDS)("fills the field with %s as its clip shows on the canvas", async (_, asset, mode, selector) => {
		await mount(asset);
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode });

		const field = document.querySelector<HTMLTextAreaElement>(selector)!;
		expect(field.value ?? field.textContent).toBe("Before");
	});

	it("opens a clip still to generate on the generate bar again as it is selected again", async () => {
		await mount();
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode: "clip" });
		const picked = shown();

		edit.selectClip(0, 0);

		expect([picked.bar, shown()]).toEqual([false, GENERATING]);
	});

	it("applies a prompt typed in the generate bar of a clip whose own bar leaves first", async () => {
		await mount({ type: "text-to-image", prompt: "Before" });
		edit.selectClip(0, 0);
		jest.useFakeTimers();
		typePrompt("After");
		edit.removePlugin("generation");
		await jest.advanceTimersByTimeAsync(1000);

		expect(words()).toBe("After");
	});

	it.each(FIELDS)("docks the panel as our bars leave while %s has the focus", async (_, asset, mode, selector) => {
		await mount(asset);
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode });
		document.querySelector<HTMLElement>(selector)!.focus();
		edit.editorState.set({ tier: "touch-wide" });
		const held = document.querySelector(".ss-properties") === null;

		edit.removePlugin("clip-toolbars");

		expect([held, document.querySelector(".ss-properties") !== null]).toEqual([true, true]);
	});

	it.each(FIELDS)("keeps a plugin's section, label and lock, and its own mode switch, on the bar with %s", async (_, asset, mode, selector) => {
		await mount(asset);
		edit.use({
			name: "acme-extras",
			setup: ({ unstable_areas: areas, unstable_actions: actions }) => {
				areas.add("sections", { id: "more", label: "More", icon: "", mount: menu => menu.append("More of it"), dispose: () => {} });
				areas.add("fields", { id: "mark", decorate: () => ({ mount: slot => slot.append("Marked"), dispose: () => {} }) });
				actions.wrap<{ path: string }>("clip.set", action => ({
					...action,
					can: payload => (payload.path === "opacity" ? "Locked by Acme" : action.can?.(payload))
				}));
			}
		});
		edit.selectClip(0, 0);
		edit.actions.run("toolbar.mode", { mode });
		const bar = document.querySelector<HTMLElement>(selector)!.closest(".visible")!;
		bar.insertAdjacentHTML("beforeend", '<span data-path="opacity"></span><input />');

		edit.actions.run("toolbar.mode", { mode: "clip" });
		edit.actions.run("toolbar.mode", { mode });

		const field = bar.querySelector<HTMLElement>('[data-path="opacity"]')!;
		const section = bar.querySelector('[data-section="acme-extras:more"]')?.nextElementSibling?.textContent;
		const toggle = bar.querySelector<HTMLElement>(".ss-toolbar-mode-toggle");
		expect([visibleBars().filter(name => name.includes("toolbar")), section, field.textContent, field.title, toggle?.dataset["mode"]]).toEqual([
			[bar.className],
			mode === "asset" ? "More of it" : undefined,
			"Marked",
			"Locked by Acme",
			asset.type === "text-to-image" ? undefined : mode
		]);
	});

	it.each<Clip["asset"]>([
		{ type: "text-to-image", prompt: "A harbour at dusk" },
		{ type: "text-to-speech", text: "Hello", voice: "Matthew" }
	])("taken out, leaves a $type clip as any type without a bar of its own: the backtick brings the clip bar, its switch and Delete", async asset => {
		await mount(asset);
		edit.removePlugin("generation");
		edit.selectClip(0, 0);
		const own = [visibleBars(), edit.editorState.get().mode];

		document.dispatchEvent(new KeyboardEvent("keydown", { key: "`" }));

		const canDelete = document.querySelector<HTMLButtonElement>(".visible .ss-toolbar-delete-btn") !== null;
		expect([own, visibleBars(), segments(), canDelete]).toEqual([[[], "asset"], ["ss-clip-toolbar visible"], ["asset", "clip"], true]);
	});

	describe.each(PIECES)("with %s restored last", piece => {
		it.each(["desktop", "touch-wide"] as const)("on %s, a plugin's tool never shows for the old place as Prompt comes and goes", async tier => {
			await mount();
			await edit.addClip(0, NEIGHBOUR);
			edit.editorState.set({ tier });
			let places: number[] = [];
			const took = (): number[] => {
				const taken = [...new Set(places)];
				places = [];
				return taken;
			};
			edit.use({
				name: "acme-tool",
				setup: ({ unstable_areas: areas }) =>
					areas.add("properties.tools", {
						id: "own",
						label: "Own",
						icon: "",
						mount: () => {},
						show: (_, clipIndex) => places.push(clipIndex),
						dispose: () => {}
					})
			});
			edit.selectClip(0, 1);
			edit.actions.run("properties.tool", { tool: "acme-tool:own" });
			restore(piece);
			took();

			edit.selectClip(0, 0);
			const there = took();
			edit.selectClip(0, 1);

			// Prompt takes the tool's place in the panel, and has none of its own on the canvas
			expect([there, took()]).toEqual([tier === "desktop" ? [0] : [], [1]]);
		});

		it("a clip still to generate goes straight to the generate bar", async () => {
			await mount();
			await edit.addClip(0, NEIGHBOUR);
			edit.selectClip(0, 1);
			restore(piece);
			const seen = new MutationObserver(() => {});
			seen.observe(document.body, { subtree: true, attributeFilter: ["class"], attributeOldValue: true });

			edit.selectClip(0, 0);

			const shownMeanwhile = seen
				.takeRecords()
				.filter(({ target, oldValue }) => target.parentNode === document.body && `${oldValue} ${(target as Element).className}`.includes("visible"))
				.map(({ target }) => (target as Element).className.replace(" visible", ""));
			seen.disconnect();
			expect([...new Set(shownMeanwhile)]).toEqual(["ss-toolbar ss-text-toolbar", "ss-generate-toolbar"]);
		});

		it("the mode and tool picked for the clip selected meanwhile stay", async () => {
			await mount();
			edit.selectClip(0, 0);
			edit.actions.run("toolbar.mode", { mode: "clip" });
			edit.actions.run("properties.tool", { tool: "clip-toolbars:timing" });

			restore(piece);

			const { picked, heldTool, mode } = edit.editorState.get();
			expect([picked, heldTool, mode]).toEqual([{ mode: "clip", tool: "clip-toolbars:timing" }, null, "clip"]);
		});
	});

	describe.each(["nothing", ...PIECES])("as the selected clip moves past its neighbour, with %s restored last", piece => {
		const SRC = "https://example.com/a.jpg";
		const OTHER: Clip = { asset: { type: "image", src: SRC, prompt: "Other" }, start: 2, length: 1 };
		let own: string;
		/** The clip at each place that a view was given, since this was emptied */
		let given: string[] = [];
		const give = (view: string, trackIndex: number, clipIndex: number) =>
			given.push(`${view}: ${edit.getClipId(trackIndex, clipIndex) === own ? "own" : "other"}`);
		const givenBy = async (act: () => Promise<unknown>): Promise<string[]> => {
			given = [];
			await act();
			return [...new Set(given)].sort();
		};

		const start = async (tier: LayoutTier, asset?: Clip["asset"]): Promise<void> => {
			const { moveTo } = GenerateToolbar.prototype;
			jest.spyOn(GenerateToolbar.prototype, "moveTo").mockImplementation(function record(this: GenerateToolbar, ...place) {
				give("prompt", ...place);
				moveTo.apply(this, place);
			});
			await mount(asset);
			await edit.addClip(0, OTHER);
			own = edit.getClipId(0, 0)!;
			edit.editorState.set({ tier });
			edit.use({
				name: "acme-tool",
				setup: ({ unstable_areas: areas }) =>
					areas.add("properties.tools", {
						id: "own",
						label: "Own",
						icon: "",
						mount: () => {},
						show: (...place) => give("tool", ...place),
						dispose: () => {}
					})
			});
			if (piece !== "nothing") restore(piece);
			edit.selectClip(0, 0);
		};

		it.each([
			["desktop", "in the clip mode", () => edit.actions.run("toolbar.mode", { mode: "clip" }), ["tool: own"]],
			["touch-wide", "on Prompt", () => {}, ["prompt: own"]],
			["touch-wide", "on a plugin's tool", () => edit.actions.run("properties.tool", { tool: "acme-tool:own" }), ["tool: own"]]
		] as const)("on %s %s, draws no other clip, nor as that is undone", async (tier, _, pick, drawn) => {
			await start(tier);
			pick();
			const moved = await givenBy(() => edit.moveClipById(own, 0, sec(5)));
			pick();
			const undone = await givenBy(() => edit.undo());

			expect([moved, undone]).toEqual([drawn, drawn]);
		});

		it.each(["desktop", "touch-wide"] as const)("on %s, draws no other clip as its offer ends or returns with the move", async tier => {
			await start(tier, { type: "image", src: SRC, prompt: "Own" });
			edit.actions.run("properties.tool", { tool: "acme-tool:own" });
			await edit.updateClip(0, 0, { asset: { type: "image", src: SRC, prompt: undefined } });
			const ended = await givenBy(() => edit.moveClipById(own, 0, sec(5)));
			await edit.updateClip(0, 1, { asset: { type: "image", src: SRC, prompt: "Own" } });
			const returned = await givenBy(() => edit.moveClipById(own, 0, sec(0)));

			expect([ended, returned]).toEqual([["tool: own"], ["tool: own"]]);
		});
	});

	describe("on a docked panel", () => {
		const TIMING = "clip-toolbars:timing";
		const tool = () => document.querySelector<HTMLElement>(".ss-properties-tool[aria-current]")?.dataset["tool"];
		let own: string;
		let timeline: Timeline | undefined;

		/** The clip still to generate selected, after Timing was picked on its neighbour */
		const start = async (matte?: Clip): Promise<void> => {
			await mount();
			const neighbour = { ...NEIGHBOUR, start: 4 };
			await edit.addTrack(1, { clips: [neighbour] });
			await edit.addClip(0, neighbour);
			if (matte) await edit.addClip(0, matte);
			own = edit.getClipId(0, 0)!;
			edit.editorState.set({ tier: "touch-wide" });
			edit.selectClips([edit.getClipId(0, edit.getEdit().timeline.tracks[0]!.clips.length - 1)!]);
			edit.actions.run("properties.tool", { tool: TIMING });
			edit.selectClips([own]);
		};
		/** Drags the clip along the timeline by its block */
		const drag = async (seconds: number): Promise<void> => {
			timeline = new Timeline(edit, document.body.appendChild(document.createElement("div")), { actionBar: "never" });
			await timeline.load();
			timeline.setZoom(100);
			// jsdom lays nothing out, and a drag aims at no row past the tracks' height
			Object.defineProperty(timeline.element.querySelector(".ss-timeline-tracks"), "clientHeight", { value: 200 });
			const at = (target: EventTarget, name: string, clientX: number) => {
				const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientX, clientY: 30, buttons: 1 });
				Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
				target.dispatchEvent(event);
			};
			at(timeline.element.querySelector(`[data-clip-id="${own}"]`)!, "pointerdown", 20);
			at(document, "pointermove", 40);
			const end = 20 + TIMELINE_PADDING + seconds * 100;
			at(document, "pointermove", end);
			at(document, "pointerup", end);
			await new Promise(resolve => {
				setTimeout(resolve);
			});
		};
		afterEach(() => {
			timeline?.dispose();
			timeline = undefined;
		});

		it.each<[string, () => Promise<unknown>, [number, number, number]]>([
			["past its neighbour", () => edit.moveClipById(own, 0, sec(6)), [0, 1, 6]],
			["short of its neighbour", () => edit.moveClipById(own, 0, sec(1)), [0, 0, 1]],
			["to another track", () => edit.moveClipById(own, 1, sec(6)), [1, 1, 6]],
			["to another track, at its index", () => edit.moveClipById(own, 1, sec(1)), [1, 0, 1]],
			["along the timeline, past its neighbour", () => drag(6), [0, 1, 6]],
			["along the timeline, short of its neighbour", () => drag(1), [0, 0, 1]]
		])("stays on Prompt, or on the tool picked for the clip, as the clip is moved %s", async (_, move, [trackIndex, clipIndex, at]) => {
			await start();
			const before = tool();
			await move();
			const moved = [tool(), edit.getClipPositionById(own), edit.getClipById(own)!.start];
			await edit.undo();
			const undone = tool();
			edit.actions.run("properties.tool", { tool: TIMING });
			await edit.redo();
			const picked = tool();
			await edit.undo();

			expect([before, moved, undone]).toEqual([PROMPT_TOOL, [PROMPT_TOOL, { trackIndex, clipIndex }, at], PROMPT_TOOL]);
			expect([picked, tool()]).toEqual([TIMING, TIMING]);
		});

		it.each<[string, () => Promise<unknown>]>([
			["moved", async () => edit.actions.run("clip.place", { clipId: own, start: 5 })],
			["trimmed", async () => edit.actions.run("clip.trim", { clipId: own, edge: "start" })]
		])("stays on Prompt, or on the tool picked for the clip, as the clip is %s with its matte", async (_, act) => {
			await start({ asset: { type: "luma", src: "https://example.com/matte.png" }, start: 0, length: 2 });
			edit.seek(1);
			const { length } = edit.getEdit().timeline.tracks[0]!.clips;
			await act();
			const acted = [tool(), edit.editorState.get().selection, edit.canUndo];
			await edit.undo();
			const undone = tool();
			edit.actions.run("properties.tool", { tool: TIMING });
			await edit.redo();
			const picked = tool();
			await edit.undo();

			expect([length, acted, undone]).toEqual([3, [PROMPT_TOOL, [own], true], PROMPT_TOOL]);
			expect([picked, tool()]).toEqual([TIMING, TIMING]);
		});

		it("goes back to Prompt when a click selects the clip again", async () => {
			await start();
			edit.actions.run("properties.tool", { tool: TIMING });
			await edit.moveClipById(own, 0, sec(5));
			const moved = tool();
			edit.selectClips([own]);

			expect([moved, tool()]).toEqual([TIMING, PROMPT_TOOL]);
		});
	});

	describe.each([
		["a bar held as a panel docks", "desktop", "touch-wide"],
		["a panel held as it goes", "touch-wide", "desktop"]
	] as const)("with text waiting in %s", (_where, from, to) => {
		const SRC = "https://example.com/a.jpg";
		const cleared: (typeof FIELDS)[number] = [
			"a prompt whose clip lost its own",
			{ type: "image", src: SRC, prompt: "Before" },
			FIELDS[0]![2],
			FIELDS[0]![3]
		];

		it.each([...FIELDS, cleared])("keeps %s with its clip as that moves", async (name, asset, mode, selector) => {
			await mount(asset);
			await edit.addClip(0, { asset, start: 2, length: 1 });
			const [own, other] = [edit.getClipId(0, 0)!, edit.getClipId(0, 1)!];
			const texts = () =>
				[own, other].map(id => {
					const { prompt, text } = edit.getResolvedClipById(id)!.asset as { prompt?: string; text?: string };
					return prompt ?? text;
				});
			edit.editorState.set({ tier: from });
			edit.selectClip(0, 0);
			edit.actions.run("toolbar.mode", { mode });
			if (from === "touch-wide") edit.actions.run("properties.tool", { tool: PROMPT_TOOL });
			const field = document.querySelector<HTMLTextAreaElement>(from === "desktop" ? selector : DOCKED_FIELD)!;
			field.focus();
			edit.editorState.set({ tier: to });
			// Leaves the move a pick to make, or an offer to end
			if (name === cleared[0]) await edit.updateClip(0, 0, { asset: { type: "image", src: SRC, prompt: undefined } });
			else edit.actions.run("toolbar.mode", { mode: "clip" });
			jest.useFakeTimers();

			type(field, "After");
			await edit.moveClipById(own, 0, sec(5));
			const kept = [document.activeElement === field, field.value ?? field.textContent];
			await jest.advanceTimersByTimeAsync(1000);
			const landed = texts();
			type(field, "Later");
			await jest.advanceTimersByTimeAsync(1000);

			expect([kept, landed, texts()]).toEqual([
				[true, "After"],
				["After", "Before"],
				["Later", "Before"]
			]);
		});
	});

	it.each(["before", "after"])("a kit's own Prompt and generate mode, installed %s ours, show only for a clip that can be generated", async when => {
		const view = { label: "Ask", icon: "", mount: () => {}, dispose: () => {} };
		const kit: StudioPlugin = {
			name: "acme-kit",
			setup: ({ unstable_areas: areas }) => {
				areas.replace("modes", "generate", { ...view, docked: false });
				areas.replace("properties.tools", "generation:prompt", view);
			}
		};
		await mount(undefined, made => when === "before" && made.use(kit));
		if (when === "after") edit.use(kit);
		await edit.addClip(0, NEIGHBOUR);
		const labels = (tier: LayoutTier, clip: number): (string | undefined)[] => {
			edit.editorState.set({ tier });
			edit.selectClip(0, clip);
			return [...document.querySelectorAll<HTMLElement>('.ss-properties-tool[data-tool="generation:prompt"]')].map(({ textContent }) =>
				textContent?.trim()
			);
		};
		const offered = (clip: number) => {
			const prompt = labels("touch-wide", clip);
			labels("desktop", clip);
			return [prompt, segments().includes("generate")];
		};

		expect([0, 1, 0].map(offered)).toEqual([
			[["Ask"], true],
			[[], false],
			[["Ask"], true]
		]);
	});

	it("keeps Prompt on a clip whose prompt is cleared in the docked panel until another is selected", async () => {
		await mount({ type: "image", src: "https://example.com/a.jpg", prompt: "A harbour at dusk" });
		await edit.addClip(0, NEIGHBOUR);
		edit.editorState.set({ tier: "touch-wide" });
		edit.selectClip(0, 0);
		const before = firstTool();

		await edit.updateClip(0, 0, { asset: { type: "image", src: "https://example.com/a.jpg", prompt: undefined } });
		const cleared = [words(), firstTool()];
		edit.selectClip(0, 1);
		edit.selectClip(0, 0);

		expect([before, cleared, firstTool()]).toEqual(["generation:prompt", [undefined, "generation:prompt"], "clip-toolbars:fit"]);
	});

	it("offers the generate mode once a clip given a prompt while selected starts to generate", async () => {
		await mount({ type: "image", src: "https://example.com/a.jpg" });
		edit.selectClip(0, 0);
		await edit.updateClip(0, 0, { asset: { type: "image", src: "https://example.com/a.jpg", prompt: "A harbour at dusk" } });
		const before = segments();

		edit.getInternalEvents().emit(EditEvent.ClipGenerationStarted, { clipId: edit.getClipId(0, 0)! });

		expect([before, segments()]).toEqual([
			["asset", "clip"],
			["asset", "clip", "generate"]
		]);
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
