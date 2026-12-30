/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import type { Clip, VideoAsset } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const FILM = "https://example.com/film.mp4";
const LOST = "https://example.com/lost.mp4";

// jsdom loads no media: the film lasts 10 seconds, and any other file can't be read
Object.defineProperties(HTMLVideoElement.prototype, {
	src: {
		set(this: HTMLVideoElement, src: string) {
			setTimeout(() => this.dispatchEvent(new Event(src.startsWith(FILM) ? "loadedmetadata" : "error")));
		}
	},
	duration: { value: 10 }
});

const film = (start: Clip["start"], length: Clip["length"], more: Partial<VideoAsset> & { alias?: string } = {}): Clip => {
	const { alias, ...asset } = more;
	return { asset: { type: "video", src: FILM, ...asset }, start, length, ...(alias && { alias }) } as Clip;
};
const image = { asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 2 } as Clip;

describe("clip timing actions", () => {
	let edit: Edit;
	let studio: Studio;
	let actions: Studio["actions"];
	/** The first clip */
	let clipId: string;

	async function open(...tracks: Clip[][]): Promise<void> {
		edit?.dispose();
		edit = new Edit({ timeline: { tracks: tracks.map(clips => ({ clips })) }, output: { size: { width: 1920, height: 1080 }, format: "mp4" } });
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
		edit.use({
			name: "acme-trim",
			setup: given => {
				studio = given;
				actions = given.actions;
			}
		});
	}
	/** What the edit keeps of a clip's timing */
	const saved = (track = 0, index = 0) => {
		const { asset, start, length } = edit.getEdit().timeline.tracks[track].clips[index];
		const { trim, speed } = asset as VideoAsset;
		return { start, length, trim, speed };
	};
	/** Runs an action on the first clip, then undoes it */
	const after = async (name: string, payload: object) => {
		const refused = await actions.run(name, { clipId, ...payload });
		const { length, trim, speed } = saved();
		await edit.undo();
		return refused ?? { length, trim, speed };
	};

	beforeEach(() => {
		jest.spyOn(console, "warn").mockImplementation(); // No video loads here
	});
	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("trims a clip at each end and slips it, within its file", async () => {
		await open([film(1, 4, { trim: 2 })]);
		const trim = (edge: "start" | "end", by: number) => after("clip.trim", { edge, by });

		expect(await trim("start", 1)).toEqual({ length: 3, trim: 3 });
		expect(await trim("start", -9)).toEqual({ length: 6, trim: 0 });
		expect(await trim("start", 9)).toEqual({ length: 0.1, trim: 5.9 });
		expect(await trim("end", 9)).toEqual({ length: 8, trim: 2 });
		expect(await trim("end", -9)).toEqual({ length: 0.1, trim: 2 });
		expect(await after("clip.slip", { by: 9 })).toEqual({ length: 4, trim: 6 });
		expect(await after("clip.slip", { by: -9 })).toEqual({ length: 4, trim: 0 });

		// The second begins from what the first one left
		await Promise.all([actions.run("clip.slip", { clipId, by: 1 }), actions.run("clip.speed", { clipId, speed: 2 })]);
		expect(saved()).toEqual({ start: 1, length: 2, trim: 1.5, speed: 2 });
	});

	it("plays the same part at another speed, up to the next clip that stays where it is", async () => {
		await open([film(0, 2, { trim: 1 }), film(3, 2)]);
		expect(await after("clip.speed", { speed: 2 })).toEqual({ length: 1, trim: 0.5, speed: 2 });
		expect(await after("clip.speed", { length: 2.5 })).toEqual({ length: 2.5, trim: 1.25, speed: 0.8 });
		expect(await after("clip.speed", { speed: 0.5 })).toEqual({ length: 3, trim: 2, speed: 0.5 });
		expect(await after("clip.speed", { speed: 11 })).toBe("asset.speed can't take this value: Too big: expected number to be <=10");

		await open([film(0.1, 0.2), film(0.3, 1)]);
		expect(await after("clip.speed", { speed: 0.5 })).toEqual({ length: 0.2, speed: 0.5 });

		// A clip that plays over the next one isn't cut short when it slows down
		await open([film(0, 4), film(3, 2), film(12, 2)]);
		expect(await after("clip.speed", { speed: 0.5 })).toEqual({ length: 8, speed: 0.5 });
		expect(await after("clip.speed", { speed: 0.1 })).toEqual({ length: 12, speed: 0.1 });

		// A next clip that follows by itself moves along
		await open([film(0, 2), film("auto", 2), film("auto", 2)]);
		await actions.run("clip.speed", { clipId, speed: 0.5 });
		expect([saved(), studio.clips.tracks()[0].map(({ start }) => start)]).toEqual([{ start: 0, length: 4, speed: 0.5 }, [0, 4, 6]]);
	});

	it("keeps a length that is a word until the action sets another", async () => {
		await open([film(0, "auto", { trim: 2 })], [film(0, "end")], [film(0, "alias://voice")], [film(0, 6, { alias: "voice" })]);
		const [auto, end, alias] = [0, 1, 2].map(track => edit.getClipId(track, 0));
		await edit.whenSettled();
		await actions.run("clip.timing", { clipIds: [auto, end], length: 8 });
		await actions.run("clip.slip", { clipId: alias, by: 1 });
		await actions.run("clip.trim", { clipId: auto, edge: "start", by: 1 });
		await actions.run("clip.speed", { clipId: end, speed: 2 });
		expect([0, 1, 2].map(track => saved(track))).toEqual([
			{ start: 0, length: "auto", trim: 3 },
			{ start: 0, length: "end", speed: 2 },
			{ start: 0, length: "alias://voice", trim: 1 }
		]);

		await actions.run("clip.slip", { clipId: auto, by: -1 });
		await actions.run("clip.trim", { clipId: end, edge: "end", by: -2 });
		await actions.run("clip.speed", { clipId: alias, speed: 2 });
		expect([0, 1, 2].map(track => saved(track).length)).toEqual([7, 5, 3]);

		await open([film(0, "auto"), film(10, 2)]);
		expect(await after("clip.speed", { speed: 0.5 })).toEqual({ length: 10, speed: 0.5 });
	});

	it("gives several clips one length, as far as their files last", async () => {
		await open([film(0, 2, { trim: 1 })], [image]);
		const clipIds = [clipId, edit.getClipId(1, 0)!];
		await actions.run("clip.timing", { clipIds, length: 12 });
		expect([saved(0).length, saved(1).length]).toEqual([9, 12]);

		const timing = actions.live("clip.timing");
		[3, 20].forEach(length => timing.show({ clipId, length }));
		await timing.commit();
		timing.show({ clipIds, length: 4 });
		await timing.commit();
		expect([saved(0).length, saved(1).length]).toEqual([4, 4]);
		await edit.undo();
		expect([saved(0).length, saved(1).length]).toEqual([9, 12]);
	});

	it("counts a file's length from when it is read, and goes no further than the part in use until then", async () => {
		await open([film(0, 4, { trim: 2, speed: 2 })], [film(0, 4, { src: LOST, trim: 2 })]);
		const lost = edit.getClipId(1, 0)!;
		const { describe: describeClip } = studio.clips;
		const trimming = actions.live("clip.trim");
		const pull = () => trimming.show({ clipId, edge: "end", by: 8 });
		pull();
		const before = [saved().length, describeClip(clipId)];
		await new Promise(resolve => {
			setTimeout(resolve, 10);
		});
		pull();
		expect([before, saved().length]).toEqual([[4, { file: { trim: 2, speed: 2 } }], 3]);
		expect(describeClip(clipId)).toEqual({ file: { trim: 2, speed: 2, lasts: 10, room: 3 } });
		trimming.cancel();

		await actions.run("clip.trim", { clipId: lost, edge: "end", by: 5 });
		await actions.run("clip.slip", { clipId: lost, by: 5 });
		expect(saved(1)).toEqual({ start: 0, length: 4, trim: 2 });
		await actions.run("clip.trim", { clipId: lost, edge: "start", by: 1 });
		expect([saved(1), describeClip(lost)]).toEqual([{ start: 0, length: 3, trim: 3 }, { file: { trim: 3, speed: 1 } }]);
	});

	it("refuses what can't be trimmed, and a plugin's refusal of `clip.trim` covers both ways to trim", async () => {
		await open([film(0, 4, { speed: [{ from: 1, to: 2, start: 0, length: 4 }] })], [image]);
		const imageId = edit.getClipId(1, 0)!;
		const by = { edge: "end", by: -1 };
		const changing = [await after("clip.trim", by), await after("clip.slip", { by: 1 }), await after("clip.speed", { speed: 2 })];
		expect(changing).toEqual(Array(3).fill("This clip's speed changes as it plays"));
		expect(actions.can("clip.trim", { clipId: imageId, ...by })).toBe("Only a video or a sound can be trimmed");
		expect(actions.can("clip.speed", { clipId: imageId })).toBe("This image clip has no speed");
		expect([studio.clips.describe(clipId), studio.clips.describe(imageId), studio.clips.describe("none")]).toEqual([
			{ file: { trim: 0 } },
			{ file: null },
			null
		]);

		await open([film(0, 4)]);
		expect(actions.can("clip.trim", { clipId, ...by, time: 2 })).toBe("Trim by some seconds or to a time, not both");
		expect(["clip.trim", "clip.slip", "clip.speed"].map(name => actions.can(name, { clipId, edge: "end", by: undefined }))).toEqual(
			Array(3).fill(undefined)
		);
		edit.use({ name: "acme-lock", setup: given => given.actions.wrap("clip.trim", next => ({ ...next, can: () => "Locked" })) });
		expect([await after("clip.trim", by), await after("clip.trim", { edge: "end", time: 2 })]).toEqual(["Locked", "Locked"]);

		// Only once the file is read is there room to slip
		await open([film(0, 4, { trim: "{{ TRIM }}" as never })]);
		await actions.run("merge.set", { find: "TRIM", replace: "1" });
		expect(await after("clip.slip", { by: 1 })).toBe("Merge field: {{ TRIM }}");
	});
});
