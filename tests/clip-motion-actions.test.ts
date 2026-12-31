import { TransitionPresetBuilder } from "@animations/transition-preset-builder";
import { Edit } from "@core/edit-session";
import type { Motion } from "@core/editing/motion";
import type { Studio } from "@core/plugins";
import { type Clip, ClipSchema, type ResolvedClip, TransitionSchema } from "@schemas";
import * as pixi from "pixi.js";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// Pixi reports the plain text that stands in for rich text as deprecated
pixi.deprecation.quiet = true;

type Side = "in" | "out";
const NAMES = TransitionSchema.shape.in.unwrap().options;
const image = (more: object = {}) => ({ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 5, ...more }) as Clip;
const words = (animation: object) => image({ asset: { type: "rich-text", text: "Hi", animation } });

describe("clip.motion", () => {
	let edit: Edit;
	let studio: Studio;
	/** The first clip */
	let clipId: string;

	async function open(...clips: Clip[]): Promise<void> {
		edit?.dispose();
		edit = new Edit({ timeline: { tracks: clips.map(clip => ({ clips: [clip] })) }, output: { size: { width: 1920, height: 1080 }, format: "mp4" } });
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
		studio = edit.use<Studio>({ name: "acme-motions", setup: given => given });
	}
	const saved = (track = 0) => edit.getEdit().timeline.tracks[track].clips[0];
	const run = (payload: object) => studio.actions.run("clip.motion", { clipId, ...payload });
	const motion = (id = clipId) => studio.clips.describe(id)?.motion;

	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("changes only the parts it gives", async () => {
		await open(
			words({ preset: "shift", direction: "up", duration: 2 }),
			image(),
			image({ asset: { type: "audio", src: "https://example.com/a.mp3" } })
		);
		await run({ in: { style: "slide", way: "left", speed: "fast" }, out: null });
		expect(saved()).toEqual({ ...words({ preset: "shift", direction: "up", duration: 2 }), transition: { in: "slideLeftFast" } });

		await run({ words: { preset: "typewriter" }, slow: { style: "slide", way: "up" } });
		expect(saved()).toEqual({ ...words({ preset: "typewriter", duration: 2 }), transition: { in: "slideLeftFast" }, effect: "slideUp" });
		expect(motion()).toEqual({
			in: { style: "slide", way: "left", speed: "fast" },
			slow: { style: "slide", way: "up" },
			words: { preset: "typewriter", duration: 2 }
		});

		// A style goes its first way unless told, and a zoom goes no way and at one speed
		const moving = studio.actions.live("clip.motion");
		moving.show({ clipId, in: { style: "wipe", speed: "slow" }, slow: { style: "slide" } });
		moving.show({ clipId, in: { style: "zoom", speed: "slow" }, out: { style: "wipe" }, slow: { style: "zoomIn", way: "left", speed: "slow" } });
		await moving.commit();
		expect(saved()).toMatchObject({ transition: { in: "zoom", out: "wipeLeft" }, effect: "zoomInSlow" });

		await run({ in: null, out: null, slow: null, words: null });
		expect([saved(), motion()]).toEqual([image({ asset: { type: "rich-text", text: "Hi" } }), {}]);

		const [picture, sound] = [1, 2].map(track => edit.getClipId(track, 0)!);
		expect([
			await run({ clipId: picture, words: { preset: "shift" } }),
			await run({ words: { duration: 1 } }),
			await run({ in: { style: "wipe", way: "up" } }),
			await run({ clipId: sound, in: { style: "fade" } }),
			await run({ clipId: picture, in: null })
		]).toEqual([
			"Only words can move by the letter",
			"Choose how the words move first",
			"This motion doesn't go up",
			"Only what shows can move",
			"Nothing changed"
		]);
		expect([saved(1), motion(picture), motion(sound)]).toEqual([image(), {}, null]);
	});

	it("takes all motion off any clip, and leaves an animation that isn't of a rich text's words", async () => {
		const captions = { asset: { type: "rich-caption", src: "https://example.com/a.srt", animation: { style: "karaoke" } } };
		jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(""));
		jest.spyOn(console, "error").mockImplementation(); // No captions load here
		const moving = { transition: { in: "fade" }, effect: "zoomIn" };
		await open(image(moving), image({ ...captions, ...moving }));
		const none = { in: null, out: null, slow: null, words: null };
		const reasons = [await run(none), await run({ clipId: edit.getClipId(1, 0)!, ...none }), await run({ words: null })];

		expect([reasons, saved(), saved(1)]).toEqual([[undefined, undefined, "Nothing changed"], image(), image(captions)]);
	});

	it("asks about each side by itself, and leaves no empty transition", async () => {
		await open(image({ transition: { in: "fade" } }));
		edit.use({
			name: "acme-lock",
			setup: ({ actions }) =>
				actions.wrap<{ path: string }>("clip.set", next => ({
					...next,
					can: payload => (payload.path === "transition.in" ? "The template fixes how it enters" : next.can?.(payload))
				}))
		});
		expect([await run({ in: { style: "zoom" } }), await run({ in: null }), await run({ out: { style: "reveal" } })]).toEqual([
			"The template fixes how it enters",
			"The template fixes how it enters",
			undefined
		]);
		expect(saved().transition).toEqual({ in: "fade", out: "reveal" });

		await run({ out: null });
		edit.removePlugin("acme-lock");
		await run({ in: null });
		expect(saved()).toEqual(image());
	});

	it("keeps a transition's own length while only its style or way changes", async () => {
		const own = { in: "slideLeftSlow", inLength: 3, out: "fade", outLength: 2 } as const;
		await open(image({ transition: own }));

		await run({ in: { style: "slide", way: "up", speed: "slow" } });
		expect(saved().transition).toEqual({ ...own, in: "slideUpSlow" });
		await run({ in: { style: "slide", way: "up" }, out: null });
		expect(saved().transition).toEqual({ in: "slideUp" });

		await edit.undo();
		// A zoom has one speed, so none was chosen
		await run({ in: { style: "zoom" }, out: { style: "fade" } });
		expect(saved().transition).toEqual({ in: "zoom", inLength: 3, out: "fade" });
	});

	it("gives each transition the seconds that the preview plays", async () => {
		await open(image());
		const played = (name: string, side: Side) => {
			const phase = new TransitionPresetBuilder({
				...image(),
				id: "a",
				transition: { [side]: name } as Clip["transition"]
			} as ResolvedClip).buildRelative()[side];
			const times = Object.values(phase).flatMap(points => (Array.isArray(points) ? points.map(({ time }) => time) : []));
			return Math.max(...times) - Math.min(...times);
		};
		const given = (name: string) => {
			const [, style, speed] = /^([a-z]+).*?(Slow|Fast)?$/.exec(name)!;
			const { seconds } = studio.motion.transitions[style as Motion["style"]];
			return seconds * (speed ? { Slow: 2, Fast: 0.5 }[speed]! : 1);
		};
		const moving = NAMES.filter(name => name !== "none");
		(["in", "out"] as const).forEach(side => {
			expect(moving.map(name => [name, played(name, side)])).toEqual(moving.map(name => [name, expect.closeTo(given(name))]));
		});
	});

	it("reads each transition back as it was written, or leaves it alone", async () => {
		const effects = ClipSchema.shape.effect.unwrap().options;
		const clips = NAMES.map((name, index) => image({ transition: { in: name, out: name }, effect: effects[index % effects.length] }));
		await open(...clips);
		const ids = NAMES.map((_, track) => edit.getClipId(track, 0)!);
		const all = (payload: (index: number) => object) => Promise.all(ids.map((id, index) => run({ clipId: id, ...payload(index) })));
		const now = () => ids.map((_, track) => saved(track));
		const before = ids.map(id => motion(id)!);
		expect(before.map(({ in: enters, out, slow }, index) => [NAMES[index], !!enters, !!out, !!slow])).toEqual(
			NAMES.map(name => [name, name !== "none", name !== "none", true])
		);

		await all(index => before[index]);
		expect(now()).toEqual(clips);
		await all(() => ({ in: null }));
		expect(now().map(({ transition }) => transition)).toEqual(NAMES.map(name => ({ out: name })));

		await all(() => ({ out: null, slow: null }));
		await all(index => before[index]);
		expect(ids.map(id => motion(id))).toEqual(before);
	});
});
