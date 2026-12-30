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
/** A matte, from a still or from a video */
const matte = (start: number, length: number, name = "still.jpg"): Clip =>
	({ asset: { type: "luma", src: `https://example.com/${name}` }, start, length }) as Clip;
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
	/** Start, length and trim of each clip on the first track */
	const row = () =>
		edit.getEdit().timeline.tracks[0].clips.map(({ asset, start, length }) => {
			const { trim } = asset as VideoAsset;
			return trim === undefined ? [start, length] : [start, length, trim];
		});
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
		await open([film(0, 2, { trim: 2, speed: 2 })], [film(0, 4, { src: LOST, trim: 2 })]);
		const lost = edit.getClipId(1, 0)!;
		const describeClip = (id: string) => studio.clips.describe(id)?.file;
		const trimming = actions.live("clip.trim");
		const pull = () => trimming.show({ clipId, edge: "end", by: 8 });
		pull();
		const before = [saved().length, describeClip(clipId)];
		await new Promise(resolve => {
			setTimeout(resolve, 10);
		});
		pull();
		expect([before, saved().length]).toEqual([[2, { trim: 2, speed: 2 }], 3]);
		expect(describeClip(clipId)).toEqual({ trim: 2, speed: 2, lasts: 10, room: 3 });
		trimming.cancel();

		await actions.run("clip.trim", { clipId: lost, edge: "end", by: 5 });
		await actions.run("clip.slip", { clipId: lost, by: 5 });
		expect(saved(1)).toEqual({ start: 0, length: 4, trim: 2 });
		await actions.run("clip.trim", { clipId: lost, edge: "start", by: 1 });
		expect([saved(1), describeClip(lost)]).toEqual([
			{ start: 0, length: 3, trim: 3 },
			{ trim: 3, speed: 1 }
		]);
	});

	it("refuses what can't be trimmed, and a plugin's refusal of `clip.trim` covers both ways to trim", async () => {
		await open([film(0, 4, { speed: [{ from: 1, to: 2, start: 0, length: 4 }] })], [image]);
		const imageId = edit.getClipId(1, 0)!;
		const by = { edge: "end", by: -1 };
		const changing = [await after("clip.trim", by), await after("clip.slip", { by: 1 }), await after("clip.speed", { speed: 2 })];
		expect(changing).toEqual(Array(3).fill("This clip's speed changes as it plays"));
		expect(actions.can("clip.trim", { clipId: imageId, ...by })).toBe("Only a video or a sound can be trimmed");
		expect(actions.can("clip.speed", { clipId: imageId })).toBe("This image clip has no speed");
		expect([studio.clips.describe(clipId)?.file, studio.clips.describe(imageId), studio.clips.describe("none")]).toEqual([
			{ trim: 0 },
			{ file: null, sound: null },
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

	it("reads the file before it works out a speed, and leaves an edit that closed meanwhile alone", async () => {
		const unread = async (more: Partial<VideoAsset> = {}, length: Clip["length"] = 4) => {
			// A load reads the file of an "auto" clip itself
			await open([film(0, 4, more)]);
			if (length !== 4) await actions.run("clip.timing", { clipId, length });
			expect([saved().length, edit.files.knownLength(FILM)]).toEqual([length, undefined]);
		};
		await unread({}, "auto");
		expect(await after("clip.speed", { speed: 2 })).toEqual({ length: 5, speed: 2 });
		await unread({}, "auto");
		expect(await after("clip.speed", { length: 5 })).toEqual({ length: 5, speed: 2 });
		await unread({ trim: 2 });
		await Promise.all([actions.run("clip.slip", { clipId, by: 1 }), actions.run("clip.speed", { clipId, speed: 2 })]);
		expect(saved()).toEqual({ start: 0, length: 2, trim: 1.5, speed: 2 });

		// The clip still lasts as long as it did with the file before
		await open([film(0, "auto", { src: LOST })], [film(0, 1)]);
		await edit.files.length(FILM);
		await actions.run("clip.set", { clipId, path: "asset.src", value: FILM });
		expect(await after("clip.speed", { speed: 2 })).toEqual({ length: 5, speed: 2 });

		await unread();
		const changed = jest.fn();
		edit.events.on("edit:changed", changed);
		const running = actions.run("clip.slip", { clipId, by: 1 });
		edit.dispose();
		expect([await running, saved().trim, changed.mock.calls]).toEqual(["The edit has closed", undefined, []]);
	});

	it("plays the whole part in the length asked for, as far as the next clip lets it", async () => {
		await open([film(0, 2, { trim: 1 }), film(4, 2)]);
		expect(await after("clip.speed", { length: 8 })).toEqual({ length: 4, trim: 2, speed: 0.5 });
		expect(await after("clip.speed", { length: -1 })).toEqual({ length: 0.2, trim: 0.1, speed: 10 });
		// There and back, to the last digit
		await actions.run("clip.speed", { clipId, speed: 3 });
		await actions.run("clip.speed", { clipId, speed: 1 });
		expect(saved()).toEqual({ start: 0, length: 2, trim: 1 });

		await open([film(0, "end")], [film(0, 8)]);
		await actions.run("clip.speed", { clipId, length: 4 });
		expect(saved()).toEqual({ start: 0, length: 4, speed: 2 });
	});

	it("takes nothing from a clip that is past a limit already but what was asked", async () => {
		await open([film(0, 12, { trim: 2 })], [film(0, 0.05, { trim: 1 })], [film(0, 4, { speed: 0 })]);
		const [short, paused] = [1, 2].map(track => edit.getClipId(track, 0));
		expect(await after("clip.trim", { edge: "end", by: -0.5 })).toEqual({ length: 11.5, trim: 2 });
		expect(await after("clip.trim", { edge: "end", by: 1 })).toBe("Nothing changed");
		expect(await after("clip.slip", { by: 1 })).toBe("Nothing changed");
		expect(await after("clip.slip", { by: -1 })).toEqual({ length: 12, trim: 1 });
		expect(await actions.run("clip.trim", { clipId: short, edge: "start", by: 0.01 })).toBe("Nothing changed");

		await actions.run("clip.trim", { clipId: paused, edge: "end", by: 20 });
		expect([saved(2).length, studio.clips.describe(paused!)?.file]).toEqual([24, { trim: 0, speed: 0, lasts: 10 }]);

		const timing = actions.live("clip.timing");
		timing.show({ clipId, length: 0 });
		expect(saved().length).toBe(0.1);
		timing.cancel();
		await actions.run("clip.timing", { clipIds: [clipId, short], length: 0 });
		expect([saved().length, saved(1).length]).toEqual([0.1, 0.1]);
	});

	it("takes a clip's mattes along with its length", async () => {
		// One over the whole clip, a wipe at each end, and a clip that follows the last of them
		await open([film(1, 4, { trim: 2 }), matte(1, 4, "matte.mp4"), matte(1, 0.5), matte(4.5, 0.5), film("auto", 2)]);
		const before = row();
		const rows = async (name: string, payload: object) => {
			await actions.run(name, { clipId, ...payload });
			const changed = row();
			await edit.undo();
			expect(row()).toEqual(before);
			return changed;
		};
		const [wipeIn, next] = [
			[1, 0.5],
			["auto", 2]
		];
		expect(await rows("clip.trim", { edge: "end", by: -1 })).toEqual([[1, 3, 2], [1, 3], wipeIn, [3.5, 0.5], next]);
		const cut = [[1, 3, 3], [1, 3, 1], wipeIn, [3.5, 0.5], next];
		expect(await rows("clip.trim", { edge: "start", by: 1 })).toEqual(cut);
		expect(await rows("clip.speed", { speed: 0.5 })).toEqual([[1, 8, 4], [1, 8], wipeIn, [8.5, 0.5], next]);
		expect(await rows("clip.timing", { clipIds: [clipId], length: 6 })).toEqual([[1, 6, 2], [1, 6], wipeIn, [6.5, 0.5], next]);
		expect(await rows("clip.slip", { by: 1 })).toEqual([[1, 4, 3], ...before.slice(1)]);

		const trimming = actions.live("clip.trim");
		[2, 1].forEach(by => trimming.show({ clipId, edge: "start", by }));
		expect(row()).toEqual(cut);
		trimming.show({ clipId, edge: "start", by: 0 });
		expect(row()).toEqual(before);
		trimming.show({ clipId, edge: "start", by: 1 });
		await trimming.commit();
		expect(row()).toEqual(cut);
		await edit.undo();
		expect(row()).toEqual(before);
	});

	it("leaves another change that shows out of its own", async () => {
		await open([film(0, 8)]);
		const trim = (edge: "start" | "end", by: number) => actions.run("clip.trim", { clipId, edge, by });
		const trimming = actions.live("clip.trim");
		trimming.show({ clipId, edge: "end", by: -1 });
		await trim("start", 1);
		trimming.cancel();
		expect(saved()).toEqual({ start: 0, length: 7, trim: 1 });
		await edit.undo();

		await Promise.all([1, 2, 3].map(() => trim("end", -1)));
		expect(saved().length).toBe(5);
	});

	it("begins from the changes that are committed and wait their turn, and from no others", async () => {
		const trim = (edge: "start" | "end", by: number) => actions.run("clip.trim", { clipId, edge, by });
		/** What is left of an 8 s clip once changes begun behind another in the queue have landed, and once each is undone */
		const behind = async (change: () => Array<Promise<unknown>>, undos: number) => {
			await open([film(0, 8)]);
			await edit.files.length(FILM);
			await Promise.all([edit.changesMade(), ...change()]);
			const { length, trim: skipped, speed } = saved();
			await Array.from({ length: undos }).reduce<Promise<unknown>>(before => before.then(() => edit.undo()), Promise.resolve());
			expect([saved(), edit.canUndo]).toEqual([{ start: 0, length: 8 }, false]);
			return [length, skipped, speed];
		};
		const live = (name: "clip.speed" | "clip.timing" | "clip.trim", payload: object) => {
			const changing = actions.live(name);
			changing.show({ clipId, ...payload } as never);
			return changing;
		};

		expect(await behind(() => [live("clip.speed", { speed: 2 }).commit(), trim("end", -1)], 2)).toEqual([3, undefined, 2]);
		const byHand = (length: number) => {
			const transaction = actions.beginTransaction();
			transaction.update(clipId, { length: length as never });
			return transaction.commit();
		};
		expect(await behind(() => [byHand(7), trim("end", -1)], 2)).toEqual([6, undefined, undefined]);
		// Back to what it was before the one that waits
		expect(await behind(() => [byHand(7), byHand(8)], 2)).toEqual([8, undefined, undefined]);
		const shorter = () => live("clip.trim", { edge: "end", by: -1 }).commit();
		expect(await behind(() => [shorter(), shorter()], 2)).toEqual([6, undefined, undefined]);

		// The one begun first is committed last
		const crossed = () => {
			const [last, first] = [6, 5].map(length => live("clip.timing", { length }));
			return [first.commit(), last.commit(), trim("end", -1)];
		};
		expect(await behind(crossed, 3)).toEqual([5, undefined, undefined]);

		// Two that are open meanwhile in the same field, one begun before the runs and one between them
		const beside = () => {
			const showing = [live("clip.trim", { edge: "end", by: -4 })];
			const first = trim("start", 1);
			showing.push(live("clip.trim", { edge: "end", by: -5 }));
			const runs = [first, trim("start", 1)];
			return [...runs, Promise.all(runs).then(() => showing.forEach(trimming => trimming.cancel()))];
		};
		expect(await behind(beside, 2)).toEqual([6, 2, undefined]);
	});

	it("refuses a clip's change where its matte can't follow", async () => {
		await open([film(0, 4), { ...matte(0, 4), length: "{{ LENGTH }}" as never }]);
		await actions.run("merge.set", { find: "LENGTH", replace: "4" });
		const before = row();
		const refusal = "Merge field: {{ LENGTH }}";
		expect(actions.can("clip.speed", { clipId, speed: 0.5 })).toBe(refusal);
		expect(await actions.run("clip.speed", { clipId, speed: 0.5 })).toBe(refusal);
		const trimming = actions.live("clip.trim");
		trimming.show({ clipId, edge: "end", by: -1 });
		expect([row(), await trimming.commit()]).toEqual([before, refusal]);
		expect(await actions.run("clip.slip", { clipId, by: 1 })).toBeUndefined();
		// Nor when the matte is one of the clips
		const both = { clipIds: [clipId, edit.getClipId(0, 1)!], length: 2 };
		expect(await actions.run("clip.timing", both)).toBe(refusal);
		expect(actions.can("clip.timing", { ...both, length: undefined })).toBeUndefined();
	});

	it("sets one clip's length as `live` does, unless its start is given too", async () => {
		await open([film(0, 4, { trim: 2 }), matte(0, 4)]);
		const set = async (timing: object) => {
			const refused = await actions.run("clip.timing", { clipId, ...timing });
			const changed = row();
			if (refused === undefined) await edit.undo();
			return refused ?? changed;
		};
		expect(await set({ length: 3 })).toEqual([
			[0, 3, 2],
			[0, 3]
		]);
		expect(await set({ length: 12 })).toEqual([
			[0, 8, 2],
			[0, 8]
		]);
		expect(await set({ start: 0, length: 12 })).toEqual([
			[0, 12, 2],
			[0, 4]
		]);
		expect(await set({ length: "auto" })).toEqual([
			[0, "auto", 2],
			[0, 4]
		]);

		// A matte that is one of the clips takes the length as well, and doesn't follow
		await open([film(0, 4), matte(3.5, 0.5)]);
		await actions.run("clip.timing", { clipIds: [edit.getClipId(0, 1)!, clipId], length: 2 });
		expect(row()).toEqual([
			[0, 2],
			[3.5, 2]
		]);
	});
});
