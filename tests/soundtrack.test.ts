/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import type { EditConfig } from "@schemas";
import { Howl } from "howler";
import * as pixi from "pixi.js";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

// jsdom plays no sound
jest.mock("howler", () => ({
	Howler: { ctx: { state: "running" }, usingWebAudio: true },
	Howl: function SilentHowl(this: Sound, { src }: { src: string }) {
		const say = (call: string) => () => this.calls.push(call);
		Object.assign(this, {
			src,
			calls: [],
			at: 0,
			level: 1,
			state: () => "loaded",
			playing: () => this.calls.findLast(call => call !== "seek") === "play",
			play: say("play"),
			pause: say("pause"),
			stop: say("stop"),
			unload: say("unload"),
			rate: () => 1,
			duration: () => 100,
			volume: (level = this.level) => {
				this.level = level;
				return level;
			},
			seek: (at?: number) => {
				if (at !== undefined) this.calls.push("seek");
				this.at = at ?? this.at;
				return this.at;
			}
		});
	}
}));

type Sound = Howl & { src: string; calls: string[]; at: number; level: number };
const MUSIC = "https://example.com/music.mp3";
const OTHER = "https://example.com/other.mp3";
/** Never loads */
const BROKEN = "https://example.com/broken.mp3";

const clip = (start: number, more = {}) => ({
	asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } },
	start,
	length: 1,
	...more
});
const PHOTO = { asset: { type: "image", src: "https://example.com/photo.jpg" }, start: 0, length: 1 };
const config = (clips: unknown[], src: string | null = MUSIC): EditConfig =>
	({
		timeline: { tracks: [{ clips }], ...(src && { soundtrack: { src, effect: "fadeOut", volume: 0.8 } }) },
		output: { size: { width: 1280, height: 720 }, format: "mp4" }
	}) as unknown as EditConfig;

let edit: Edit;
/** Every sound asked for, in order */
let sounds: Sound[];
let load: jest.SpyInstance;

const fetched = async (src: string): Promise<Sound | null> => {
	if (!src.endsWith(".mp3") || src === BROKEN) return null;
	return sounds[sounds.push(new Howl({ src }) as Sound) - 1];
};
const unloaded = ({ calls }: Sound) => calls.includes("unload");
const tick = () => edit.update(1, 16 as Parameters<Edit["update"]>[1]);
/** The sources the export would mix */
const mixed = () => edit.getPlayers().flatMap(({ clipConfiguration: { asset } }) => (asset.type === "audio" ? [asset.src] : []));
const kinds = () => edit.getPlayers().map(({ clipConfiguration: { asset } }) => asset.type);
const settled = () =>
	new Promise<void>(resolve => {
		setTimeout(resolve);
	});

beforeEach(async () => {
	sounds = [];
	edit = new Edit(config([clip(0), clip(1)]));
	load = jest.spyOn(edit.assetLoader, "load").mockImplementation(fetched as never);
	// Pixi's cache unloads what no clip holds, and these sounds never went through it
	jest.spyOn(Edit.prototype, "releaseAsset").mockImplementation(src => {
		sounds.find(sound => sound.src === src && !unloaded(sound))?.unload();
	});
	await edit.load();
});

afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
});

it("plays on through an edit, then pauses with it", async () => {
	edit.play();
	tick();
	const before = [...sounds[0].calls];

	await edit.updateClip(0, 0, { opacity: 0.5 });
	tick();
	expect(sounds[0].calls).toEqual(before);
	expect(sounds[0].playing()).toBe(true);

	edit.pause();
	tick();
	expect(sounds.map(sound => sound.playing())).toEqual([false]);
});

it.each<[string, () => Promise<unknown>]>([
	["a clip is changed", () => edit.updateClip(0, 0, { opacity: 0.5 })],
	["a track is added", () => edit.addTrack(1, { clips: [clip(0)] } as never)],
	[
		"a change is undone",
		async () => {
			await edit.addTrack(0, { clips: [clip(0)] } as never);
			await edit.undo();
		}
	],
	["the edit is loaded with the same clips changed", () => edit.loadEdit(config([clip(0, { opacity: 0.5 }), clip(1)]))]
])("starts at the playhead after %s", async (_, change) => {
	await change();
	edit.seek(0.5);
	edit.play();
	tick();

	expect(sounds.map(sound => [sound.playing(), sound.at])).toEqual([[true, 0.5]]);
	expect(mixed()).toEqual([MUSIC]);
});

it.each([
	["grows", 9, 9, 0.4],
	["shrinks", 0.5, 1, 0.8 * (2 / 3)]
])("fades out at the edit's end when the edit %s", async (_, length, at, level) => {
	await edit.updateClip(0, 1, { length });
	edit.seek(at);
	edit.play();
	tick();

	expect(sounds[0].playing()).toBe(true);
	expect(sounds[0].level).toBeCloseTo(level);
	expect(edit.getPlayers().at(-1)!.getEnd()).toBe(edit.totalDuration);
});

