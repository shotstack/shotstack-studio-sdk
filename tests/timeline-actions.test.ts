/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import type { PluginActions } from "@core/plugins";
import type { Clip } from "@schemas";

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
		loadTracker: new (jest.requireActual("@core/events/asset-load-tracker").AssetLoadTracker)()
	}))
}));

jest.mock("@core/luma-mask-controller", () => ({
	LumaMaskController: jest.fn().mockImplementation(() => ({
		initialize: jest.fn(),
		update: jest.fn(),
		dispose: jest.fn(),
		cleanupForPlayer: jest.fn(),
		getActiveMaskCount: jest.fn().mockReturnValue(0)
	}))
}));

const url = (name: string) => `https://example.com/${name}.jpg`;
const image = (name: string, start: number | "auto", length: number) => ({ asset: { type: "image", src: url(name) }, start, length }) as Clip;
const matte = (name: string, start: number, length: number) => ({ asset: { type: "luma", src: url(name) }, start, length }) as Clip;

let edit: Edit;
let actions: PluginActions;

/** Track 0 holds a clip under a matte, track 1 two short clips, the second following the first, and track 2 a clip whose matte starts before it */
async function mount(): Promise<void> {
	edit = new Edit({
		timeline: {
			tracks: [
				{ clips: [image("a", 0, 2), matte("m", 0, 2)] },
				{ clips: [image("b", 0, 1), image("c", "auto", 1)] },
				{ clips: [image("d", 0.5, 2), matte("n", 0, 2)] }
			]
		},
		output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 30 }
	});
	await edit.load();
	// A matte takes its clip's timing on load
	await edit.updateClip(2, 1, { start: 0 });
	({ unstable_actions: actions } = edit.use({ name: "acme-timeline", setup: context => context }));
}

afterEach(() => edit.dispose());

/** Each track's clips as [asset name, start, length], in time order */
const timing = () =>
	edit
		.getResolvedEdit()
		.timeline.tracks.map(track =>
			track.clips
				.map(({ asset, start, length }): [string, number, number] => [(asset as { src: string }).src.replace(/.*\/|\.jpg/g, ""), start, length])
				.sort(([name, start], [otherName, otherStart]) => start - otherStart || name.localeCompare(otherName))
		);
const id = (trackIndex: number, clipIndex: number) => edit.getClipId(trackIndex, clipIndex)!;

describe("clip.place", () => {
	it("puts a clip and its matte at a start on another track, as one undo step", async () => {
		await mount();
		const before = timing();
		await actions.run("clip.place", { clipId: id(0, 0), start: 3, trackIndex: 1 });
		const placed = timing();
		await edit.undo();

		expect([placed, timing()]).toEqual([
			[
				[
					["b", 0, 1],
					["c", 1, 1],
					["a", 3, 2],
					["m", 3, 2]
				],
				before[2]
			],
			before
		]);
	});

	it("keeps the clip's track when none is given, and moves its matte by the same distance", async () => {
		await mount();
		await actions.run("clip.place", { clipId: id(2, 0), start: 1 });

		expect(timing()[2]).toEqual([
			["n", 0.5, 2],
			["d", 1, 2]
		]);
	});

	it("takes a clip back to 0", async () => {
		await mount();
		await actions.run("clip.place", { clipId: id(0, 0), start: 2.5 });
		const later = timing()[0];
		await actions.run("clip.place", { clipId: id(0, 0), start: 0 });

		expect([later, timing()[0]]).toEqual([
			[
				["a", 2.5, 2],
				["m", 2.5, 2]
			],
			[
				["a", 0, 2],
				["m", 0, 2]
			]
		]);
	});

	it.each([
		["a clip that is gone", () => ({ clipId: "gone", start: 1 }), "No clip with id gone"],
		["a start that follows another clip", () => ({ clipId: id(1, 1), start: 4 }), "This clip's timing is linked, so it can't be moved"],
		["a place another clip holds", () => ({ clipId: id(1, 0), start: 0.5, trackIndex: 0 }), "There's no room to move this clip"],
		["a start before 0", () => ({ clipId: id(0, 0), start: -1 }), "This clip can't start before 0"],
		["a start that isn't a number", () => ({ clipId: id(0, 0), start: NaN }), "Not a start"],
		["a start that takes its matte before 0", () => ({ clipId: id(2, 0), start: 0.25 }), "This clip can't start before 0"],
		["a track that isn't there", () => ({ clipId: id(0, 0), start: 1, trackIndex: 3 }), "No track at index 3"]
	])("refuses %s, and leaves the edit alone", async (_, payload, reason) => {
		await mount();
		const before = timing();
		const refusal = actions.can("clip.place", payload());

		expect([refusal, await actions.run("clip.place", payload()), timing()]).toEqual([reason, false, before]);
	});
});

