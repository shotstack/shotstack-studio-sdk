/**
 * @jest-environment jsdom
 */
import { TrimClipEndCommand } from "@core/commands/trim-clip-end-command";
import { Edit } from "@core/edit-session";
import { type Volume, faded, fades, refaded } from "@core/editing/fades";
import type { Studio } from "@core/plugins";
import { sec } from "@core/timing/types";
import type { AudioAsset, Clip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const SONG = "https://example.com/song.mp3";
const song = (more: object = {}, length: Clip["length"] = 10): Clip => ({ asset: { type: "audio", src: SONG, ...more }, start: 0, length }) as Clip;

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
		// What a split leaves before the fade out
		const level = [{ from: 0.5, to: 0.5, start: 0, length: 3, interpolation: "linear" as const }];
		expect([fades(level), refaded(level, 3, 2)]).toEqual([{ level: 0.5, in: 0, out: 0 }, undefined]);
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

	it("shows a fade out at the end that a late file gives the clip, and writes it with the next change", async () => {
		const brief = { level: 0.8, in: 0, out: 1 };
		const following = song({ volume: faded(brief, 3) }, "end");
		const arrives = async () => {
			const before = edit.getEdit();
			await edit.files.length(SONG);
			expect([edit.getEdit(), shown()[0]]).toEqual([before, faded(brief, 20)]);
			const dimming = actions.live("clip.change");
			dimming.show({ clipId, change: { opacity: 0.5 } });
			expect(shown()[0]).toEqual(faded(brief, 20));
			await dimming.commit();
			expect(kept()).toEqual([brief, 20]);
			await edit.undo();
			expect([edit.getEdit(), shown()[0]]).toEqual([before, faded(brief, 20)]);
		};
		await open([following], [song({}, "auto")]);
		readable = true;
		await arrives();

		readable = false;
		await open([following], [song({}, 3)]);
		readable = true;
		await actions.run("clip.timing", { clipId: edit.getClipId(1, 0)!, length: "auto" });
		await arrives();
		await edit.undo();
		await edit.redo();
		expect(shown()[0]).toEqual(faded(brief, 20));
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
});
