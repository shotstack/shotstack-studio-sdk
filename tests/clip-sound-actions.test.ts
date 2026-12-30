/**
 * @jest-environment jsdom
 */
import { TrimClipEndCommand } from "@core/commands/trim-clip-end-command";
import { Edit } from "@core/edit-session";
import { type Volume, faded, fades, refaded } from "@core/editing/fades";
import type { Studio } from "@core/plugins";
import { sec } from "@core/timing/types";
import type { AudioAsset, Clip } from "@schemas";
import { scanDucking, targetOf } from "@shotstack/shotstack-canvas/duck";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const SONG = "https://example.com/song.mp3";
const song = (more: object = {}, length: Clip["length"] = 10): Clip => ({ asset: { type: "audio", src: SONG, ...more }, start: 0, length }) as Clip;
const film = (length = 10): Clip => ({ asset: { type: "video", src: "https://example.com/film.mp4" }, start: 0, length }) as Clip;
const image = { asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 10 } as Clip;

const made = { level: 0.8, in: 1, out: 3 };

/** Whether a file says how long it is. jsdom loads no media. */
let readable = false;
Object.defineProperties(HTMLVideoElement.prototype, {
	src: {
		set(this: HTMLVideoElement) {
			setTimeout(() => this.dispatchEvent(new Event(readable ? "loadedmetadata" : "error")));
		}
	},
	duration: { value: 20 }
});

