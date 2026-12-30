import { Edit } from "@core/edit-session";
import type { Milliseconds } from "@core/timing/types";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
// Captions wait for their fonts for good, as drawing them needs a browser
jest.mock("@shotstack/shotstack-canvas", () => ({
	...jest.requireActual("./helpers/idle-text-engine"),
	FontRegistry: { getSharedInstance: () => new Promise(() => {}) }
}));

// Pixi reports the plain text that stands in for captions as deprecated
pixi.deprecation.quiet = true;

const speech = (more: object = {}) => ({ asset: { type: "audio", src: "https://example.com/a.mp3" }, start: 1, length: 4, ...more }) as Clip;
const image = { asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 10 } as Clip;

const template = (clips: Clip[]) => ({
	timeline: { tracks: clips.map(clip => ({ clips: [clip] })) },
	output: { size: { width: 1920, height: 1080 }, format: "mp4" as const }
});

let edit: Edit;
let now: number;

async function open(...clips: Clip[]): Promise<string[]> {
	edit = new Edit(template(clips));
	await edit.load();
	return clips.map((_, track) => edit.getClipId(track, 0)!);
}

beforeEach(() => {
	now = 0;
	jest.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
});

/** Plays on for this long, one frame at the end of it */
function play(seconds: number, of = edit): void {
	now += seconds * 1000;
	of.update(0, 0 as Milliseconds);
}

const tracks = () => edit.getEdit().timeline.tracks.map(({ clips }) => clips);
const srcs = () => tracks().map(([clip]) => (clip.asset as { src: string }).src);
const times = () => tracks().map((_, track) => [edit.getResolvedClip(track, 0)!.start, edit.getResolvedClip(track, 0)!.length]);

describe("caption.add", () => {
	it("captions start, last and undo with their clip", async () => {
		const [id] = await open(speech({ alias: "said" }));
		const look = { font: { family: "Work Sans", color: "#ffd84d" }, animation: { style: "pop" as const } };

		expect(edit.actions.can("caption.add", { clipId: id, newId: id })).toBe(`Another clip has the id ${id}`);
		expect(await edit.actions.run("caption.add", { clipId: id, look, newId: "words" })).toBeUndefined();
		expect(edit.getClipId(0, 0)).toBe("words");

		expect(tracks()[0]).toEqual([
			{
				asset: {
					type: "rich-caption",
					src: "alias://said",
					font: { family: "Work Sans", color: "#ffd84d", size: 68 },
					animation: { style: "pop" },
					align: { horizontal: "center", vertical: "middle" }
				},
				start: "alias://said",
				length: "alias://said",
				width: 1536,
				height: 259,
				position: "bottom",
				offset: { x: 0, y: 0.05 }
			}
		]);
		await edit.actions.run("clip.timing", { clipId: id, start: 2, length: 3 });
		expect(times()).toEqual([
			[2, 3],
			[2, 3]
		]);

		await edit.undo();
		await edit.undo();
		expect(tracks()).toEqual([[speech({ alias: "said" })]]);
	});

	it("a clip without an alias gets one in the same step", async () => {
		const [id] = await open(speech());

		await edit.actions.run("caption.add", { clipId: id });
		const { alias } = tracks()[1][0] as Clip & { alias: string };
		expect(srcs()[0]).toBe(`alias://${alias}`);
		await edit.undo();
		expect(tracks()).toEqual([[speech()]]);
		await edit.redo();

		// A second lot is allowed, by the same name
		await edit.actions.run("caption.add", { clipId: id });
		expect(srcs()).toEqual([`alias://${alias}`, `alias://${alias}`, "https://example.com/a.mp3"]);
	});

	it("captions of a sound that runs to the end last as long as it", async () => {
		const follower = { ...image, start: 8, length: "alias://said" } as unknown as Clip;
		const after = { ...image, start: "auto", length: 1 } as unknown as Clip;
		const toEnd = speech({ length: "end", alias: "said" });
		const [id, picture] = await open(toEnd, image, { ...image, length: "end" } as unknown as Clip);
		await edit.addTrack(3, { clips: [follower, after] });
		await edit.actions.run("caption.add", { clipId: id });
		const shown = () =>
			tracks().map((clips, track) => clips.map((_, clip) => edit.getPlayerClip(track, clip)!).map(p => [p.getStart(), p.getLength()]));

		expect(shown()).toEqual([
			[[1, 9]],
			[[1, 9]],
			[[0, 10]],
			[[0, 10]],
			[
				[8, 9],
				[9, 1]
			]
		]);
		// Where the video ends and an "auto" start come out the same when a track is retimed
		edit.propagateTimingChanges(4, 0);
		expect(shown()[3]).toEqual([[0, 10]]);
		expect(shown()[4]).toEqual([
			[8, 9],
			[9, 1]
		]);
		await edit.actions.run("clip.timing", { clipId: picture, length: 12 });
		expect(shown().slice(0, 2)).toEqual([[[1, 11]], [[1, 11]]]);
	});

	it("says why it can't", async () => {
		const [sound, picture] = await open(speech(), image);

		expect(edit.actions.can("caption.add", { clipId: sound })).toBeUndefined();
		expect(edit.actions.can("caption.add", { clipId: picture })).toBe("Only what has sound can have captions");
		expect(await edit.actions.run("caption.add", { clipId: "gone" })).toBe("This clip isn't in the edit");
		expect(await edit.actions.run("caption.add", { clipId: sound, look: { font: { color: "red" } } })).toContain("asset.font.color");
		expect(tracks()).toEqual([[speech()], [image]]);
	});
});

describe("playback.range", () => {
	const run = (from: number, to: number) => edit.actions.run("playback.range", { from, to });
	const at = () => [edit.isPlaying, edit.playbackTime];

	it("puts the playhead back, past the end too", async () => {
		await open(image);
		edit.seek(7);

		expect(await run(2, 4)).toBeUndefined();
		expect(at()).toEqual([true, 2]);
		play(1);
		expect(at()).toEqual([true, 3]);
		play(1.5);
		expect(at()).toEqual([false, 7]);

		await run(8, 60);
		play(1);
		// Takes its place, and keeps the playhead of the first
		await run(9, 60);
		play(5);
		expect(at()).toEqual([false, 7]);
		expect(await run(4, 4)).toBe("Choose a start before the end");
		expect(at()).toEqual([false, 7]);
	});

	it("pausing before the end leaves it where it is, as a seek and a load do", async () => {
		await open(image);
		const playOn = () => {
			edit.play();
			play(3);
		};

		await run(2, 4);
		play(1);
		edit.pause();
		expect(at()).toEqual([false, 3]);
		playOn();
		expect(at()).toEqual([true, 6]);

		await run(2, 4);
		edit.seek(5);
		expect(at()).toEqual([false, 5]);

		await run(2, 4);
		await edit.load();
		playOn();
		expect(at()).toEqual([true, 5]);

		await run(2, 4);
		await edit.loadEdit(template([speech({ length: 9 })]));
		playOn();
		expect(at()).toEqual([true, 5]);

		await run(2, 4);
		const other = new Edit(template([image]));
		await other.load();
		other.play();
		play(5, other);
		expect([other.isPlaying, other.playbackTime, edit.playbackTime]).toEqual([true, 5, 2]);
		other.dispose();

		edit.dispose();
		await edit.load();
		playOn();
		expect(at()[0]).toBe(true);
		expect(edit.playbackTime).toBeGreaterThan(4);
	});
});
