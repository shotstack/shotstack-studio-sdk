/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";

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

// jsdom loads no media: any film lasts 10 seconds, once `arrive` lets it be read, and a lost one can't be
let lost = false;
const reading: [src: string, media: HTMLVideoElement][] = [];
const arrive = (name = "") => reading.filter(([src]) => src.includes(name)).forEach(([, media]) => media.dispatchEvent(new Event("loadedmetadata")));
Object.defineProperties(HTMLVideoElement.prototype, {
	src: {
		set(this: HTMLVideoElement, src: string) {
			reading.push([src, this]);
			if (lost) setTimeout(() => this.dispatchEvent(new Event("error")));
		}
	},
	duration: { value: 10 }
});

const PPS = 50;
const PADDING = 16;
const ROW = 72;

const url = (name: string) => `https://example.com/${name}.jpg`;
const image = (name: string, start: number, length: number) => ({ asset: { type: "image", src: url(name) }, start, length }) as Clip;
const luma = (name: string, start: number, length: number) => ({ asset: { type: "luma", src: url(name) }, start, length }) as Clip;
// A photo at 5 to 9 s that wipes in and out, with its lumas either side of it in the track
const wiped = () => [luma("in", 5, 0.5), image("photo", 5, 4), luma("out", 8.5, 0.5)];