describe("clip sounds", () => {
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
			name: "acme-mixer",
			setup: given => {
				studio = given;
				actions = given.actions;
			}
		});
	}
	const saved = (track = 0, index = 0) => edit.getEdit().timeline.tracks[track].clips[index].asset as AudioAsset;
	const sound = (id = clipId) => studio.clips.describe(id)?.sound;
	/** The volume that each track's first clip plays, which its player has too */
	const shown = () => {
		const played = studio.clips.tracks().map(([{ asset }]) => (asset as AudioAsset).volume);
		expect(edit.getTracks().map(([{ clipConfiguration }]) => (clipConfiguration.asset as AudioAsset).volume)).toEqual(played);
		return played;
	};
	/** Runs an action, on the first clip unless given another */
	const run = (name: string, payload: object) => actions.run(name, { clipId, ...payload });
	/** The fades the edit keeps, and where the volume's keyframes end */
	const kept = (track = 0, index = 0) => {
		const volume = saved(track, index).volume as Exclude<Volume, number>;
		return [fades(volume), Number(volume.at(-1)!.start) + Number(volume.at(-1)!.length)];
	};

	beforeEach(() => {
		readable = false;
		jest.spyOn(console, "warn").mockImplementation(); // No sound loads here
	});
	afterEach(() => {
		edit?.dispose();
		jest.restoreAllMocks();
	});

	it("reads a sound's fades back from its volume, and moves them with its end", () => {
		const quick = { level: 0.5, in: 0.4, out: 1 };
		const volume = faded(quick, 5) as Exclude<Volume, number>;
		expect(fades(volume)).toEqual(quick);
		expect(fades(refaded(volume, 5, 3)!)).toEqual(quick);
		expect(refaded(volume, 4, 3)).toBeUndefined();
		expect(faded({ ...quick, in: 0, out: 0 }, 5)).toBe(0.5);

		const eased = volume.map(part => ({ ...part, interpolation: "bezier" as const }));
		expect([fades([{ from: 0, to: 1, start: 1, length: 1 }]), fades(eased), refaded(eased, 5, 3)]).toEqual([undefined, undefined, undefined]);
		// The schema takes a time as text, which would join the other where they are added up
		const typed = [
			[{ ...volume[0], length: "0.4" }, ...volume.slice(1)],
			[...volume.slice(0, -1), { ...volume.at(-1), start: "4" }]
		] as unknown as Volume[];
		expect(typed.map(fades)).toEqual([undefined, undefined]);
		// What a split leaves before the fade out
		const level = [{ from: 0.5, to: 0.5, start: 0, length: 3, interpolation: "linear" as const }];
		expect([fades(level), refaded(level, 3, 2)]).toEqual([{ level: 0.5, in: 0, out: 0 }, undefined]);
	});

	it("joins the fades of a clip too short for both, ends the last with the clip, and reads them back", () => {
		const wrong: string[] = [];
		const near = (one: number, other: number) => Math.abs(one - other) < 0.0011;
		[
			[1, 1],
			[2, 2],
			[1, 3],
			[1.2, 0.7]
		].forEach(([enters, leaves]) =>
			[0.001, 1 / 30, 1 / 3].forEach(step => {
				for (let index = Math.ceil(0.1 / step); index * step < 5; index += 1) {
					const length = index * step;
					const parts = faded({ level: 0.8, in: enters, out: leaves }, length) as Exclude<Volume, number>;
					const stops = parts.map(part => part.start! + part.length!);
					const joined = parts.every(({ start }, part) => Math.abs(start! - (stops[part - 1] ?? 0)) < 1e-6);
					const by = Math.min(1, length / (enters + leaves));
					const found = fades(parts);
					const read = found?.level === 0.8 && near(found.in, enters * by) && near(found.out, leaves * by);
					if (!joined || !near(stops.at(-1)!, length) || !read) wrong.push(`${enters} and ${leaves} in ${length}`);
				}
			})
		);
		expect(wrong.slice(0, 5)).toEqual([]);
		expect(faded(made, 0)).toBe(0.8);
	});

	it("shortens a clip to less than its fades take, and leaves nothing of a change it refuses", async () => {
		const both = { level: 0.8, in: 1, out: 1 };
		await open([song({ volume: faded(both, 10) })]);
		expect(await run("clip.trim", { edge: "end", by: -9.133 })).toBeUndefined();
		expect([kept()[1], shown()]).toEqual([0.867, [saved().volume]]);
		await edit.undo();

		const before = [edit.getEdit(), shown()];
		const crossing = [0, 1].map(start => ({ from: 0, to: 1, start, length: 2 }));
		const refused = edit.updateClip(0, 0, { length: 5, asset: { ...song().asset, volume: crossing } as Clip["asset"] });
		await expect(refused).rejects.toThrow("Overlapping keyframes detected.");
		expect([edit.getEdit(), shown()]).toEqual(before);
		expect([await run("clip.timing", { length: 6 }), kept(), shown()]).toEqual([undefined, [both, 6], [saved().volume]]);
	});

	it("ends a fade out with its clip still when the clip's length changes, in the same undo step", async () => {
		const early = faded(made, 6);
		// The second runs to the end of the others, and the third fades out before its own
		await open([song({ volume: faded(made, 10) })], [song({ volume: faded(made, 10) }, "end")], [song({ volume: early }, 9)]);
		const before = [edit.getEdit(), shown()];
		const ending = async (change: () => Promise<unknown>) => {
			await change();
			const changed = [kept(), kept(1), saved(2).volume];
			expect(shown()).toEqual([0, 1, 2].map(track => saved(track).volume));
			await edit.undo();
			expect([[edit.getEdit(), shown()], edit.canUndo]).toEqual([before, false]);
			return changed;
		};
		const shortened = [[made, 5], [made, 9], early];
		expect(await ending(() => run("clip.trim", { edge: "end", by: -5 }))).toEqual(shortened);
		expect(await ending(() => run("clip.trim", { edge: "end", time: 5 }))).toEqual(shortened);
		// As the timeline's edge does
		expect(await ending(() => edit.executeEditCommand(new TrimClipEndCommand([clipId], sec(5))))).toEqual(shortened);
		expect(await ending(() => edit.updateClip(0, 0, { length: 5 }))).toEqual(shortened);
		expect(await ending(() => run("clip.timing", { length: 12, start: 0 }))).toEqual([[made, 12], [made, 12], early]);

		// What a drag shows is what it saves, there and back
		const trimming = actions.live("clip.trim");
		trimming.show({ clipId, edge: "end", by: -9 });
		trimming.show({ clipId, edge: "end", by: -5 });
		expect(shown()).toEqual([faded(made, 5), faded(made, 9), early]);
		expect(await ending(() => trimming.commit())).toEqual(shortened);

		await run("clip.split", { time: 5 });
		expect([0, 1].map(index => fades(saved(0, index).volume!))).toEqual([
			{ ...made, out: 0 },
			{ ...made, in: 0 }
		]);
	});

	it("ends the fade of a sound that lasts to the end with it, once either edge of the last clip is trimmed to a time", async () => {
		const leaving = { level: 0.8, in: 0, out: 3 };
		const films = [film(6), { ...film(8), start: 6 } as Clip];
		await open([song({ volume: faded(leaving, 14) }, "end")], films);
		await actions.run("clip.trim", { clipId: edit.getClipId(1, 1)!, edge: "start", time: 11 });
		expect([kept(), shown()[0]]).toEqual([[leaving, 14], saved().volume]);

		await open([song({ volume: 0.8 }, "end")], films);
		await actions.run("clip.trim", { clipId: edit.getClipId(1, 1)!, edge: "end", time: 10 });
		await run("clip.fade", { out: 3 });
		expect([kept(), shown()[0]]).toEqual([[leaving, 10], saved().volume]);
	});

	it("keeps a fade out at the end beside a plugin that does the same, and through what others append", async () => {
		await open([song({ volume: faded(made, 10) })]);
		const appended = jest.fn();
		edit.use({
			name: "acme-fades",
			setup: ({ on, actions: { onTransaction }, clips }) => {
				const lengths = () => new Map(clips.tracks().flatMap(track => track.map(({ id, length }) => [id, length])));
				let was = lengths();
				on("edit:changed", () => {
					was = lengths();
				});
				onTransaction({
					append: () =>
						clips.tracks().flatMap(track =>
							track.flatMap(({ id, asset, length }) => {
								const volume = refaded((asset as AudioAsset).volume as Volume, was.get(id) ?? length, length);
								if (volume) appended();
								return volume ? [{ id, updates: { asset: { ...asset, volume } as Clip["asset"] } }] : [];
							})
						)
				});
			}
		});
		await run("clip.trim", { edge: "end", by: -5 });
		expect([kept(), appended.mock.calls]).toEqual([[made, 5], []]);

		edit.use({
			name: "acme-whole-seconds",
			setup: ({ actions: { onTransaction } }) =>
				onTransaction({
					append: ({ clips }) =>
						clips.flatMap(({ id, after }) => (after ? [{ id, updates: { length: Math.round(after.clip.length as number) } }] : []))
				})
		});
		await run("clip.timing", { length: 6.3 });
		expect([kept(), edit.getEdit().timeline.tracks[0].clips[0].length]).toEqual([[made, 6], 6]);
		await edit.undo();
		await edit.undo();
		expect([kept(), edit.canUndo]).toEqual([[made, 10], false]);
	});

	it("writes a fade out at the end that a late file gives the clip, outside the history, unless the edit came with that file", async () => {
		const brief = { level: 0.8, in: 0, out: 1 };
		const following = song({ volume: faded(brief, 3) }, "end");
		const arrives = async (length: number) => {
			const undoable = edit.canUndo;
			await edit.files.length(SONG);
			expect([kept(), shown()[0], edit.canUndo]).toEqual([[brief, length], faded(brief, length), undoable]);
			const before = edit.getEdit();
			const dimming = actions.live("clip.change");
			dimming.show({ clipId, change: { opacity: 0.5 } });
			expect(shown()[0]).toEqual(faded(brief, length));
			await dimming.commit();
			expect([kept(), shown()[0]]).toEqual([[brief, length], faded(brief, length)]);
			await edit.undo();
			expect([edit.getEdit(), shown()[0]]).toEqual([before, faded(brief, length)]);
		};
		await open([following], [song({}, "auto")]);
		readable = true;
		await arrives(3);

		readable = false;
		await open([following], [song({}, 3)]);
		readable = true;
		await actions.run("clip.timing", { clipId: edit.getClipId(1, 0)!, length: "auto" });
		await arrives(20);
		await edit.undo();
		expect(kept()).toEqual([brief, 3]);
		await edit.redo();
		expect([kept(), shown()[0]]).toEqual([[brief, 20], faded(brief, 20)]);
	});

	it("leaves the volumes of a loaded edit as they came, and shows the fades of a refused change where they were", async () => {
		await open([song({ volume: faded(made, 10) })], [song({ volume: faded(made, 10) }, "end")]);
		await run("clip.set", { path: "opacity", value: 0.5 });
		const { timeline, output } = edit.getEdit();
		timeline.tracks[0].clips[0].length = 6;
		await edit.loadEdit({ timeline, output });
		expect([shown(), edit.getClipId(0, 0), edit.getEdit().timeline.tracks]).toEqual([[faded(made, 10), faded(made, 10)], clipId, timeline.tracks]);

		await open([song({ volume: faded(made, 10) })], [song({ volume: faded(made, 10) }, "end")]);
		edit.use({ name: "acme-lock", setup: ({ actions: { onTransaction } }) => onTransaction({ veto: () => "Locked" }) });
		await edit.executeEditCommand(new TrimClipEndCommand([clipId], sec(5)));
		expect([shown(), kept(), kept(1), edit.canUndo]).toEqual([[faded(made, 10), faded(made, 10)], [made, 10], [made, 10], false]);
	});

	it("fades with the format's own fade where that takes as long, and with keyframes otherwise", async () => {
		await open([song({ volume: 0.5 })], [film(3)], [image]);
		const [filmId, imageId] = [1, 2].map(track => edit.getClipId(track, 0)!);
		await run("clip.fade", { in: 2 });
		expect(saved()).toMatchObject({ volume: 0.5, effect: "fadeIn" });
		await run("clip.fade", { in: 3 });
		expect(saved()).toEqual({ ...song().asset, volume: faded({ level: 0.5, in: 3, out: 0 }, 10) });
		// Louder, it still fades
		await run("clip.volume", { volume: 1 });
		await run("clip.fade", { out: 9 });
		expect(sound()).toEqual({ volume: 1, muted: false, fadeIn: 3, fadeOut: 7 });
		await run("clip.fade", { in: 0, out: 2 });
		expect(saved()).toEqual({ ...song().asset, volume: 1, effect: "fadeOut" });

		expect([-1, NaN, "2"].map(seconds => actions.can("clip.fade", { clipId, out: seconds }))).toEqual([
			"out can't be -1: give seconds from 0",
			"out can't be NaN: give seconds from 0",
			"out can't be 2: give seconds from 0"
		]);

		// Where the two sides that are given don't fit, both give way
		await run("clip.fade", { clipId: filmId, in: 6, out: 3 });
		expect(sound(filmId)).toMatchObject({ fadeIn: 2, fadeOut: 1 });
		await run("clip.fade", { clipId: filmId, in: 3, out: 3 });
		expect(saved(1)).toEqual({ ...film().asset, volume: 1, volumeEffect: "fadeInFadeOut" });
		await run("clip.fade", { clipId: filmId, in: 0, out: 0 });
		await run("clip.fade", { clipId: filmId, out: 1.5 });
		expect([saved(1), sound(filmId)]).toEqual([
			{ ...film().asset, volume: 1, volumeEffect: "fadeOut" },
			{ volume: 1, muted: false, fadeIn: 0, fadeOut: 1.5 }
		]);
		expect([sound(imageId), await run("clip.volume", { clipId: imageId, volume: 1 })]).toEqual([null, "This clip has no sound"]);
	});

	it("refuses to set or fade a volume that moves in another way, and to write over a merge field", async () => {
		const volume = [{ from: 0.2, to: 1, start: 0, length: 4 }];
		await open([song({ volume })], [song({ volume: "{{ LEVEL }}" })]);
		expect([await run("clip.volume", { volume: 0.5 }), await run("clip.fade", { out: 1 }), await run("clip.duck", { under: [clipId] })]).toEqual([
			"Remove the volume's keyframes to set one volume",
			"Remove the volume's keyframes to fade this sound",
			"Remove the volume's keyframes to duck this sound"
		]);
		expect([saved().volume, sound()]).toEqual([volume, { muted: false }]);

		// Keyframes take a level that a volume doesn't
		await open([song({ volume: faded(made, 10) })], [song()], [song({ volume: "{{ LEVEL }}" })]);
		const refusals = (id: string) => [1.5, -1].map(level => actions.can("clip.volume", { clipId: id, volume: level }));
		expect(refusals(clipId)).toEqual(refusals(edit.getClipId(1, 0)!));
		expect(refusals(clipId)).toEqual([1, 2].map(() => expect.stringMatching(/^asset\.volume can't take this value/)));

		await actions.run("merge.set", { find: "LEVEL", replace: "0.4" });
		const bound = edit.getClipId(2, 0)!;
		expect([sound(bound)?.volume, actions.can("clip.volume", { clipId: bound, volume: 1 })]).toEqual([0.4, "Merge field: {{ LEVEL }}"]);
		expect(actions.can("clip.mute", { clipIds: [bound], on: true })).toBe("Merge field: {{ LEVEL }}");
	});

	it("refuses what a render won't have beside silenced words or a duck, and only where the change brings it", async () => {
		await open([song({ mute: {} })], [song({ mute: {}, speed: 2 })]);
		const clashing = { clipId: edit.getClipId(1, 0)! };
		const words = "Turn off the silenced words first: they need normal speed, one volume and no ducking";
		expect([await run("clip.fade", { in: 3 }), await run("clip.speed", { speed: 2 }), await run("clip.duck", { under: [clashing.clipId] })]).toEqual([
			words,
			words,
			words
		]);
		expect([await run("clip.fade", { in: 2 }), saved()]).toEqual([undefined, { ...song().asset, mute: {}, effect: "fadeIn" }]);

		const mended = [
			await run("clip.change", { ...clashing, change: { start: 1 } }),
			await run("clip.trim", { ...clashing, edge: "end", by: -1 }),
			await run("clip.speed", { ...clashing, speed: 3 }),
			await run("clip.fade", { ...clashing, in: 3 }),
			await run("clip.speed", { ...clashing, speed: 1 })
		];
		expect(mended).toEqual([undefined, undefined, undefined, words, undefined]);

		const duck = { under: "alias://voice", volume: 0.3 };
		await open([song({ duck })]);
		const ducked = "Turn off ducking first: it needs normal speed and one volume";
		const changes = [{ speed: 2 }, { volume: [{ from: 0, to: 1, start: 0, length: 10 }] }, { volume: 0.3 }];
		expect(changes.map(asset => actions.can("clip.change", { clipId, change: { asset } }))).toEqual([
			ducked,
			ducked,
			"Choose a level below the clip's volume"
		]);
		expect(actions.can("clip.speed", { clipId, speed: 2 })).toBe(ducked);
		await open([song({ duck, speed: 2 })]);
		expect([await run("clip.speed", { speed: 1 }), saved()]).toEqual([undefined, { ...song().asset, duck }]);
	});

	it("gives a muted clip the sound it had back, and its second half too", async () => {
		const ducked = song({ duck: { under: "alias://voice", volume: 0.3 } });
		await open([song({ volume: faded({ level: 0.4, in: 0, out: 3 }, 10) })], [ducked], [song({ volume: 0.9 })], [image]);
		const all = [0, 1, 2, 3].map(track => edit.getClipId(track, 0)!);
		const mute = (on: boolean, clipIds = all) => actions.run("clip.mute", { clipIds, on });

		// Neither leaves a volume behind to come back to
		const muting = actions.live("clip.mute");
		muting.show({ clipIds: all, on: true });
		expect([saved().volume, sound()?.muted]).toEqual([0, true]);
		muting.cancel();
		actions.can("clip.mute", { clipIds: all, on: true });
		await run("clip.volume", { volume: 0.6 });

		await mute(true);
		expect([saved().volume, saved(1), saved(2).volume]).toEqual([0, { ...song().asset, volume: 0, duck: { under: "alias://voice" } }, 0]);
		await run("clip.split", { time: 5 });
		await run("clip.trim", { edge: "end", by: -1 });
		await mute(false, [...all, edit.getClipId(0, 1)!]);
		const halves = [
			[{ level: 0.6, in: 0, out: 3 }, 4],
			[{ level: 0.6, in: 0, out: 3 }, 5]
		];
		expect([kept(), kept(0, 1)]).toEqual(halves);
		expect([saved(1), saved(2).volume]).toEqual([ducked.asset, 0.9]);

		// A slider down to nothing mutes too, and one back up brings the fades along
		await run("clip.volume", { volume: 0 });
		expect(await run("clip.fade", { out: 1 })).toBe("Turn the sound on to fade it");
		await run("clip.volume", { volume: 0.2 });
		expect(kept()).toEqual([{ level: 0.2, in: 0, out: 3 }, 4]);

		// A copy has the sound of the muted clip, whatever else plays the same file. The clip after it sends the copy to another track.
		await open([song({ volume: 0.9 })], [song({ volume: 0.3 }), { ...song({ volume: 0.6 }), start: 10 } as Clip]);
		const original = edit.getClipId(1, 0)!;
		const ids = () => edit.getTracks().flatMap(track => track.map(({ clipId: id }) => id!));
		const before = ids();
		await mute(true, [original]);
		await actions.run("clip.duplicate", { clipId: original });
		const copy = ids().find(id => !before.includes(id))!;
		await mute(false, [copy]);
		expect(sound(copy)).toMatchObject({ volume: 0.3, muted: false });
	});

	it("changes no clip when one of them is refused, and leaves what was shown before", async () => {
		await open([song()], [song({ volume: 0.5 })]);
		const locked = edit.getClipId(1, 0)!;
		const both = { clipIds: [clipId, locked], on: true };
		const muting = actions.live("clip.mute");
		muting.show(both);
		await edit.deleteClip(1, 0);
		muting.show({ clipIds: [clipId], on: false });
		expect(shown()).toEqual([undefined]);
		muting.cancel();
		await edit.undo();

		edit.use({
			name: "acme-lock",
			setup: ({ actions: { onTransaction } }) =>
				onTransaction({ veto: ({ clips }) => (clips.some(({ id }) => id === locked) ? "Locked" : undefined) })
		});
		const before = [edit.getEdit(), shown()];
		expect([await actions.run("clip.mute", both), edit.getEdit(), shown(), edit.canUndo]).toEqual(["Locked", ...before, false]);

		muting.show(both);
		expect([await muting.commit(), edit.getEdit(), shown()]).toEqual(["Locked", ...before]);
		muting.show({ clipIds: [clipId], on: true });
		muting.show(both);
		expect(shown()).toEqual([0, 0.5]);
		expect([await muting.commit(), shown()]).toEqual([undefined, [0, 0.5]]);

		// The clip that goes back makes room for the next
		await open([song()], [song({ volume: 0.5 })]);
		edit.use({
			name: "acme-one-at-a-time",
			setup: ({ actions: { onTransaction } }) => onTransaction({ veto: ({ clips }) => (clips.length > 1 ? "One at a time" : undefined) })
		});
		const moving = actions.live("clip.mute");
		moving.show({ clipIds: [clipId], on: true });
		moving.show({ clipIds: [edit.getClipId(1, 0)!], on: true });
		expect([shown(), await moving.commit()]).toEqual([[undefined, 0], undefined]);
	});

	it("ducks a sound under other clips, and a saved duck finds its clip in a fresh edit", async () => {
		await open([song({ volume: 0.5 })], [film(), film()], [{ ...film(), alias: "voice" }]);
		const [first, second, voice] = [edit.getClipId(1, 0)!, edit.getClipId(1, 1)!, edit.getClipId(2, 0)!];
		const before = edit.getEdit();
		expect(
			[{ volume: 0.2 }, { under: [first], volume: 0.5 }, { under: ["gone"] }].map(duck => actions.can("clip.duck", { clipId, ...duck }))
		).toEqual(["Choose the clips to duck under", "Choose a level below the clip's volume", "One of these clips isn't in the edit"]);
		expect(actions.can("clip.duck", { clipId: first, under: [voice] })).toBe("Only a sound can play lower under other clips");

		// A clip that is chosen and then left out has no alias again
		const ducking = actions.live("clip.duck");
		ducking.show({ clipId, under: [first, second], volume: 0.3 });
		ducking.show({ clipId, under: [first, voice], volume: 0.3 });
		await ducking.commit();
		const after = edit.getEdit();
		const fresh = new Edit(after);
		await fresh.load();
		const { aliases, ducking: ducked } = scanDucking(fresh.getResolvedEdit());
		const under = saved().duck?.under as string[];
		expect([ducked.length, under.map(ref => (targetOf(aliases, ref) as { id?: string })?.id)]).toEqual([
			1,
			[fresh.getClipId(1, 0), fresh.getClipId(2, 0)]
		]);
		expect(after.timeline.tracks[1].clips.map(({ alias }) => alias !== undefined)).toEqual([true, false]);
		fresh.dispose();
		await edit.undo();
		expect([edit.getEdit(), edit.canUndo]).toEqual([before, false]);
		await edit.redo();
		expect(edit.getEdit()).toEqual(after);

		// The format's own fade works with a duck, and a dip stays below the volume
		expect([await run("clip.fade", { in: 1 }), await run("clip.fade", { in: 2 })]).toEqual([
			"Turn off ducking first: it needs normal speed and one volume",
			undefined
		]);
		await run("clip.volume", { volume: 0.2 });
		expect(saved()).toEqual({ ...song().asset, volume: 0.2, effect: "fadeIn", duck: { under } });
		await run("clip.duck", { under: [] });
		expect(saved().duck).toBeUndefined();
		await run("clip.speed", { speed: 2 });
		expect(await run("clip.duck", { under: [first] })).toBe("Ducking needs normal speed");
	});

	it("ducks under the clip that is chosen when a load has given its id to another", async () => {
		const voice = song({}, 3);
		await open([song()], [voice, { ...voice, start: 5 } as Clip], [song({ volume: 0.5 })]);
		await run("clip.duck", { under: [edit.getClipId(1, 0)!] });
		const swapped = edit.getEdit();
		const [first, second] = swapped.timeline.tracks[1].clips;
		swapped.timeline.tracks[1].clips = [
			{ ...second, start: 0 },
			{ ...first, start: 5 }
		];
		await edit.loadEdit(swapped);

		expect(await run("clip.duck", { clipId: edit.getClipId(2, 0)!, under: [edit.getClipId(1, 0)!] })).toBeUndefined();
		const { aliases } = scanDucking(edit.getResolvedEdit());
		const under = [0, 2].map(track => (targetOf(aliases, (saved(track).duck?.under as string[])[0]) as { id?: string })?.id);
		expect(under).toEqual([edit.getClipId(1, 1), edit.getClipId(1, 0)]);
	});
});
