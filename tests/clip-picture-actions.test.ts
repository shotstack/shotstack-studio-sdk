/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { faded } from "@core/editing/fades";
import type { Studio } from "@core/plugins";
import { sec } from "@core/timing/types";
import type { Clip, MergeField } from "@schemas";

import { frames, mountStudio } from "./helpers/studio-canvas";

// earcut is ESM-only, which jest cannot require
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));
jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const url = (name: string) => `https://example.com/${name}`;
/** How long each file lasts. jsdom loads no media, and any other can't be read. */
const LASTS: Record<string, number> = { "film.mp4": 10, "short.mp4": 3, "short.mp3": 3 };
const names = new WeakMap<HTMLVideoElement, string>();
Object.defineProperties(HTMLVideoElement.prototype, {
	src: {
		set(this: HTMLVideoElement, src: string) {
			const name = new URL(src).pathname.slice(1);
			names.set(this, name);
			setTimeout(() => this.dispatchEvent(new Event(name in LASTS ? "loadedmetadata" : "error")));
		}
	},
	duration: {
		get(this: HTMLVideoElement) {
			return LASTS[names.get(this)!];
		}
	}
});

const clip = (type: string, name: string, more: object = {}, rest: object = {}) =>
	({ asset: { type, src: url(name), ...more }, start: 0, length: 4, ...rest }) as Clip;

let edit: Edit;
let studio: Studio;

const use = (made: Edit) =>
	made.use({
		name: "acme-picture",
		setup: given => {
			studio = given;
		}
	});
const saved = (track = 0) => edit.getEdit().timeline.tracks[track].clips;

beforeEach(() => {
	jest.spyOn(console, "warn").mockImplementation(); // No video loads here
});
afterEach(() => {
	edit?.dispose();
	jest.restoreAllMocks();
});