it("goes when an edit without one is loaded", async () => {
	edit.play();
	tick();
	await edit.updateClip(0, 0, { opacity: 0.5 });

	await edit.loadEdit(config([clip(0)], null));
	edit.play();
	tick();

	expect(sounds.map(unloaded)).toEqual([true]);
	expect(mixed()).toEqual([]);
});

it("is replaced when the edit loads again", async () => {
	edit.play();
	tick();
	await edit.load();
	tick();

	expect(sounds.map(sound => sound.playing())).toEqual([false, true]);
	expect(mixed()).toEqual([MUSIC]);
});

it("goes when the edit is disposed", async () => {
	edit.play();
	tick();
	await edit.updateClip(0, 0, { opacity: 0.5 });

	edit.dispose();

	expect(sounds.map(unloaded)).toEqual([true]);
	expect(edit.getPlayers()).toEqual([]);
});

it.each([
	["fonts", "https://example.com/font.ttf"],
	["clips", "https://example.com/photo.jpg"]
])("isn't made for an edit disposed while its %s load, nor is any clip", async (_, slow) => {
	jest.spyOn(console, "warn").mockImplementation();
	load.mockImplementation(src => (src.startsWith(slow) ? settled().then(settled) : fetched(src)));
	const next = config([PHOTO], OTHER);
	next.timeline.fonts = [{ src: "https://example.com/font.ttf" }];
	const loading = edit.loadEdit(next);
	await settled();
	edit.dispose();
	await loading;

	expect(sounds).toHaveLength(1);
	expect(kinds()).toEqual([]);
});

it.each<[string, () => unknown]>([
	["", () => {}],
	[" during a load", () => edit.loadEdit(config([clip(0), clip(1)], OTHER))]
])("plays when an edit disposed%s is loaded again", async (_, start) => {
	const loading = start();
	edit.dispose();
	await Promise.all([loading, edit.loadEdit(config([clip(0)]))]);
	edit.play();
	tick();

	expect(sounds.map(sound => sound.playing())).toEqual([false, true]);
	expect(kinds()).toEqual(["shape", "audio"]);
});

it.each([EditEvent.PlaybackPause, InternalEvent.ViewportSizeChanged, EditEvent.DurationChanged])(
	"isn't made for an edit disposed as a load tells of %s, nor is any clip",
	async event => {
		const go = () => {
			edit.getInternalEvents().off(event, go);
			edit.dispose();
		};
		edit.getInternalEvents().on(event, go);
		await edit.loadEdit(config([clip(0)], OTHER));

		expect([sounds.map(unloaded), kinds()]).toEqual([[true], []]);
	}
);

it.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
	[
		"a load, by one that changes a clip",
		() => edit.loadEdit(config([PHOTO, clip(1)], OTHER)),
		() => edit.loadEdit(config([PHOTO, clip(1, { opacity: 0.5 })], OTHER))
	],
	["its first load, by one that changes a clip", () => edit.load(), () => edit.loadEdit(config([clip(0), clip(1, { opacity: 0.5 })], OTHER))],
	[
		"a load, by a change the edit refuses",
		() => edit.loadEdit(config([PHOTO, clip(1)], OTHER)),
		() => edit.updateClip(0, 1, { start: "alias://nope" } as object).catch(() => {})
	]
])("plays when %s, is overtaken while its clips load", async (_, start, next) => {
	jest.spyOn(console, "warn").mockImplementation();
	edit.dispose();
	edit = new Edit(config([clip(0), clip(1)], OTHER));
	load = jest
		.spyOn(edit.assetLoader, "load")
		.mockImplementation(((src: string) => (src.endsWith(".jpg") ? settled().then(settled) : fetched(src))) as never);
	const loading = start();
	await Promise.resolve();
	await Promise.resolve();
	await next();
	await loading;
	edit.play();
	tick();

	expect([mixed(), sounds.map(sound => sound.playing())]).toEqual([[OTHER], [false, true]]);
});

it("is the last edit's when two load at once", async () => {
	await Promise.all([edit.loadEdit(config([clip(0)])), edit.loadEdit(config([clip(0)], OTHER))]);

	expect(sounds).toHaveLength(2);
	expect(mixed()).toEqual([OTHER]);
});

