/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { EditorState } from "@core/editor-state";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginContext } from "@core/plugins";
import { SelectionHandles } from "@core/ui/selection-handles";
import * as pixi from "pixi.js";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// Every image loads as a blank texture, so the edit needs no network.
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
			const handles = new SelectionHandles(edit);
			handles.mount(new pixi.Container(), { stage: new pixi.Container(), canvas: new EventTarget() } as unknown as pixi.Application);

			await run("selection.set", { clipIds: [otherId, clipId] });
			handles.update(0, 0);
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
});
