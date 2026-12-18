/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { EditorState } from "@core/editor-state";
import { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";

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

	beforeEach(async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 4 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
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
});