describe("editing a clip that several lumas mask", () => {
	let edit: Edit;
	let timeline: Timeline;
	let container: HTMLElement;

	async function mount(...tracks: Clip[][]): Promise<void> {
		edit = new Edit({
			timeline: { tracks: tracks.map(clips => ({ clips })) },
			output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 25 }
		});
		await edit.load();
		container = document.createElement("div");
		container.getBoundingClientRect = () => ({ width: 1100, height: 300 }) as DOMRect;
		document.body.append(container);
		timeline = new Timeline(edit, container);
		await timeline.load();
		Object.defineProperty(container.querySelector(".ss-timeline-tracks"), "clientHeight", { value: 300 });
	}

	afterEach(() => {
		timeline.dispose();
		container.remove();
		edit.dispose();
	});

	const find = (name: string) =>
		edit
			.getDocument()!
			.getTracks()
			.flatMap((track, trackIndex) => track.clips.map((clip, clipIndex) => ({ clip, trackIndex, clipIndex })))
			.find(({ clip }) => (clip.asset as { src?: string }).src === url(name))!;
	/** Track, start and length of each named clip */
	const placed = (...names: string[]) =>
		names.map(name => {
			const { trackIndex, clipIndex } = find(name);
			const player = edit.getPlayerClip(trackIndex, clipIndex)!;
			return [trackIndex, player.getStart(), player.getLength()].map(value => Math.round(value * 1e6) / 1e6);
		});
	const snapshot = () => JSON.stringify(edit.getDocument()!.toJSON({ includeIds: true }));
	const historyLength = () => (edit as unknown as { commandHistory: unknown[] }).commandHistory.length;

	/** Presses on the clip, or a handle at its edge, and lets go `seconds` later on the timeline, at height `toY` */
	async function drag(name: string, seconds: number, { toY = 30, handle = "" } = {}): Promise<void> {
		const { trackIndex, clipIndex } = find(name);
		const clip = container.querySelector<HTMLElement>(`.ss-clip[data-track-index="${trackIndex}"][data-clip-index="${clipIndex}"]`)!;
		const point = (type: string, clientX: number, clientY: number) =>
			Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
				...{ clientX, clientY, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 1, pointerType: "mouse" }
			});
		const left = PADDING + edit.getPlayerClip(trackIndex, clipIndex)!.getStart() * PPS;
		clip.getBoundingClientRect = () => ({ left, top: trackIndex * ROW }) as DOMRect;
		const from = trackIndex * ROW + 30;
		(handle ? clip.querySelector(handle)! : clip).dispatchEvent(point("pointerdown", left, from));
		document.dispatchEvent(point("pointermove", left + 10, from));
		document.dispatchEvent(point("pointermove", left + seconds * PPS, toY));
		document.dispatchEvent(point("pointerup", left + seconds * PPS, toY));
		// The gesture doesn't hand back its command, which runs over several microtasks
		await new Promise(resolve => {
			setTimeout(resolve);
		});
	}

	describe("dragging", () => {
		it("moves every luma with its clip, as one undo step", async () => {
			await mount(wiped());
			const before = snapshot();

			await drag("photo", 2);

			expect(placed("photo", "in", "out")).toEqual([
				[0, 7, 4],
				[0, 7, 0.5],
				[0, 10.5, 0.5]
			]);
			await edit.undo();
			expect(snapshot()).toBe(before);
			await edit.redo();
			expect(placed("photo", "in", "out").map(([, start]) => start)).toEqual([7, 7, 10.5]);
		});

		it("takes them to another track", async () => {
			await mount(wiped(), [image("other", 0, 2)]);

			await drag("photo", 2, { toY: ROW + 30 });

			// The track they left is empty, so it goes
			expect(placed("photo", "in", "out", "other").map(([track, start]) => [track, start])).toEqual([
				[0, 7],
				[0, 7],
				[0, 10.5],
				[0, 0]
			]);
		});

		it("takes them to a new track, and back in one undo", async () => {
			await mount([image("other", 0, 2), ...wiped()]);
			const before = snapshot();

			await drag("photo", 2, { toY: 0 });

			expect(placed("photo", "in", "out", "other").map(([track, start]) => [track, start])).toEqual([
				[0, 7],
				[0, 7],
				[0, 10.5],
				[1, 0]
			]);
			await edit.undo();
			expect(snapshot()).toBe(before);
		});

		it("pushes them with their clip when another clip is dropped before it", async () => {
			await mount([image("lead", 0, 5), ...wiped()], [image("dropped", 0, 2)]);

			await drag("dropped", 5.3, { toY: 30 });

			const [[, dropped], [, photo], [, wipeIn], [, wipeOut]] = placed("dropped", "photo", "in", "out");
			expect([dropped, photo]).toEqual([5, 7]);
			expect([wipeIn, wipeOut]).toEqual([7, 10.5]);
		});

		it("doesn't drop a clip over the next one because its own luma is in between", async () => {
			await mount([...wiped(), image("next", 9, 3)]);

			await drag("photo", 1);

			const [[, photo, length], [, next]] = placed("photo", "next");
			expect(photo + length <= next || next + 3 <= photo).toBe(true);
		});
	});

	describe("trimming", () => {
		const trims: [string, () => Promise<unknown>, number[][]][] = [
			[
				"the end's handle in",
				() => drag("photo", -1, { handle: ".ss-clip-resize-handle.right" }),
				[
					[5, 3],
					[5, 0.5],
					[7.5, 0.5]
				]
			],
			[
				"the end's handle out",
				() => drag("photo", 1, { handle: ".ss-clip-resize-handle.right" }),
				[
					[5, 5],
					[5, 0.5],
					[9.5, 0.5]
				]
			],
			[
				"the start's handle in",
				() => drag("photo", 1, { handle: ".ss-clip-resize-handle.left" }),
				[
					[6, 3],
					[6, 0.5],
					[8.5, 0.5]
				]
			],
			[
				"the end to the playhead",
				() => edit.trimClipToPlayhead(0, find("photo").clipIndex, "end", 8),
				[
					[5, 3],
					[5, 0.5],
					[7.5, 0.5]
				]
			],
			[
				"the start to the playhead",
				() => edit.trimClipToPlayhead(0, find("photo").clipIndex, "start", 6),
				[
					[6, 3],
					[6, 0.5],
					[8.5, 0.5]
				]
			]
		];

		it.each(trims)("keeps each wipe at its end of the clip after moving %s, as one undo step", async (_, trim, expected) => {
			await mount(wiped());
			const before = snapshot();

			await trim();

			expect(placed("photo", "in", "out").map(([, ...timing]) => timing)).toEqual(expected);
			await edit.undo();
			expect(snapshot()).toBe(before);
		});

		it("leaves a luma in the middle of its clip where it is", async () => {
			await mount([image("photo", 5, 4), luma("middle", 6, 1)]);

			await drag("photo", -1, { handle: ".ss-clip-resize-handle.right" });

			expect(placed("photo", "middle")).toEqual([
				[0, 5, 3],
				[0, 6, 1]
			]);
		});
	});

	describe("splitting", () => {
		const masks = () =>
			edit
				.getDocument()!
				.getClipsInTrack(0)
				.map((clip, index) => ({ clip, masked: edit.getContentClipIdForLuma(edit.getDocument()!.getClipId(0, index)!) }))
				.filter(({ clip }) => clip.asset?.type === "luma")
				.map(({ clip, masked }) => [clip.start, clip.length, edit.getDocument()!.getClipById(masked!)?.clip.start]);

		it("gives each half the lumas that play over it, uncut", async () => {
			await mount(wiped());
			const before = snapshot();

			await edit.splitClip(0, find("photo").clipIndex, 7);

			expect(masks()).toEqual([
				[5, 0.5, 5],
				[8.5, 0.5, 7]
			]);
			await edit.undo();
			expect(snapshot()).toBe(before);
			expect(masks()).toEqual([
				[5, 0.5, 5],
				[8.5, 0.5, 5]
			]);
		});

		it("cuts only the luma the cut goes through", async () => {
			await mount(wiped());

			await edit.splitClip(0, find("photo").clipIndex, 8.7);

			expect(masks().map(row => row.map(value => Math.round(Number(value) * 1e6) / 1e6))).toEqual([
				[5, 0.5, 5],
				[8.5, 0.2, 5],
				[8.7, 0.3, 8.7]
			]);
		});
	});

	it.each<[string, Parameters<typeof drag>[1], Parameters<typeof drag>[2], number[]]>([
		["is dragged", 1.234567891, {}, [6.234568, 4]],
		["loses its end", -1, { handle: ".ss-clip-resize-handle.right" }, [5, 3]],
		["loses its start", 1, { handle: ".ss-clip-resize-handle.left" }, [6, 3]]
	])("keeps a luma over the whole clip exactly over it when the clip %s", async (_, seconds, options, timing) => {
		await mount([image("photo", 5, 4), luma("mask", 5, 4)]);
		const before = snapshot();

		await drag("photo", seconds, options);

		expect(placed("photo", "mask")).toEqual([
			[0, ...timing],
			[0, ...timing]
		]);
		const [photo, mask] = ["photo", "mask"].map(name => find(name).clip);
		expect([mask.start, mask.length]).toEqual([photo.start, photo.length]);
		await edit.undo();
		expect(snapshot()).toBe(before);
	});

	it("nudges every luma with its clip", async () => {
		await mount(wiped());

		await edit.moveClipWithMatte(0, find("photo").clipIndex, { kind: "nudge", direction: 1 });

		expect(placed("photo", "in", "out").map(([, start]) => start)).toEqual([5.04, 5.04, 8.54]);
	});

	it("deletes every luma with its clip", async () => {
		await mount([image("other", 0, 2), ...wiped()]);

		await edit.deleteClip(0, find("photo").clipIndex);

		expect(edit.getDocument()!.getClipsInTrack(0)).toHaveLength(1);
	});

	describe("moving a clip that wipes in and out", () => {
		const FILM = { type: "video", src: "https://example.com/film.mp4" } as Clip["asset"];
		const starts = () => placed("photo", "in", "out").map(([, start]) => start);
		/** Where the edit says that the wipes start */
		const written = () => ["in", "out"].map(name => find(name).clip.start);
		const settled = () =>
			new Promise(resolve => {
				setTimeout(resolve);
			});
		/** The photo follows another clip, and so does the last clip follow the photo's last wipe */
		const following = () => {
			const [wipeIn, photo, wipeOut] = wiped();
			return [
				image("gone", 0, 2),
				image("lead", 2, 3),
				{ ...photo, start: "auto" } as Clip,
				wipeIn,
				wipeOut,
				{ ...image("last", 0, 1), start: "auto" } as Clip,
				luma("mask", 9, 1)
			];
		};
		const at = (name: string) => [0, find(name).clipIndex] as const;

		it.each<[string, () => Promise<unknown>, number]>([
			["a start of its own", () => edit.updateClip(...at("photo"), { start: 6 }), 6],
			["the length of the clip before it", () => edit.updateClip(...at("lead"), { length: 4 }), 6],
			["a drag of that clip's end", () => drag("lead", 2, { handle: ".ss-clip-resize-handle.right" }), 7],
			["a start for the clip before it", () => edit.updateClip(...at("lead"), { start: 1 }), 4],
			["a merge field's value", () => edit.actions.run("merge.set", { find: "LEAD", replace: "5" }) as Promise<unknown>, 7]
		])("takes its wipes along with %s, in the same undo step", async (_, move, start) => {
			await mount(following());
			await edit.actions.run("merge.set", { find: "LEAD", replace: "3" });
			await edit.updateClip(...at("lead"), { length: "{{ LEAD }}" as never });
			const before = snapshot();

			await move();
			const after = snapshot();
			expect(starts()).toEqual([start, start, start + 3.5]);
			expect(written()).toEqual([start, start + 3.5]);
			expect(placed("last", "mask").map(([, last]) => last)).toEqual([start + 4, start + 4]);

			await edit.undo();
			expect(snapshot()).toBe(before);
			await edit.redo();
			expect(snapshot()).toBe(after);
		});

		it("takes its wipes along when a clip before it goes", async () => {
			await mount(
				[{ ...image("photo", 0, 4), start: "auto" } as Clip].flatMap(photo => [image("lead", 0, 5), photo, luma("in", 5, 0.5), luma("out", 8.5, 0.5)])
			);
			const before = snapshot();
			await edit.deleteClip(...at("lead"));
			expect(starts()).toEqual([0, 0, 3.5]);
			await edit.undo();
			expect(snapshot()).toBe(before);
		});

		it("takes its wipes along once a film before it is read, whatever is undone then", async () => {
			await mount(following());
			const before = snapshot();
			await edit.updateClip(...at("lead"), { asset: FILM });
			const film = () => edit.updateClipTiming(0, 1, { length: "auto" });
			await film();
			const unread = starts()[0];
			await edit.updateClip(...at("last"), { opacity: 0.5 });
			const steps = historyLength();
			arrive();
			await settled();
			expect([starts(), written(), historyLength()]).toEqual([[12, 12, 15.5], [12, 15.5], steps]);
			expect(unread).not.toBe(12);

			await edit.undo();
			expect([starts(), written()]).toEqual([
				[12, 12, 15.5],
				[12, 15.5]
			]);
			await edit.undo();
			await edit.undo();
			expect(snapshot()).toBe(before);
			await edit.redo();
			await edit.redo();
			expect([starts(), written()]).toEqual([
				[12, 12, 15.5],
				[12, 15.5]
			]);
		});

		it("leaves its wipes where they were saved as a film that the edit came with is read late", async () => {
			lost = true;
			await mount([
				{ ...image("film", 0, 1), asset: FILM, length: "auto" } as Clip,
				{ ...image("photo", 0, 8), start: "auto" } as Clip,
				luma("in", 10, 0.5),
				luma("out", 17.5, 0.5)
			]);
			lost = false;
			const opened = snapshot();
			await edit.updateClip(0, 1, { opacity: 0.5 });
			const [before, sources] = [snapshot(), [] as string[]];
			edit.events.on("edit:changed", ({ source }) => sources.push(source));
			const read = edit.files.length("https://example.com/film.mp4");
			arrive();
			await read;
			expect([snapshot(), sources, starts()]).toEqual([before, [], [10, 10, 17.5]]);

			await edit.undo();
			expect(snapshot()).toBe(opened);
			await edit.redo();
			await edit.updateClip(0, 0, { opacity: 0.5 });
			expect([starts(), written()]).toEqual([
				[10, 10, 17.5],
				[10, 17.5]
			]);
			await edit.updateClip(0, 0, { length: 6 });
			expect(starts()).toEqual([6, 6, 13.5]);
		});

		it("takes a wipe along in a change that a film the edit came with is read in the middle of", async () => {
			lost = true;
			await mount(
				[image("lead", 0, 4), { ...image("photo", 0, 4), start: "auto" } as Clip, luma("in", 5, 0.5), luma("out", 7.5, 0.5)],
				[{ ...image("film", 0, 1), asset: FILM, length: "auto" } as Clip]
			);
			lost = false;
			const other = { ...FILM, src: "https://example.com/other.mp4" } as Clip["asset"];
			const changing = edit.updateClip(...at("lead"), { asset: other, length: "auto" });
			await settled();
			const read = edit.files.length("https://example.com/film.mp4");
			arrive("film");
			await read;
			arrive("other");
			await changing;
			expect(starts()).toEqual([10, 11, 13.5]);
		});

		it("takes a wipe along that was moved under it, and leaves one that was moved away", async () => {
			await mount([image("other", 0, 4), image("photo", 4, 4), luma("in", 5, 0.5), luma("out", 7.5, 0.5)]);
			const before = snapshot();
			await edit.updateClip(...at("in"), { start: 1 });
			const masks = (name: string) =>
				edit.getLumasForClip(edit.getPlayerClip(...at(name))!).map(({ clipConfiguration }) => (clipConfiguration.asset as { src: string }).src);
			expect([masks("other"), masks("photo")]).toEqual([[url("in")], [url("out")]]);

			await edit.updateClip(...at("photo"), { start: 10 });
			expect(starts()).toEqual([10, 1, 13.5]);
			await edit.updateClip(...at("other"), { start: 5 });
			expect(starts()).toEqual([10, 6, 13.5]);

			await edit.undo();
			await edit.undo();
			await edit.undo();
			expect(snapshot()).toBe(before);
			await edit.updateClip(...at("photo"), { start: 10 });
			expect(starts()).toEqual([10, 11, 13.5]);
		});

		it("takes its wipes along with a merge field's value as it is typed, outside the history", async () => {
			await mount(following());
			await edit.actions.run("merge.set", { find: "LEAD", replace: "3" });
			await edit.updateClip(...at("lead"), { length: "{{ LEAD }}" as never });
			const [before, steps] = [snapshot(), historyLength()];
			edit.updateMergeFieldValueLive("LEAD", "5");
			expect([starts(), written(), historyLength()]).toEqual([[7, 7, 10.5], [7, 10.5], steps]);
			edit.updateMergeFieldValueLive("LEAD", "3");
			await settled();
			expect(snapshot()).toBe(before);
		});

		it("leaves a wipe that a merge field or an alias holds in place, on the track its clip goes to", async () => {
			const [wipeIn, photo, wipeOut] = wiped();
			await mount(
				[image("other", 0, 2)],
				[{ ...image("lead", 5, 1), alias: "lead" } as Clip],
				[{ ...wipeIn, start: "alias://lead" } as Clip, photo, wipeOut]
			);
			await edit.actions.run("merge.set", { find: "OUT", replace: "8.5" });
			await edit.updateClip(2, find("out").clipIndex, { start: "{{ OUT }}" as never });
			const held = () => ["in", "out"].map(name => [find(name).trackIndex, edit.getDocument()!.templateOf(find(name).clip).start]);
			const photoId = () => edit.getClipId(find("photo").trackIndex, find("photo").clipIndex)!;

			expect(await edit.actions.run("clip.timing", { clipId: photoId(), length: 3 })).toBeUndefined();
			expect(await edit.actions.run("clip.place", { clipId: photoId(), start: 6 })).toBeUndefined();
			await edit.updateClip(2, find("photo").clipIndex, { start: 7 });
			expect([starts(), held()]).toEqual([
				[7, 5, 8.5],
				[
					[2, "alias://lead"],
					[2, "{{ OUT }}"]
				]
			]);
			expect(await edit.actions.run("clip.stepTrack", { clipId: photoId(), direction: -1 })).toBeUndefined();
			expect([find("photo").trackIndex, held()]).toEqual([
				1,
				[
					[1, "alias://lead"],
					[1, "{{ OUT }}"]
				]
			]);
		});
	});
});
