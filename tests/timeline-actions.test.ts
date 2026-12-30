/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { StudioActions } from "@core/plugins";
import type { Clip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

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
let actions: StudioActions;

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
	({ actions } = edit.use({ name: "acme-timeline", setup: context => context }));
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

		expect([refusal, await actions.run("clip.place", payload()), timing()]).toEqual([reason, reason, before]);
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

describe("several clips at once", () => {
	it("deletes all that are selected, and their mattes, as one undo step", async () => {
		await mount();
		const before = timing();
		edit.selectClips([id(0, 0), id(0, 1), id(1, 0), id(2, 0)]);
		await actions.run("selection.delete");

		expect([timing(), edit.editorState.get().selection]).toEqual([[[["c", 0, 1]]], []]);
		await edit.undo();
		expect(timing()).toEqual(before);
	});

	it("deletes none when one is locked, or when no clip would be left", async () => {
		await mount();
		const before = timing();
		// The first one's matte would go too
		const all = { clipIds: [id(0, 0), id(1, 0), id(1, 1), id(2, 0), id(2, 1)] };
		const none = "Can't delete every clip on the timeline";
		expect([actions.can("clip.delete", all), await actions.run("clip.delete", all)]).toEqual([none, none]);

		const locked = id(1, 1);
		actions.wrap<{ clipId?: string }>("clip.delete", action => ({
			...action,
			can: payload => (payload.clipId === locked ? "This clip is locked" : action.can?.(payload))
		}));
		const both = { clipIds: [id(0, 0), locked] };
		expect([actions.can("clip.delete", both), await actions.run("clip.delete", both)]).toEqual(Array(2).fill("This clip is locked"));
		expect(timing()).toEqual(before);
	});

	it("splits those under the time, as one undo step, and is refused where none is", async () => {
		await mount();
		const before = timing();
		const clipIds = [id(0, 0), id(0, 1), id(1, 0), id(1, 1)];
		await actions.run("clip.split", { clipIds, time: 0.5 });

		expect(timing().map(track => track.map(clip => clip.join(" ")))).toEqual([
			["a 0 0.5", "m 0 0.5", "a 0.5 1.5", "m 0.5 1.5"],
			["b 0 0.5", "b 0.5 0.5", "c 1 1"],
			["n 0 2", "d 0.5 2"]
		]);
		await edit.undo();
		expect(timing()).toEqual(before);
		expect(actions.can("clip.split", { clipIds, time: 5 })).toBe("Move the playhead over one of these clips");
	});

	it("leaves the clips that can't be split, and says why where none can", async () => {
		await mount();
		// The third track's clip gives another its start
		await edit.updateClip(2, 0, { alias: "said" });
		await edit.addClip(3, image("e", "alias://said" as "auto", 1));
		actions.wrap<{ clipId?: string }>("clip.split", action => ({
			...action,
			can: payload => (payload.clipId === id(0, 0) ? "This clip is locked" : action.can?.(payload))
		}));
		const before = timing();
		await actions.run("clip.split", { clipIds: [id(0, 0), id(1, 0), id(2, 0)], time: 0.8 });

		expect(timing()).toEqual([
			before[0],
			[
				["b", 0, 0.8],
				["b", 0.8, expect.closeTo(0.2)],
				["c", 1, 1]
			],
			before[2],
			before[3]
		]);
		const kept = { clipIds: [id(1, 2), id(2, 0), id(0, 0)], time: 0.8 };
		const reason = "Another clip is linked to this one";
		expect([actions.can("clip.split", kept), await actions.run("clip.split", kept)]).toEqual([reason, reason]);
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

describe("clip.layer", () => {
	const names = () => timing().map(track => track.map(([name]) => name).join(" "));
	const load = async (...tracks: Clip[][]) => {
		await edit.loadEdit({ timeline: { tracks: tracks.map(clips => ({ clips })) }, output: { size: { width: 1920, height: 1080 }, format: "mp4" } });
	};

	it.each([
		["forward, over the next track that shows with it", () => id(2, 0), "forward", ["a m", "n d", "b c"]],
		["to the front", () => id(2, 0), "front", ["n d", "a m", "b c"]],
		["backward", () => id(0, 0), "backward", ["b c", "a m", "n d"]],
		["to the back", () => id(0, 0), "back", ["b c", "n d", "a m"]],
		["to the front by its matte", () => id(2, 1), "front", ["n d", "a m", "b c"]]
	])("takes a clip and its matte %s, as one undo step", async (_, clip, to, layers) => {
		await mount();
		const [clipId, before] = [clip(), timing()];
		await actions.run("clip.layer", { clipId, to });
		const after = [names(), edit.getClipById(clipId) !== null, timing().flat().sort()];
		await edit.undo();
		const undone = timing();
		await edit.redo();

		expect([after, undone, names()]).toEqual([[layers, true, before.flat().sort()], before, layers]);
	});

	it("joins the track beside when it has room", async () => {
		await mount();
		await load([image("later", 3, 1)], [image("over", 0, 2)], [image("under", 0, 2)]);
		await actions.run("clip.layer", { clipId: id(2, 0), to: "forward" });

		expect(names()).toEqual(["under later", "over"]);
	});

	it("gives a clip under another on its own track a track of its own", async () => {
		await mount();
		await load([image("long", 0, 4), image("later", 1, 1)]);
		await actions.run("clip.layer", { clipId: id(0, 0), to: "forward" });

		expect(names()).toEqual(["long", "later"]);
	});

	it.each([
		["a clip with nothing over it", () => ({ clipId: id(0, 0), to: "forward" }), "This clip is already at the front"],
		["a clip with nothing under it", () => ({ clipId: id(2, 0), to: "back" }), "This clip is already at the back"],
		["a start that follows another clip", () => ({ clipId: id(1, 1), to: "front" }), "This clip's timing is linked, so it can't be moved"],
		[
			"a clip that the next one follows",
			() => ({ clipId: id(1, 0), to: "front" }),
			"The next clip starts when this one ends, so it can't change track"
		],
		["a direction it doesn't know", () => ({ clipId: id(0, 0), to: "up" }), 'Give to as "forward", "backward", "front" or "back"'],
		["a clip that is gone", () => ({ clipId: "gone", to: "front" }), "No clip with id gone"]
	])("refuses %s, and leaves the edit alone", async (_, payload, reason) => {
		await mount();
		const before = timing();
		const refusal = actions.can("clip.layer", payload());

		expect([refusal, await actions.run("clip.layer", payload()), timing()]).toEqual([reason, reason, before]);
	});

	it.each([
		["back, under the clips over it", 0, "back"],
		["backward, though that track has room", 4, "backward"]
	])("keeps a clip over a given track as it goes %s", async (_, start, to) => {
		await mount();
		await load([image("a", start, 3)], [image("b", start, 3)], [image("main", 0, 3)]);
		const before = timing();
		await actions.run("clip.layer", { clipId: id(0, 0), to, above: 2 });
		const after = names();
		await edit.undo();

		expect([after, timing()]).toEqual([["b", "a", "main"], before]);
	});

	it.each([
		["only the given track's clips are under it", 1, 2, "This clip is already at the back"],
		["the clip is on the given track", 2, 2, "This clip isn't over the track at index 2"],
		["there is no such track", 0, -1, "No track at index -1"]
	])("refuses when %s", async (_, trackIndex, above, reason) => {
		await mount();
		await load([image("a", 0, 3)], [image("b", 0, 3)], [image("main", 0, 3)]);

		expect(actions.can("clip.layer", { clipId: id(trackIndex, 0), to: "backward", above })).toBe(reason);
	});

	it("leaves sound out: it has no layer, and nothing is over it or under it", async () => {
		await mount();
		await load([image("top", 0, 2)], [{ asset: { type: "audio", src: "https://example.com/song.mp3" }, start: 0, length: 2 }]);

		expect([actions.can("clip.layer", { clipId: id(1, 0), to: "front" }), actions.can("clip.layer", { clipId: id(0, 0), to: "back" })]).toEqual([
			"Only what shows has a layer",
			"This clip is already at the back"
		]);
	});
});
