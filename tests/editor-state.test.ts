/**
 * @jest-environment jsdom
 */
import { Canvas } from "@canvas/shotstack-canvas";
import type { EditorState } from "@core/editor-state";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginContext } from "@core/plugins";
import { sec } from "@core/timing/types";
import { LayoutTierObserver } from "@core/ui/layout-tier";
import { SelectionHandles } from "@core/ui/selection-handles";
import { UIController } from "@core/ui/ui-controller";
import * as pixi from "pixi.js";

import installFakeWebGL from "./helpers/fake-webgl";
import stubMatchMedia from "./helpers/match-media";
import contextOf from "./helpers/plugin-context";
import standInCanvas from "./helpers/stand-in-canvas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

describe("editor state", () => {
	let edit: Edit;
	let clipId: string;
	let otherId: string;

	beforeEach(async () => {
		const image = { asset: { type: "image" as const, src: "https://example.com/a.jpg" }, start: 0, length: 4 };
		edit = new Edit({
			timeline: { tracks: [{ clips: [image] }, { clips: [image] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
		otherId = edit.getClipId(1, 0)!;
	});

	afterEach(() => edit.dispose());

	function watch(): { state: PluginContext["unstable_state"]; heard: EditorState[] } {
		const heard: EditorState[] = [];
		let state!: PluginContext["unstable_state"];
		edit.use({
			name: "acme-watch",
			setup: context => {
				state = context.unstable_state;
				state.on(next => heard.push(next));
			}
		});
		return { state, heard };
	}

	it("gives plugins the playhead, and each change to it", () => {
		const { state, heard } = watch();

		edit.seek(2);
		edit.seek(2);
		edit.seek(3);

		expect([state.get().playhead, heard.map(({ playhead }) => playhead)]).toEqual([3, [2, 3]]);
	});

	it("gives plugins the selection, and each change to it", () => {
		const { state, heard } = watch();

		edit.selectClip(0, 0);
		const selected = state.get().selection;
		edit.clearSelection();

		expect([selected, heard.map(({ selection }) => selection)]).toEqual([[clipId], [[clipId], []]]);
	});

	it("keeps editor state out of the edit and its history", () => {
		watch();
		const before = edit.getEdit();

		edit.selectClip(0, 0);
		edit.seek(1);

		expect([edit.getEdit(), edit.canUndo]).toEqual([before, false]);
	});

	it("hands plugins state they can't change, and stops telling a removed plugin", () => {
		const { state, heard } = watch();
		edit.selectClip(0, 0);

		expect(() => (state.get().selection as string[]).push("other")).toThrow();
		edit.removePlugin("acme-watch");
		edit.seek(1);
		expect(heard).toHaveLength(1);
	});

	describe("with several clips selected", () => {
		let run: PluginContext["unstable_actions"]["run"];

		beforeEach(() => {
			edit.use({
				name: "acme-select",
				setup: ({ unstable_actions: actions }) => {
					({ run } = actions);
				}
			});
		});

		it("shows each on the timeline and canvas, with the toolbars on the clip selected last", async () => {
			const { state } = watch();
			const selected = jest.fn();
			edit.events.on(EditEvent.ClipSelected, selected);
			const handles = new SelectionHandles(edit, contextOf(edit));
			handles.mount(new pixi.Container(), { stage: new pixi.Container(), canvas: new EventTarget() } as unknown as pixi.Application);

			await run("selection.set", { clipIds: [otherId, clipId] });
			handles.draw();

			const outlines = (handles as unknown as { others: pixi.Container }).others.children.filter(outline => outline.visible);
			expect([state.get().selection, edit.isClipSelected(0, 0), edit.isClipSelected(1, 0)]).toEqual([[otherId, clipId], true, true]);
			expect([edit.getSelectedClipInfo()?.trackIndex, selected.mock.calls.map(([{ trackIndex }]) => trackIndex), outlines.length]).toEqual([
				0,
				[0],
				1
			]);
			handles.dispose();
		});

		it("selects one clip again when one is picked", async () => {
			const { state } = watch();
			await run("selection.set", { clipIds: [otherId, clipId] });

			edit.selectClip(1, 0);

			expect([state.get().selection, edit.isClipSelected(0, 0)]).toEqual([[otherId], false]);
		});

		it("clears the selection when a plugin selects nothing", async () => {
			const cleared = jest.fn();
			edit.events.on(EditEvent.SelectionCleared, cleared);
			edit.selectClip(0, 0);

			await run("selection.set", { clipIds: [] });

			expect([edit.getSelectedClipInfo(), cleared.mock.calls.length]).toEqual([null, 1]);
		});
	});

	describe("with our UI", () => {
		let run: PluginContext["unstable_actions"]["run"];
		let ui: UIController;

		beforeEach(() => {
			edit.use({
				name: "acme-pick",
				setup: ({ unstable_actions: actions }) => {
					({ run } = actions);
				}
			});
			ui = UIController.create(edit, standInCanvas(), { selectionHandles: false });
			ui.mount(document.body);
		});

		afterEach(() => ui.dispose());

		it("toolbar.mode switches the desktop bar", async () => {
			const { state } = watch();
			edit.selectClip(0, 0);
			const opened = state.get().mode;

			await run("toolbar.mode", { mode: "clip" });
			const switched = [state.get().mode, document.querySelector(".ss-clip-toolbar")?.classList.contains("visible")];
			edit.clearSelection();

			expect([opened, switched, state.get().mode, state.get().picked.mode]).toEqual(["asset", ["clip", true], null, "clip"]);
		});

		it("properties.tool picks the docked panel's tool", async () => {
			const { state } = watch();
			edit.areas.setLayout({ desktop: { properties: "right" } });
			edit.selectClip(0, 0);
			const opened = state.get().tool;

			await run("properties.tool", { tool: "clip-toolbars:timing" });
			const picked = state.get().tool;
			edit.selectClip(1, 0);

			expect([opened, picked, state.get().tool, state.get().picked.tool]).toEqual([
				"clip-toolbars:fit",
				"clip-toolbars:timing",
				"clip-toolbars:timing",
				"clip-toolbars:timing"
			]);
		});

		it("keeps tool null where no panel docks, as on desktop by default, while properties.tool still picks", async () => {
			const { state } = watch();
			edit.selectClip(0, 0);

			await run("properties.tool", { tool: "clip-toolbars:timing" });

			expect([state.get().tool, state.get().picked.tool]).toEqual([null, "clip-toolbars:timing"]);
		});

		it.each([
			["toolbar.mode", 'The mode is "asset", "clip", "generate" or a plugin mode\'s id', [undefined, {}, { mode: 7 }]],
			["properties.tool", "The tool is its id, or null for the clip's default", [undefined, {}, { tool: 7 }, { selection: true }]]
		])("%s refuses what names none, and the picks stay as they are", async (action, reason, payloads) => {
			const { state, heard } = watch();
			const { picked, heldTool } = state.get();
			const refused = payloads.map(payload => edit.actions.can(action, payload));
			const ran = await Promise.all(payloads.map(payload => run(action, payload)));

			expect([refused, ran]).toEqual([payloads.map(() => reason), payloads.map(() => false)]);
			expect([heard, state.get().picked, state.get().heldTool]).toEqual([[], picked, heldTool]);
		});

		it("a selection tool lasts until a clip is selected, the same one too, or the selection clears", async () => {
			const { state } = watch();
			const hold = async () => {
				await run("properties.tool", { tool: "clip-toolbars:timing", selection: true });
				return [state.get().tool, state.get().heldTool, state.get().picked.tool];
			};
			edit.areas.setLayout({ desktop: { properties: "right" } });
			edit.selectClip(0, 0);

			const held = await hold();
			edit.selectClip(0, 0);
			const reselected = [state.get().tool, state.get().heldTool];
			await hold();
			edit.clearSelection();

			expect([held, reselected, state.get().heldTool]).toEqual([
				["clip-toolbars:timing", "clip-toolbars:timing", null],
				["clip-toolbars:fit", null],
				null
			]);
		});
	});

	describe("with our UI on a phone", () => {
		let observer: LayoutTierObserver;
		let ui: UIController;

		beforeEach(() => {
			stubMatchMedia(media => media === "(pointer: coarse)");
			document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
			const root = document.querySelector<HTMLDivElement>("[data-shotstack-studio]")!;
			root.getBoundingClientRect = () => ({ width: 390, height: 700 }) as DOMRect;
			observer = new LayoutTierObserver(root, root);
			// Stands in for the canvas, which publishes its tier observer's tier and orientation
			edit.editorState.set({ tier: observer.tier, orientation: observer.orientation });
			ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => observer }), { selectionHandles: false });
		});

		afterEach(() => {
			ui.dispose();
			observer.dispose();
			document.body.innerHTML = "";
		});

		it("keeps the tool a double tap holds as its clip moves, until the clip is selected again", async () => {
			const shown = () => document.querySelector<HTMLElement>(".ss-properties-tool[aria-current]")?.dataset["tool"];
			edit.selectClip(0, 0);
			await edit.actions.run("properties.tool", { tool: "clip-toolbars:timing" });
			edit.actions.gesture("doubleTap", { clipId });
			const held = shown();

			await edit.moveClipById(clipId, 0, sec(1));
			const moved = shown();
			edit.selectClip(0, 0);

			expect([held, moved, shown()]).toEqual(["clip-toolbars:fit", "clip-toolbars:fit", "clip-toolbars:timing"]);
		});
	});

	describe("with a canvas", () => {
		let landscape: boolean;

		beforeAll(() => installFakeWebGL());

		beforeEach(() => {
			landscape = false;
			stubMatchMedia(media => media === "(orientation: landscape)" && landscape);
			document.body.innerHTML = `<div data-shotstack-studio></div>`;
		});

		it("orientation follows the screen", async () => {
			const { state } = watch();
			const canvas = new Canvas(edit);
			await canvas.load();
			canvas.application.stop();
			const turn = (to: boolean): EditorState["orientation"] => {
				landscape = to;
				window.dispatchEvent(new Event("resize"));
				return state.get().orientation;
			};

			const loaded = state.get().orientation;
			const turned = [turn(true), turn(false)];
			canvas.dispose();

			expect([loaded, ...turned, state.get().orientation]).toEqual(["portrait", "landscape", "portrait", "landscape"]);
		});

		// Some WebViews shrink the layout viewport for the keyboard, which leaves the width alone and can turn a portrait phone landscape
		it("holds the orientation while a field has focus, and follows once it loses it", async () => {
			const { state } = watch();
			const canvas = new Canvas(edit);
			await canvas.load();
			canvas.application.stop();
			const field = document.body.appendChild(document.createElement("input"));
			field.focus();

			landscape = true;
			window.dispatchEvent(new Event("resize"));
			const typing = state.get().orientation;
			field.blur();
			const left = state.get().orientation;
			canvas.dispose();

			expect([typing, left]).toEqual(["portrait", "landscape"]);
		});
	});
});