it("fails only its own edit's load when two load at once", async () => {
	const broken = config([clip(0)], BROKEN);
	// Its font keeps it behind the other
	broken.timeline.fonts = [{ src: "https://example.com/font.ttf" }];
	const ends = await Promise.allSettled([edit.loadEdit(config([clip(0)], OTHER)), edit.loadEdit(broken)]);
	await settled();

	expect(ends.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
	expect([edit.getEdit().timeline.soundtrack?.src, mixed()]).toEqual([OTHER, [OTHER]]);
});

it.each([
	["before", ".jpg"],
	["after", ".ttf"]
])("comes with a load under way when one begun after it fails %s its own", async (_, slow) => {
	jest.spyOn(console, "warn").mockImplementation();
	load.mockImplementation(async src => {
		if (src.endsWith(slow)) await settled();
		if (src.endsWith(".ttf")) throw new Error("No font");
		return fetched(src);
	});
	const broken = config([clip(0)]);
	broken.timeline.fonts = [{ src: "https://example.com/font.ttf" }];
	const ends = await Promise.allSettled([edit.loadEdit(config([PHOTO], OTHER)), edit.loadEdit(broken)]);
	await settled();

	expect(ends.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
	expect([edit.getEdit().timeline.soundtrack?.src, mixed()]).toEqual([OTHER, [OTHER]]);
});

it.each([
	[EditEvent.PlaybackPause, () => edit.play()],
	[InternalEvent.ClipBlurred, () => edit.focusClip(0, 0)]
] as const)("is that of an edit loaded, once this one is disposed, as a load tells of %s", async (event, begin) => {
	let last: Promise<void> | undefined;
	begin();
	const go = () => {
		edit.getInternalEvents().off(event, go);
		edit.dispose();
		last = edit.loadEdit(config([clip(0)], OTHER));
	};
	edit.getInternalEvents().on(event, go);
	await edit.loadEdit(config([clip(0), clip(1), clip(2)]));
	await last;

	expect([edit.getEdit().timeline.tracks[0]!.clips.length, kinds(), mixed()]).toEqual([1, ["shape", "audio"], [OTHER]]);
});

it("isn't a track", async () => {
	const read = () => [edit.getTrack(-1), edit.getTrack(1), edit.getClip(1, 0), edit.getTracks().length];
	expect(read()).toEqual([null, null, null, 1]);

	await edit.updateClip(0, 0, { opacity: 0.5 });
	expect(read()).toEqual([null, null, null, 1]);
});

describe("a refused load", () => {
	const refuse = () => expect(edit.loadEdit(config([clip(0)], BROKEN))).rejects.toThrow(BROKEN);

	it("brings the soundtrack back", async () => {
		await refuse();
		await settled();
		edit.play();
		tick();

		expect(sounds.map(sound => sound.playing())).toEqual([false, true]);
		expect(mixed()).toEqual([MUSIC]);
		expect(edit.getPlayers().at(-1)!.getEnd()).toBe(2);
	});

	it("leaves the soundtrack alone when the clips never went", async () => {
		const next = config([clip(0, { opacity: 0.5 }), clip(1)]);
		next.timeline.background = "{{ NOT_A_COLOUR }}";
		await expect(edit.loadEdit(next)).rejects.toThrow();
		edit.play();
		tick();

		expect(sounds.map(sound => sound.playing())).toEqual([true]);
	});

	it("brings back no soundtrack to an edit that had none", async () => {
		await edit.loadEdit(config([clip(0), clip(1)], null));
		await refuse();
		await settled();

		expect(mixed()).toEqual([]);
	});

	it("says so when the soundtrack can't be brought back", async () => {
		const warn = jest.spyOn(console, "warn").mockImplementation();
		load.mockResolvedValue(null);

		await refuse();
		await settled();

		expect(warn).toHaveBeenCalledWith(expect.stringContaining("soundtrack"), expect.objectContaining({ message: expect.stringContaining(MUSIC) }));
	});

	it("keeps a soundtrack still on its way back out of the next edit", async () => {
		let arrive = () => {};
		const arrival = new Promise<void>(resolve => {
			arrive = resolve;
		});
		load.mockImplementation(src => (src === MUSIC ? arrival.then(() => fetched(src)) : fetched(src)));
		await refuse();

		await edit.loadEdit(config([clip(0)], OTHER));
		arrive();
		await settled();
		edit.play();
		tick();

		expect(sounds.map(sound => sound.playing())).toEqual([false, true, false]);
		expect(mixed()).toEqual([OTHER]);
	});

	it.each<[string, () => unknown, string[]]>([
		["", () => {}, []],
		[" and loaded again", () => edit.loadEdit(config([clip(0)], OTHER)), [OTHER]]
	])("brings nothing back to an edit disposed%s since", async (_, again, playing) => {
		let arrive = () => {};
		const arrival = new Promise<void>(resolve => {
			arrive = resolve;
		});
		load.mockImplementation(src => (src === BROKEN ? arrival.then(() => null) : fetched(src)));
		const loading = edit.loadEdit(config([clip(0)], BROKEN));
		await settled();
		edit.dispose();
		await again();
		const loaded = edit.getEdit();
		arrive();
		await loading;
		await settled();

		expect([mixed(), edit.getEdit()]).toEqual([playing, loaded]);
	});

	it("keeps a matte on its clip", async () => {
		const matte = clip(0, { asset: { type: "luma", src: "https://example.com/matte.jpg" } });
		await edit.loadEdit(config([clip(0), matte, clip(1)]));
		const [content, luma] = [edit.getClipId(0, 0), edit.getClipId(0, 1)!];
		expect(edit.getContentClipIdForLuma(luma)).toBe(content);

		await refuse();

		expect(edit.getContentClipIdForLuma(luma)).toBe(content);
	});
});