describe("clip.split", () => {
	it("splits a clip and its matte at a time, as one undo step", async () => {
		await mount();
		await actions.run("clip.split", { clipId: id(0, 0), time: 0.5 });
		const split = timing()[0];
		await edit.undo();

		expect([split, timing()[0]]).toEqual([
			[
				["a", 0, 0.5],
				["m", 0, 0.5],
				["a", 0.5, 1.5],
				["m", 0.5, 1.5]
			],
			[
				["a", 0, 2],
				["m", 0, 2]
			]
		]);
	});

	it("splits at the playhead when no time is given", async () => {
		await mount();
		edit.seek(0.25);
		await actions.run("clip.split", { clipId: id(1, 0) });

		expect(timing()[1]).toEqual([
			["b", 0, 0.25],
			["b", 0.25, 0.75],
			["c", 1, 1]
		]);
	});

	it.each([
		["a time outside the clip", () => ({ clipId: id(1, 0), time: 1.5 }), "Move the playhead inside the clip"],
		["a clip that is gone", () => ({ clipId: "gone", time: 1 }), "No clip with id gone"]
	])("refuses %s", async (_, payload, reason) => {
		await mount();

		expect(actions.can("clip.split", payload())).toBe(reason);
	});
});

describe("clip.trim", () => {
	it("trims a clip and its matte to a time, as one undo step each", async () => {
		await mount();
		await actions.run("clip.trim", { clipId: id(0, 0), edge: "end", time: 1.5 });
		const end = timing()[0];
		await actions.run("clip.trim", { clipId: id(0, 0), edge: "start", time: 0.5 });
		const start = timing()[0];
		await edit.undo();

		expect([end, start, timing()[0]]).toEqual([
			[
				["a", 0, 1.5],
				["m", 0, 1.5]
			],
			[
				["a", 0.5, 1],
				["m", 0.5, 1]
			],
			end
		]);
	});

	it("trims to the playhead when no time is given", async () => {
		await mount();
		edit.seek(0.75);
		await actions.run("clip.trim", { clipId: id(1, 0), edge: "end" });

		expect(timing()[1][0]).toEqual(["b", 0, 0.75]);
	});

	it.each([
		["a time outside the clip", () => ({ clipId: id(1, 0), edge: "start", time: 1.5 }), "Move the playhead inside the clip"],
		["a clip that is gone", () => ({ clipId: "gone", edge: "end", time: 1 }), "No clip with id gone"]
	])("refuses %s", async (_, payload, reason) => {
		await mount();

		expect(actions.can("clip.trim", payload())).toBe(reason);
	});
});

describe("clip.stepFrame", () => {
	it("moves a clip and its matte a frame, as one undo step", async () => {
		await mount();
		const before = timing();
		await actions.run("clip.stepFrame", { clipId: id(0, 0), direction: 1 });
		const stepped = timing()[0];
		await edit.undo();

		expect([stepped, timing()]).toEqual([
			[
				["a", 0.033333, 2],
				["m", 0.033333, 2]
			],
			before
		]);
	});

	it.each([
		["a step back from the start", () => ({ clipId: id(0, 0), direction: -1 }), "This clip is already at the start"],
		["a clip that is gone", () => ({ clipId: "gone", direction: 1 }), "No clip with id gone"]
	])("refuses %s", async (_, payload, reason) => {
		await mount();

		expect(actions.can("clip.stepFrame", payload())).toBe(reason);
	});
});

describe("clip.stepTrack", () => {
	it("moves a clip and its matte to the next track, as one undo step", async () => {
		await mount();
		const clipId = id(0, 0);
		await actions.run("clip.place", { clipId, start: 3 });
		const before = timing();
		await actions.run("clip.stepTrack", { clipId, direction: 1 });
		// The track it leaves empty goes
		const stepped = timing()[0];
		await edit.undo();

		expect([stepped, timing()]).toEqual([
			[
				["b", 0, 1],
				["c", 1, 1],
				["a", 3, 2],
				["m", 3, 2]
			],
			before
		]);
	});

	it.each([
		["a step up from the top track", () => ({ clipId: id(0, 0), direction: -1 }), "This clip is already on the top track"],
		["a track with no room", () => ({ clipId: id(0, 0), direction: 1 }), "There's no room to move this clip"],
		["a clip that is gone", () => ({ clipId: "gone", direction: 1 }), "No clip with id gone"]
	])("refuses %s", async (_, payload, reason) => {
		await mount();

		expect(actions.can("clip.stepTrack", payload())).toBe(reason);
	});
});

describe("clip.duplicate", () => {
	it("copies a clip to straight after its end, leaving its matte", async () => {
		await mount();
		await actions.run("clip.duplicate", { clipId: id(0, 0) });

		expect(timing()[0]).toEqual([
			["a", 0, 2],
			["m", 0, 2],
			["a", 2, 2]
		]);
	});

	it("refuses a clip that is gone", async () => {
		await mount();

		expect(actions.can("clip.duplicate", { clipId: "gone" })).toBe("No clip with id gone");
	});
});