describe("clip.replace", () => {
	async function open(tracks: Clip[][], merge: MergeField[] = []): Promise<void> {
		edit?.dispose();
		edit = new Edit({
			timeline: { tracks: tracks.map(clips => ({ clips })) },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" },
			merge
		});
		await edit.load();
		use(edit);
	}
	const replace = (type: string, name: string, track = 0) =>
		studio.actions.run("clip.replace", { clipId: edit.getClipId(track, 0), type, src: url(name) });
	/** What the first clip becomes, before an undo puts it back */
	const after = async (type: string, name: string) => {
		const before = saved();
		const refused = await replace(type, name);
		const [became] = saved();
		if (refused === undefined) await edit.undo();
		expect(saved()).toEqual(before);
		return refused ?? became;
	};

	it("another file takes a clip's place for as long as it can, with nothing of the old type of file", async () => {
		const rest = { fit: "contain", scale: 0.5, transition: { in: "fade" } };
		await open([[clip("video", "film.mp4", { trim: 2, volume: 0.5, crop: { left: 0.1 } }, rest)]]);
		expect(await after("image", "next.jpg")).toEqual(clip("image", "next.jpg", { crop: { left: 0.1 } }, rest));
		expect(await after("video", "short.mp4")).toEqual(clip("video", "short.mp4", { volume: 0.5, crop: { left: 0.1 } }, { ...rest, length: 3 }));
		expect(await after("video", "lost.mp4")).toEqual(clip("video", "lost.mp4", { volume: 0.5, crop: { left: 0.1 } }, rest));

		// A new file would set the length again
		await open([[clip("video", "film.mp4", { trim: 2, speed: 2 }, { length: "auto" })]]);
		expect(await after("image", "next.jpg")).toEqual(clip("image", "next.jpg", {}, { length: 8 }));
		expect(await after("video", "short.mp4")).toEqual(clip("video", "short.mp4", { speed: 2 }, { length: 1.5 }));

		// A render makes a prompt's file again, in place of the one beside it
		await open([[clip("image", "hat.jpg", { prompt: "A red hat", model: "acme", crop: { top: 0.2 } }, { length: "end" })], [clip("image", "a.jpg")]]);
		expect(await after("image", "next.jpg")).toEqual(clip("image", "next.jpg", { crop: { top: 0.2 } }, { length: "end" }));
	});

	it("a sound gives way only to a sound, and a clip with captions only to a video", async () => {
		const said = clip("video", "film.mp4", {}, { alias: "said" });
		const captions = { asset: { type: "rich-caption", src: "alias://said" }, start: 0, length: 4 } as Clip;
		await open([
			[clip("audio", "a.mp3")],
			[clip("video", "film.mp4")],
			[clip("luma", "matte.jpg"), clip("image", "a.jpg")],
			[{ asset: { type: "adjustment" }, start: 0, length: 4 }]
		]);
		const refusal = (track: number, type: string) => studio.actions.can("clip.replace", { clipId: edit.getClipId(track, 0), type });
		const [sound, picture] = ["A sound can only give way to a sound", "A picture can't give way to a sound"];
		expect([refusal(0, "audio"), refusal(0, "image"), refusal(1, "audio"), refusal(1, "image")]).toEqual([undefined, sound, picture, undefined]);
		expect([refusal(2, "image"), refusal(3, "image")]).toEqual(Array(2).fill("Only a picture, a video or a sound can be replaced"));
		expect(refusal(1, "luma")).toBe('Give type as "image", "video" or "audio"');

		await open([[said], [captions]]);
		expect([refusal(0, "image"), refusal(0, "video")]).toEqual(["This clip has captions, so it needs a video", undefined]);

		await open([[clip("image", "a.jpg", { src: "{{ PHOTO }}" })]], [{ find: "PHOTO", replace: url("a.jpg") }]);
		expect(await after("image", "next.jpg")).toBe("Merge field: {{ PHOTO }}");
	});

	it("a clip whose new file is shorter ends with it, and its matte does too", async () => {
		const fading = (length: number) => ({ volume: faded({ level: 1, in: 0, out: 1 }, length) });
		const matte = (length: number) => clip("luma", "matte.mp4", {}, { start: 1, length });
		await open([
			[clip("video", "film.mp4", { trim: 2, ...fading(4) }, { start: 1 }), matte(4), clip("luma", "wipe.jpg", {}, { start: 4.5, length: 0.5 })],
			[clip("audio", "a.mp3", fading(4))]
		]);
		const before = edit.getEdit();

		await replace("video", "short.mp4");
		expect(saved()).toEqual([
			clip("video", "short.mp4", fading(3), { start: 1, length: 3 }),
			matte(3),
			clip("luma", "wipe.jpg", {}, { start: 3.5, length: 0.5 })
		]);
		await replace("audio", "short.mp3", 1);
		expect(saved(1)).toEqual([clip("audio", "short.mp3", fading(3), { length: 3 })]);

		await edit.undo();
		await edit.undo();
		expect([edit.getEdit(), edit.canUndo]).toEqual([before, false]);
	});
});

