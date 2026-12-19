import { Edit, type Transaction } from "@core/edit-session";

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

describe("a plugin's transaction", () => {
	let edit: Edit;
	let clipId: string;
	const opacity = () => edit.getEdit().timeline.tracks[0].clips[0].opacity;
	const begin = () => edit.use<() => Transaction>({ name: "acme-drag", setup: ({ unstable_beginTransaction }) => unstable_beginTransaction })();

	beforeEach(async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 2 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 30 }
		});
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
	});

	afterEach(() => edit.dispose());

	it("previews a drag as it arrives and settles it as one undo step", async () => {
		const drag = begin();
		[0.8, 0.6, 0.4].forEach(value => drag.update(clipId, { opacity: value }));
		const previewed = opacity();
		await drag.commit();
		const settled = opacity();
		await edit.undo();

		expect([previewed, settled, opacity()]).toEqual([0.4, 0.4, undefined]);
	});

	it("puts the clip back when its plugin goes mid-drag", () => {
		const drag = begin();
		drag.update(clipId, { opacity: 0.4 });
		edit.removePlugin("acme-drag");

		expect([opacity(), drag.update(clipId, { opacity: 0.2 }), opacity()]).toEqual([undefined, false, undefined]);
	});

	it("changes nothing once its plugin has gone", () => {
		const later = edit.use<() => Transaction>({ name: "acme-drag", setup: ({ unstable_beginTransaction }) => unstable_beginTransaction });
		edit.removePlugin("acme-drag");

		expect([later().update(clipId, { opacity: 0.4 }), opacity()]).toEqual([false, undefined]);
	});
});
