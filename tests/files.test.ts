/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import type { Clip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const SONG = "https://example.com/song.mp3";
const FILM = "https://example.com/film.mp4";
const PHOTO = "https://example.com/photo.jpg";

interface Served {
	duration?: number;
	width?: number;
	height?: number;
}
/** What is at each URL. A picture has no duration, a sound no size, and any other URL fails. */
let served: Record<string, Served>;
/** The URL each `<video>` was given */
let probed: string[];
let edit: Edit;

const fileOf = (element: Element) => served[element.getAttribute("src")?.split("?")[0] ?? ""];
function read(value: (file?: Served) => unknown) {
	return function get(this: Element) {
		return value(fileOf(this));
	};
}
const tell = (element: Element, ...events: string[]) => setTimeout(() => events.forEach(type => element.dispatchEvent(new Event(type))));

// jsdom loads no media
const times = new WeakMap<Element, number>();
Object.defineProperties(HTMLVideoElement.prototype, {
	src: {
		set(this: HTMLVideoElement, src: string) {
			this.setAttribute("src", src);
			probed.push(src.split("?")[0]!);
			tell(this, ...(fileOf(this)?.duration ? ["loadedmetadata", "loadeddata"] : ["error"]));
		}
	},
	load: { value() {} },
	readyState: { value: 4 },
	duration: { get: read(file => file?.duration ?? NaN) },
	videoWidth: { get: read(file => file?.width ?? 0) },
	videoHeight: { get: read(file => file?.height ?? 0) },
	currentTime: {
		get(this: HTMLVideoElement) {
			return times.get(this) ?? 0;
		},
		set(this: HTMLVideoElement, time: number) {
			times.set(this, time);
			tell(this, "seeked");
		}
	}
});
Object.defineProperties(HTMLImageElement.prototype, {
	src: {
		set(this: HTMLImageElement, src: string) {
			this.setAttribute("src", src);
			tell(this, fileOf(this) && !fileOf(this)!.duration ? "load" : "error");
		}
	},
	naturalWidth: { get: read(file => file?.width) },
	naturalHeight: { get: read(file => file?.height) }
});
const drawn = new WeakMap<HTMLCanvasElement, string>();
HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement) {
	return {
		drawImage: (video: HTMLVideoElement, ...[, , width, height]: number[]) => drawn.set(this, `${width}x${height} at ${video.currentTime}`)
	};
} as never;
HTMLCanvasElement.prototype.toDataURL = function toDataURL() {
	return drawn.get(this) ?? "data:,";
};

/** Has every file decode to these channels, eight samples a second */
const decodeTo = (...channels: number[][]) => {
	globalThis.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) })) as never;
	globalThis.OfflineAudioContext = jest.fn(() => ({
		decodeAudioData: async () => ({
			duration: channels[0]!.length / 8,
			numberOfChannels: channels.length,
			getChannelData: (at: number) => Float32Array.from(channels[at]!)
		})
	})) as never;
};

const autoClip = { asset: { type: "audio", src: SONG }, start: 0, length: "auto" } as Clip;
const open = async (clip = { asset: { type: "image", src: PHOTO }, start: 0, length: 1 } as Clip): Promise<Studio["files"]> => {
	edit = new Edit({ timeline: { tracks: [{ clips: [clip] }] }, output: { size: { width: 1280, height: 720 }, format: "mp4" } });
	await edit.load();
	return edit.use({ name: "acme-files", setup: studio => studio.files });
};
const lengthOfClip = (clipIndex: number) => edit.getPlayerClip(0, clipIndex)!.getLength();

beforeEach(() => {
	served = {};
	probed = [];
	globalThis.fetch = jest.fn(async () => ({ ok: false })) as never;
});
afterEach(() => edit.dispose());

it("measures a file once, for `length` and for an auto clip", async () => {
	served = { [SONG]: { duration: 12 } };
	const files = await open();
	const [length] = await Promise.all([files.length(SONG), files.length(SONG), edit.addClip(0, { ...autoClip, start: 1 } as Clip)]);
	await edit.whenSettled();

	expect([length, await files.length(SONG), edit.files.knownLength(SONG), lengthOfClip(1)]).toEqual([12, 12, 12, 12]);
	expect(probed).toEqual([SONG]);
});

it("gives undefined for a file that can't be read, and tries it again", async () => {
	const files = await open(autoClip);
	const askAll = () => Promise.all([files.length(SONG), files.size(SONG), files.frame(SONG, { time: 0, height: 72 }), files.wave(SONG)]);
	const before = [await askAll(), edit.files.knownLength(SONG), lengthOfClip(0)];
	served = { [SONG]: { duration: 12, width: 640, height: 360 } };
	decodeTo([1]);

	expect(before).toEqual([[undefined, undefined, undefined, undefined], undefined, 3]);
	expect(await askAll()).toEqual([12, { width: 640, height: 360 }, "128x72 at 0", expect.objectContaining({ length: 0.125 })]);
	expect(lengthOfClip(0)).toBe(12);
});

it("takes the decoded length of a recording that doesn't say how long it is", async () => {
	served = { [SONG]: { duration: Infinity } };
	decodeTo(Array(60).fill(0.5));
	const files = await open(autoClip);

	expect([lengthOfClip(0), await files.length(SONG), (await files.wave(SONG))?.length]).toEqual([7.5, 7.5, 7.5]);
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("shows each of the frames asked for at once at its own time, from one video that goes with the edit", async () => {
	served = { [FILM]: { duration: 10, width: 1920, height: 1080 } };
	const files = await open();
	const strip = (...asked: [time: number, height: number][]) => Promise.all(asked.map(([time, height]) => files.frame(FILM, { time, height })));
	const make = jest.spyOn(document, "createElement");

	expect(await strip([4, 90], [0, 90], [0.04, 90], [4, 180])).toEqual(["160x90 at 4", "160x90 at 0", "160x90 at 0.04", "320x180 at 4"]);
	expect(await strip([8, 90], [2, 90])).toEqual(["160x90 at 8", "160x90 at 2"]);
	expect(probed).toEqual([FILM]);
	const video = make.mock.results.map(({ value }) => value).find(element => element instanceof HTMLVideoElement)!;
	make.mockRestore();

	edit.dispose();
	expect(await strip([6, 90])).toEqual([undefined]);
	expect([video.hasAttribute("src"), probed]).toEqual([false, [FILM]]);
});

it("gives a picture's or a video's own size, and none for a sound", async () => {
	served = { [PHOTO]: { width: 800, height: 600 }, [FILM]: { duration: 10, width: 1920, height: 1080 }, [SONG]: { duration: 12 } };
	const files = await open();

	expect(await Promise.all([PHOTO, FILM, SONG].map(files.size))).toEqual([{ width: 800, height: 600 }, { width: 1920, height: 1080 }, undefined]);
});

it("draws a wave with a point for each twentieth of a second, up to 4,000", async () => {
	// Two seconds, silent on the left, whose second half is loud on the right
	decodeTo(Array(16).fill(0), [...Array(8).fill(0), ...Array(8).fill(-1)]);
	const files = await open();
	const wave = await files.wave(SONG);
	const [first, last] = [wave!.path.slice(1).split("L")[0], wave!.path.split("L")[39]];
	decodeTo(Array(8 * 3600).fill(0));

	expect([wave?.points, wave?.length, first, last]).toEqual([40, 2, "0 0.96", "39 0.20"]);
	expect(await files.wave(FILM)).toMatchObject({ points: 4000, length: 3600 });
});