describe("clip.align", () => {
	let canvas: Canvas;
	const align = (to: string) => studio.actions.run("clip.align", { clipId: edit.getClipId(0, 0), to });

	/** A 50 by 100 picture, as half of it is cut off, in a frame of 1280 by 720 */
	async function open(more: object = {}): Promise<void> {
		({ edit, canvas } = await mountStudio(use));
		canvas.setZoom(1);
		await edit.addTrack(0, { clips: [clip("image", "a.jpg", { crop: { left: 0.5 } }, { fit: "none", ...more })] });
		await edit.whenSettled();
	}
	/** Where the clip is drawn: the space to its left, its right, its top and its bottom */
	const spaces = () => {
		frames(canvas, 2);
		const { left, top, right, bottom } = edit.getPlayerClip(0, 0)!.getContentContainer().getBounds();
		const { frame } = studio.canvas.bounds()!;
		return [left - frame.left, frame.left + 1280 - right, top - frame.top, frame.top + 720 - bottom];
	};
	const near = (...values: number[]) => values.map(value => expect.closeTo(value, 1));
	const offset = () => saved()[0].offset;

	afterEach(() => canvas?.dispose());

	it("a turned and scaled clip lines up with each edge by what shows", async () => {
		const transform = { rotate: { angle: 30 }, skew: { x: 20 }, flip: { horizontal: true } };
		// Twice its size at 1 second
		await open({ position: "topRight", scale: [{ from: 1, to: 3, start: 0, length: 2, interpolation: "linear" }], transform });
		edit.seek(sec(1));
		const [left, right, top, bottom] = spaces();
		const [across, down] = [left + right, top + bottom];
		// Turned and skewed, it takes more than its own 100 by 200
		expect([1280 - across, 720 - down]).toEqual(near(121.3, 247));

		const after = async (to: string) => {
			await align(to);
			return spaces();
		};
		// Only the way that was asked
		expect(await after("left")).toEqual(near(0, across, top, bottom));
		expect(await after("center")).toEqual(near(across / 2, across / 2, top, bottom));
		expect(await after("right")).toEqual(near(across, 0, top, bottom));
		expect(await after("top")).toEqual(near(across, 0, 0, down));
		expect(await after("middle")).toEqual(near(across, 0, down / 2, down / 2));
		expect(await after("bottom")).toEqual(near(across, 0, down, 0));
	});

	it("an adjustment clip lines up too, as it covers its own part of the frame", async () => {
		await open();
		await edit.addTrack(0, { clips: [{ asset: { type: "adjustment" }, start: 0, length: 4, scale: 0.5 }] });
		expect(await align("left")).toBeUndefined();
		expect(offset()?.x).toBeCloseTo(-0.25);
	});

	it("the same button gives the same place, whatever is under way", async () => {
		await open();
		await align("left");
		const still = offset();
		expect(await align("left")).toBe("Nothing changed");

		await edit.updateClip(0, 0, { offset: { x: 0, y: 0 }, transition: { in: "slideRight" }, effect: "zoomIn" });
		// The second is worked out once the first has landed
		expect(await Promise.all([align("left"), align("left")])).toEqual([undefined, "Nothing changed"]);
		expect(offset()).toEqual(still);
	});

	it("a clip that pans lines up across the way it goes, as big as the pan makes it", async () => {
		await open({ effect: "slideLeft", scale: 0.5 });
		const can = (to: string) => studio.actions.can("clip.align", { clipId: edit.getClipId(0, 0), to });
		const refusal = "This clip pans that way. Take its slow motion off to line it up";
		expect(["left", "center", "right", "top"].map(can)).toEqual([refusal, refusal, refusal, undefined]);

		await align("top");
		expect(spaces()[2]).toBeCloseTo(0, 1);
		await align("bottom");
		expect(spaces()[3]).toBeCloseTo(0, 1);
		expect(offset()).toEqual({ x: expect.closeTo(0), y: expect.any(Number) });

		await edit.updateClip(0, 0, { effect: "slideUpFast" });
		expect(["left", "top", "middle", "bottom"].map(can)).toEqual([undefined, refusal, refusal, refusal]);
	});

	it("a clip with a keyframed position refuses, as does one that a plugin keeps in place", async () => {
		await open({ offset: { x: [{ from: 0, to: 0.1, start: 0, length: 1 }], y: 0 } });
		const can = (to?: string) => studio.actions.can("clip.align", { clipId: edit.getClipId(0, 0), to });
		expect(can("top")).toBe("Position is keyframed");

		await edit.updateClip(0, 0, { offset: { x: 0, y: 0 } });
		expect([can("top"), can("centre")]).toEqual([undefined, 'Give to as "left", "center", "right", "top", "middle" or "bottom"']);
		studio.actions.wrap("clip.move", next => ({ ...next, can: () => "Locked" }));
		expect([can("top"), await align("top")]).toEqual(["Locked", "Locked"]);

		await edit.updateClip(0, 0, { asset: { type: "luma", src: url("matte.jpg") } } as Partial<Clip>);
		expect(can("top")).toBe("Only what shows can be aligned");
	});
});
