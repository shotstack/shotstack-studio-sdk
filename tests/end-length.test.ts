import { Edit } from "@core/edit-session";
import type { Seconds } from "@core/timing/types";
import type { Clip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const image = { type: "image", src: "https://example.com/a.jpg" };
type Timing = [start: number | "auto", length: number | "end"];
let edit: Edit;

const load = async (config: ConstructorParameters<typeof Edit>[0]): Promise<Edit> => {
	const loaded = new Edit(config);
	await loaded.load();
	return loaded;
};
const open = async (...tracks: Timing[][]) => {
	const clips = (timings: Timing[]) => timings.map(([start, length]) => ({ asset: image, start, length }));
	edit = await load({
		timeline: { tracks: tracks.map(timings => ({ clips: clips(timings) as Clip[] })) },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
};
/** Where each clip plays, as [start, length], and how long the edit is */
const timing = (of: Edit) => ({
	clips: of.getTracks().map(track => track.map(player => [player.getStart(), player.getLength()])),
	total: of.totalDuration
});
/** The same for the edit's JSON, loaded again */
const reloaded = async () => {
	const again = await load(edit.getEdit());
	const seen = timing(again);
	again.dispose();
	return seen;
};
const setLength = (trackIndex: number, clipIndex: number, length: number | "end") =>
	edit.actions.run("clip.timing", { clipId: edit.getClipId(trackIndex, clipIndex)!, length: length as Seconds | "end" });
const drag = (trackIndex: number, clipIndex: number) => {
	const gesture = edit.beginTransaction();
	gesture.update(edit.getClipId(trackIndex, clipIndex)!, { opacity: 0.5 });
	return gesture.commit();
};

afterEach(() => edit.dispose());

describe('an "end" clip plays as a fresh load has it', () => {
	const FOLLOWED: Timing[][] = [
		[
			[0, 3],
			["auto", "end"],
			["auto", 2],
			["auto", 2]
		],
		[[0, 5]]
	];
	const LONG = { asset: image, start: 0, length: 14 } as Clip;
	const OVERLAPPED: Timing[][] = [
		[
			[0, 5],
			[2, "end"],
			["auto", 2]
		],
		[[0, 9]]
	];

	it.each<[string, Timing[][], () => unknown]>([
		["a clip before it is shorter", FOLLOWED, () => setLength(0, 0, 1)],
		["a clip before it is longer", FOLLOWED, () => setLength(0, 0, 8)],
		["the last clip is shorter", FOLLOWED, () => setLength(0, 3, 1)],
		["the longest clip is longer", FOLLOWED, () => setLength(1, 0, 20)],
		["a clip after it is dragged", FOLLOWED, () => drag(0, 2)],
		["a clip before it becomes another", FOLLOWED, () => setLength(0, 0, "end")],
		["a clip it overlaps is shorter", OVERLAPPED, () => setLength(0, 0, 4)],
		["a clip after one it overlaps is dragged", OVERLAPPED, () => drag(0, 2)],
		["all the others end before it starts", [[[6, "end"]], [[0, 9]]], () => setLength(1, 0, 5)],
		["it is the only clip", [[[0, 4]]], () => setLength(0, 0, "end")],
		[
			"a track added since is no longer the longest",
			[[[0, "end"]], [[0, 8]]],
			async () => [await edit.addTrack(0, { clips: [LONG] }), await setLength(0, 0, 1)]
		]
	])("once %s, and after undo and redo", async (_, tracks, act) => {
		await open(...tracks);
		const step = async (run: () => unknown) => {
			await run();
			return { seen: timing(edit), fresh: await reloaded() };
		};
		const undo = () => edit.undo();
		const redo = () => edit.redo();
		const steps = [await step(act), await step(undo), await step(redo), await step(undo), await step(redo)];

		expect(steps.map(({ seen }) => seen)).toEqual(steps.map(({ fresh }) => fresh));
	});
});
