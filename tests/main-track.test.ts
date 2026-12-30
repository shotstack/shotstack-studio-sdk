/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { ClipRules } from "@core/editing/clip-changes";
import type { Studio } from "@core/plugins";
import type { ClipUpdate, TransactionChange } from "@core/transactions";
import type { Clip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

/** Whether a file says how long it is. jsdom loads no media. */
let readable = true;
Object.defineProperties(HTMLVideoElement.prototype, {
	src: {
		set(this: HTMLVideoElement) {
			setTimeout(() => this.dispatchEvent(new Event(readable ? "loadedmetadata" : "error")));
		}
	},
	duration: { value: 10 }
});

const made =
	(type: string) =>
	(name: string, start: unknown, length: unknown, more: object = {}) =>
		({ asset: { type, src: `https://example.com/${name}.mp4` }, start, length, ...more }) as Clip;
const [image, video, luma, audio] = ["image", "video", "luma", "audio"].map(made);
const three = () => [image("a", 0, 2), image("b", 2, 3), image("c", 5, 1)];

describe("the main track", () => {
	let edit: Edit;
	let studio: Studio;

	async function open(rules: ClipRules, ...tracks: Clip[][]): Promise<void> {
		edit?.dispose();
		edit = new Edit(
			{
				timeline: { tracks: tracks.map(clips => ({ clips })) },
				merge: [
					{ find: "AT", replace: "5" },
					{ find: "FILM", replace: "film" },
					{ find: "WAY", replace: "zoom" }
				],
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			},
			{ allowEmpty: true }
		);
		edit.use({
			name: "acme-layout",
			setup: given => {
				studio = given;
				given.clips.setRules(rules);
			}
		});
		await edit.load();
	}
	const nameOf = ({ asset }: Clip) => /(\w+)\.mp4$/.exec((asset as { src: string }).src)![1];
	const names = () => studio.clips.tracks().map(track => track.map(nameOf));
	const all = () => studio.clips.tracks().flat();
	/** Where each clip starts, by name, with the word that says so if there is one */
	const starts = () =>
		Object.fromEntries(
			all().map(clip => {
				const { start } = studio.clips.template(clip.id!)!;
				return [nameOf(clip), typeof start === "string" ? `${clip.start} ${start}` : clip.start];
			})
		);
	const idOf = (name: string) => all().find(clip => nameOf(clip) === name)!.id!;
	const update = (name: string, change: object) => edit.updateClipById(idOf(name), change);

	afterEach(() => {
		edit.dispose();
		readable = true;
		jest.restoreAllMocks();
	});

	it("is the lowest track with a picture that counts, in the order it plays", async () => {
		const tracks = [[image("over", 0, 1)], [image("b", 2, 2), luma("m", 2, 1), image("a", 0, 2)], [image("logo", 0, 4)], [audio("song", 0, 4)]];
		const main = () => [studio.clips.mainTrack()!.index, studio.clips.mainTrack()!.clips.map(nameOf)];
		await open({ ignores: clip => nameOf(clip) === "logo" }, ...tracks);
		expect(main()).toEqual([1, ["a", "b"]]);

		const logged = jest.spyOn(console, "error").mockImplementation();
		await open({ ignores: () => JSON.parse("{") }, ...tracks);
		expect([main(), main(), logged.mock.calls.length]).toEqual([[2, ["logo"]], [2, ["logo"]], 1]);

		let asked = 0;
		const asksAgain = () => {
			asked += 1;
			return asked < 50_000 && studio.clips.mainTrack() !== null;
		};
		await open({ ignores: asksAgain }, three());
		expect([main(), asked < 50_000]).toEqual([[0, ["a", "b", "c"]], true]);

		await open({}, [audio("song", 0, 4)]);
		expect(studio.clips.mainTrack()).toBeNull();
	});

	it.each<[string, () => Promise<unknown>, object]>([
		["makes room for a longer clip", () => update("a", { length: 4 }), { a: 0, b: 4, c: 7 }],
		["fills the gap of one that goes", () => edit.deleteClip(0, 0), { b: 0, c: 3 }],
		["closes up as several go", () => edit.actions.run("clip.delete", { clipIds: [idOf("a"), idOf("b")] }), { c: 0 }],
		["puts a new clip in front of the one that starts there", () => edit.addClip(0, image("n", 2, 4)), { a: 0, n: 2, b: 6, c: 9 }],
		["takes a clip to where it's put", () => update("c", { start: 1 }), { a: 0, c: 2, b: 3 }],
		["puts one that's put at another's start before it", () => update("c", { start: 0 }), { c: 0, a: 1, b: 3 }],
		["keeps a clip's place as its start is trimmed", () => update("b", { start: 4, length: 1 }), { a: 0, b: 2, c: 3 }],
		['counts an "end" clip that isn\'t last for the second a render gives it', () => update("a", { length: "end" }), { a: 0, b: 1, c: 4 }]
	])("%s, as one undo step", async (_, change, expected) => {
		await open({ closed: true }, three());
		const before = edit.getEdit();
		await change();
		expect(starts()).toEqual(expected);
		await edit.undo();
		expect([edit.getEdit(), edit.canUndo]).toEqual([before, false]);
		await edit.redo();
		expect(starts()).toEqual(expected);
	});

	it("leaves a loaded edit as it is until the next change, and a word where it still fits", async () => {
		const gaps = [image("c", 9, 1), image("a", 1, 2), image("b", "{{ AT }}", 3), luma("m", 5, 3), image("d", "auto", 1)];
		await open({ closed: true }, gaps);
		const saved = edit.getEdit();
		expect([saved.timeline.tracks[0].clips, edit.canUndo]).toEqual([gaps, false]);
		await update("a", { opacity: 0.5 });
		expect(starts()).toEqual({ a: 0, b: 2, m: 2, d: 5, c: 6 });
		await edit.undo();
		expect(edit.getEdit()).toEqual(saved);

		await open({ closed: true }, [image("a", "auto", 4), image("b", "auto", 3), image("c", "auto", 1)]);
		await edit.addClip(0, image("n", 0, 1));
		expect(starts()).toEqual({ n: 0, a: 1, b: "5 auto", c: "8 auto" });

		await open({ closed: true }, [luma("m", 0, 1), image("a", 0, 2), image("b", "auto", 3)]);
		await update("a", { opacity: 0.5 });
		expect(starts()).toEqual({ a: 0, m: 0, b: 2 });
	});

	it("undoes to the starts that were saved, where those were rounded or a word", async () => {
		const length = 3.3333333;
		await open({ closed: true }, [image("a", 0, length), image("b", 3.333, length), image("c", 6.667, 1)]);
		const saved = edit.getEdit();
		await update("a", { length: 5 });
		await edit.undo();
		expect([edit.getEdit(), edit.canUndo]).toEqual([saved, false]);

		await open({ closed: true }, [image("a", 0, 5), image("b", "{{ AT }}", 1)]);
		await update("a", { length: 2 });
		edit.updateMergeFieldValueLive("AT", "6");
		await edit.undo();
		expect(starts()).toEqual({ a: 0, b: "6 {{ AT }}" });
	});

	it("takes along its mattes, and what starts over it while the rule says so", async () => {
		let carries = true;
		const over = [image("title", 3, 1), luma("wipe", 3, 0.5), image("tied", "alias://b", 1), image("late", 5.5, 1)];
		await open(
			{ closed: true, carries: () => carries },
			over,
			[image("a", 0, 2), image("b", 2, 3, { alias: "b" }), luma("m", 4, 1), image("c", 5, 1)],
			[audio("song", 3, 1)]
		);
		const before = starts();
		await update("a", { length: 4 });
		expect(starts()).toEqual({ title: 5, wipe: 5, tied: "4 alias://b", late: 7.5, a: 0, b: 4, m: 6, c: 7, song: 3 });
		await edit.undo();
		expect(starts()).toEqual(before);
		carries = false;
		await update("a", { length: 4 });
		expect(starts()).toMatchObject({ title: 3, wipe: 3, late: 5.5, b: 4, m: 6 });
		await edit.undo();
		carries = true;
		const change = edit.beginTransaction();
		change.update(idOf("title"), { start: 4 });
		change.update(idOf("a"), { length: 4 });
		await change.commit();
		expect(starts()).toMatchObject({ title: 4, late: 7.5, b: 4 });
	});

	it("goes by rules that are set on an edit that is open already", async () => {
		const carried = { closed: true, carries: () => true };
		await open(carried, [image("title", 3, 1)], three(), [image("logo", 0, 9)]);
		studio.clips.setRules({ ...carried, ignores: clip => nameOf(clip) === "logo" });
		await update("a", { length: 4 });
		expect(starts()).toEqual({ title: 5, a: 0, b: 4, c: 7, logo: 0 });
		await update("c", { start: 4 });
		expect(starts()).toMatchObject({ a: 0, c: 4, b: 5 });
	});

	it("shows the track closed up as a change is made, with no limit from the next clip", async () => {
		await open({ closed: true, carries: () => true }, [image("title", 3, 1)], [video("a", 0, 2), image("b", 2, 3), luma("m", 2, 1)]);
		const before = [edit.getEdit(), starts()];
		const closed = (by: number) => ({ title: 3 + by, a: 0, b: 2 + by, m: 2 + by });
		const slowing = studio.actions.live("clip.speed");
		[0.5, 0.25].forEach(speed => {
			slowing.show({ clipId: idOf("a"), speed });
			expect(starts()).toEqual(closed(2 / speed - 2));
		});
		slowing.cancel();
		expect([edit.getEdit(), starts()]).toEqual(before);
		slowing.show({ clipId: idOf("a"), speed: 0.5 });
		await slowing.commit();
		expect(starts()).toEqual(closed(2));
		await edit.undo();
		expect([edit.getEdit(), starts()]).toEqual(before);
	});

	it("closes up as a file that was put in is read late, and not for one that the edit came with", async () => {
		readable = false;
		await open({ closed: true }, [video("film", 0, "auto"), image("a", 3, 2)]);
		const [saved, heard] = [edit.getEdit(), jest.fn()];
		edit.events.on("edit:changed", heard);
		readable = true;
		await edit.files.length("https://example.com/film.mp4");
		expect([edit.getEdit(), heard.mock.calls]).toEqual([saved, []]);
		await update("a", { opacity: 0.5 });
		expect(starts()).toEqual({ film: 0, a: 10 });

		await open({ closed: true, carries: () => true }, [image("title", 3, 1)], three());
		readable = false;
		await edit.addClip(1, video("film", 0, "auto"));
		expect(starts()).toEqual({ title: 6, film: 0, a: 3, b: 5, c: 8 });
		readable = true;
		await edit.files.length("https://example.com/film.mp4");
		const late = { title: 13, film: 0, a: 10, b: 12, c: 15 };
		expect(starts()).toEqual(late);
		await edit.undo();
		expect([starts(), edit.canUndo]).toEqual([{ title: 3, a: 0, b: 2, c: 5 }, false]);
		await edit.redo();
		expect(starts()).toEqual(late);
	});

	it.each(["film", "{{ FILM }}"])("leaves what comes after a film that the edit came with and that can't be read, at %s", async name => {
		readable = false;
		const film = [image("p", 0, 2), video(name, 2, "auto"), image("n", "auto", 1), image("a", 10, 2), image("b", 12, 1)];
		await open({ closed: true, carries: () => true }, [image("title", 7, 1), image("next", 5, 1)], film);
		const saved = edit.getEdit().timeline.tracks;
		await update("b", { opacity: 0.5 });
		expect(edit.getEdit().timeline.tracks.map(({ clips }) => clips.map(({ start }) => start))).toEqual(
			saved.map(({ clips }) => clips.map(({ start }) => start))
		);
		await update("p", { length: 1 });
		expect(starts()).toEqual({ title: 6, next: 4, p: 0, film: 1, n: "4 auto", a: 9, b: 11 });
		await edit.deleteClip(1, 3);
		expect(starts()).toMatchObject({ film: 1, n: "4 auto", b: 9 });
	});

	it.each<[string, (change: TransactionChange) => ClipUpdate[]]>([
		["an intro", () => [{ id: idOf("a"), updates: { start: 0.5 } }]],
		["a clip held in place", () => [{ id: idOf("c"), updates: { start: 9, opacity: 0.5 } }]],
		[
			"starts on the half second",
			({ clips }) => clips.map(({ id, after }) => ({ id, updates: { start: Math.round((after!.clip.start as number) * 2) / 2 } }))
		]
	])("wins from a plugin that asks for %s", async (_, append) => {
		await open({ closed: true }, three());
		studio.actions.onTransaction({ append });
		expect((await update("a", { length: 4.2 })).status).toBe("success");
		expect(starts()).toEqual({ a: 0, b: 4.2, c: 7.2 });
		await edit.undo();
		expect([starts(), edit.canUndo]).toEqual([{ a: 0, b: 2, c: 5 }, false]);
	});

	it("takes the later answers of a plugin whose first one it takes back", async () => {
		await open({ closed: true }, three());
		const answers = [
			{ id: idOf("b"), updates: { start: 4.5 } },
			{ id: idOf("b"), updates: { opacity: 0.5 } },
			{ id: idOf("c"), updates: { opacity: 0.5 } }
		];
		studio.actions.onTransaction({ append: () => answers.splice(0, 1) });
		await update("a", { length: 4 });
		expect([starts(), all().map(({ opacity }) => opacity)]).toEqual([{ a: 0, b: 4, c: 7 }, [undefined, 0.5, 0.5]]);
		await edit.undo();
		expect([starts(), edit.canUndo]).toEqual([{ a: 0, b: 2, c: 5 }, false]);
	});

	it("shows plugins the track closed up, and closes up what they append", async () => {
		await open({ closed: true }, three());
		const seen = jest.fn();
		studio.actions.onTransaction({
			veto: ({ clips }) => seen(clips.map(({ after }) => after?.clip.start)),
			append: () => [{ id: idOf("b"), updates: { length: 1 } }]
		});
		await update("a", { length: 4 });
		expect([seen.mock.calls[0], starts()]).toEqual([[[0, 4, 7]], { a: 0, b: 4, c: 5 }]);
		await edit.undo();
		expect([starts(), edit.canUndo]).toEqual([{ a: 0, b: 2, c: 5 }, false]);
	});

	it("gives a transition to one cut or to all, as one undo step", async () => {
		await open({}, [
			image("a", 0, 2, { transition: { out: "fade" } }),
			image("b", 2.005, 3),
			luma("m", 2, 1),
			image("c", 5.005, 1),
			audio("song", 6.005, 1),
			image("d", 8, 1)
		]);
		const saved = edit.getEdit();
		const [first, ...others] = studio.clips.cuts();
		expect(first).toEqual({ before: idOf("a"), after: idOf("b"), at: 2.005, motion: { style: "fade" } });
		expect(others).toEqual([{ before: idOf("b"), after: idOf("c"), at: 5.005 }]);

		const moves = () => all().flatMap(({ transition }) => transition ?? []);
		await studio.actions.run("cut.set", { motion: { style: "slide", way: "up" } });
		expect(moves()).toEqual([{ out: "slideUp" }, { in: "slideUp", out: "slideUp" }, { in: "slideUp" }]);
		await studio.actions.run("cut.set", { cuts: [first], motion: null });
		expect(moves()).toEqual([{ out: "slideUp" }, { in: "slideUp" }]);
		await edit.undo();
		await edit.undo();
		expect([edit.getEdit(), edit.canUndo]).toEqual([saved, false]);

		const apart = { before: idOf("c"), after: idOf("d") };
		expect(studio.actions.can("cut.set", { cuts: [first, apart], motion: null })).toBe("These clips don't meet on the main track");
		await studio.actions.run("merge.bind", { clipId: idOf("c"), path: "transition.in", find: "WAY" });
		expect(studio.actions.can("cut.set", { motion: null })).toBe("Merge field: {{ WAY }}");
	});

	it("puts a clip in at the nearest cut, and at the start where there is none", async () => {
		const insertedAt = async (at: number, ...clips: Clip[]) => {
			await open({}, clips);
			expect(await studio.actions.run("clip.insert", { clips: [image("n", 9, 1)], at })).toBeUndefined();
			return starts()["n"];
		};
		const two = [image("a", 0, 4), image("b", 4, 2)];
		expect([await insertedAt(-1, ...two), await insertedAt(1, ...two), await insertedAt(3, ...two)]).toEqual([0, 0, 4]);
		expect([await insertedAt(5.5, ...two), await insertedAt(99, ...two), await insertedAt(5)]).toEqual([6, 6, 0]);
	});

	it("moves what follows to the right with the rule off, and keeps the other gaps", async () => {
		const row = [image("a", 0, 2), image("b", "auto", 1), image("c", 7, 1), luma("m", 7.5, 0.5), image("d", "auto", 1), image("e", "{{ AT }}", 1)];
		await open({}, row);
		const insert = (film: Clip) => studio.actions.run("clip.insert", { clips: [film, image("n", 0, 2)], at: 2 });
		expect(await insert(image("film", 0, 1))).toBe("A clip after this cut has its timing linked, so it can't make room");
		await edit.deleteClip(0, 5);
		const saved = edit.getEdit();

		expect(await insert(image("film", 0, "end"))).toBe('Give each clip a length in seconds, or "auto"');
		readable = false;
		expect(await insert(video("lost", 0, "auto"))).toMatch("https://example.com/lost.mp4 can't be read");
		expect(edit.getEdit()).toEqual(saved);
		readable = true;
		await insert(video("{{ FILM }}", 0, "auto"));
		expect(starts()).toEqual({ a: 0, film: 2, n: 12, b: "14 auto", c: 19, m: 19.5, d: "20 auto" });
		await edit.undo();
		expect(edit.getEdit()).toEqual(saved);
	});

	it("puts several clips in as one undo step, each with its id, also in a group", async () => {
		await open({ closed: true }, three());
		const insert = { action: "clip.insert", payload: { clips: [image("n", 0, 2), image("o", 0, 1)], at: 2.2, clipIds: ["new-1", "new-2"] } };
		await studio.actions.run(insert.action, insert.payload);
		expect([starts(), idOf("n"), idOf("o")]).toEqual([{ a: 0, n: 2, o: 4, b: 5, c: 8 }, "new-1", "new-2"]);
		expect(studio.actions.can(insert.action, insert.payload)).toBe("Another clip has the id new-1");
		expect(studio.actions.can(insert.action, { ...insert.payload, clipIds: ["new-3"] })).toBe("Give each clip an id of its own");
		expect(studio.actions.can(insert.action, { clips: [image("p", 0, "end")] })).toBe('Give each clip a length in seconds, or "auto"');
		await edit.undo();
		expect([starts(), edit.canUndo]).toEqual([{ a: 0, b: 2, c: 5 }, false]);

		await studio.actions.group([insert, { action: "clip.timing", payload: { clipId: "new-2", length: 3 } }]);
		expect(starts()).toEqual({ a: 0, n: 2, o: 4, b: 7, c: 10 });
		await edit.undo();
		expect([starts(), edit.canUndo]).toEqual([{ a: 0, b: 2, c: 5 }, false]);
	});

	it("closes up as the length of a clip that was put in arrives, and one undo takes back both", async () => {
		await open({ closed: true }, three());
		readable = false;
		await studio.actions.run("clip.insert", { clips: [video("film", 0, "auto"), image("n", 0, 1)], at: 0 });
		expect(starts()).toEqual({ film: 0, n: 3, a: 4, b: 6, c: 9 });
		readable = true;
		await edit.files.length("https://example.com/film.mp4");
		expect(starts()).toEqual({ film: 0, n: 10, a: 11, b: 13, c: 16 });
		await edit.undo();
		expect([starts(), edit.canUndo]).toEqual([{ a: 0, b: 2, c: 5 }, false]);
	});

	it("makes a main track where there is none, under all but the sounds", async () => {
		const clips = [image("n", 5, 2), image("o", 5, 1)];
		await open({ ignores: clip => nameOf(clip) === "logo" }, [image("logo", 0, 1)], [audio("song", 0, 9)]);
		await studio.actions.run("clip.insert", { clips });
		expect([names(), starts()]).toEqual([[["logo"], ["n", "o"], ["song"]], { logo: 0, n: 0, o: 2, song: 0 }]);
		await edit.undo();
		expect([names(), edit.canUndo]).toEqual([[["logo"], ["song"]], false]);

		await open({ closed: true });
		await studio.actions.run("clip.insert", { clips });
		expect([names(), starts()]).toEqual([[["n", "o"]], { n: 0, o: 2 }]);
	});

	it.each<[string, ClipRules, Clip[][], string[][]]>([
		["alone", {}, [[]], [["n", "o"]]],
		["alone, to be closed up", { closed: true }, [[]], [["n", "o"]]],
		[
			"between others",
			{ ignores: clip => nameOf(clip) === "logo" },
			[[image("logo", 0, 1)], [], [audio("song", 0, 9)]],
			[["logo"], ["n", "o"], ["song"]]
		]
	])("fills an empty track, %s", async (_, rules, tracks, filled) => {
		await open(rules, ...tracks);
		const before = names();
		await studio.actions.run("clip.insert", { clips: [image("n", 5, 2), image("o", 5, 1)] });
		expect([names(), starts()]).toMatchObject([filled, { n: 0, o: 2 }]);
		await edit.undo();
		expect([names(), edit.canUndo]).toEqual([before, false]);
	});

	it("puts a copy right after its original, and layers over the main track unless told otherwise, while it's closed", async () => {
		await open({ closed: true }, [image("over", 0, 1)], three());
		await studio.actions.run("clip.duplicate", { clipId: idOf("a"), newId: "copy" });
		const main = () => studio.clips.mainTrack()!.clips.map(({ id, start }) => [id, start]);
		expect(main()).toEqual([
			[idOf("a"), 0],
			["copy", 2],
			[idOf("b"), 4],
			[idOf("c"), 7]
		]);

		const back = { clipId: idOf("over"), to: "back" };
		expect(studio.actions.can("clip.layer", back)).toBe("This clip is already at the back");
		await studio.actions.run("clip.layer", { ...back, above: undefined });
		expect(main()).toHaveLength(4);
		studio.clips.setRules({});
		await studio.actions.run("clip.layer", back);
		expect(main()).toEqual([[idOf("over"), 0]]);
	});

	it.each<[string, () => Promise<unknown>, object]>([
		["the clip before it gets longer", () => update("a", { length: 8 }), { a: 0, b: 8, copy: 11, c: 14 }],
		["it goes", () => edit.deleteClipById(idOf("b")), { a: 0, copy: 2, c: 5 }]
	])("puts a copy where its original is, also as %s meanwhile", async (_, change, expected) => {
		await open({ closed: true }, three());
		await Promise.all([studio.actions.run("clip.duplicate", { clipId: idOf("b"), newId: "copy" }), change()]);
		expect(Object.fromEntries(all().map(clip => [clip.id === "copy" ? "copy" : nameOf(clip), clip.start]))).toEqual(expected);
	});

	it("layers what isn't over a closed main track as on any other", async () => {
		await open({ closed: true, ignores: clip => nameOf(clip) === "logo" }, [image("over", 0, 1)], three(), [image("logo", 0, 1)]);
		expect(await studio.actions.run("clip.layer", { clipId: idOf("logo"), to: "front" })).toBeUndefined();
		expect(names()).toEqual([["logo"], ["over"], ["a", "b", "c"]]);
	});
});
