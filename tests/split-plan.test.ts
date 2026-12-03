import { planSplit, type SplitInput, type SplitPlan, type SplitRefusal } from "@core/editing/split-plan";
import { sec } from "@core/timing/types";
import type { Clip, ResolvedClip } from "@schemas";

const IN_POINT_TYPES = new Set(["video", "audio", "caption", "text-to-speech"]);

function input(doc: object, cut: number, timing?: { start: number; length: number }, extra: Partial<SplitInput> = {}): SplitInput {
	const clip = doc as Clip;
	const { type, trim = 0 } = clip.asset as { type: string; trim?: number };
	const resolved = { ...clip, id: "a", start: sec(timing?.start ?? (clip.start as number)), length: sec(timing?.length ?? (clip.length as number)) };
	return {
		clip,
		resolved: resolved as ResolvedClip,
		cut: sec(cut),
		frame: sec(1 / 25),
		isReferenced: false,
		isGenerating: false,
		isTimingBound: false,
		startTrim: t => (IN_POINT_TYPES.has(type) ? trim + t : null),
		...extra
	};
}

function plan(splitInput: SplitInput): SplitPlan {
	const result = planSplit(splitInput);
	if ("refused" in result) throw new Error(result.refused);
	return result;
}

const refusal = (splitInput: SplitInput): string | undefined => (planSplit(splitInput) as SplitRefusal).refused;

const video = { asset: { type: "video", src: "https://example.com/v.mp4", trim: 2, speed: 2 }, start: 5, length: 6 };
const image = { asset: { type: "image", src: "https://example.com/i.jpg" }, start: 0, length: 4 };
const audio = (effect: string) => ({ asset: { type: "audio", src: "https://example.com/a.mp3", effect }, start: 0, length: 4 });

describe("planSplit", () => {
	it("cuts a trimmed, sped-up video so the second half resumes the same source frame", () => {
		const { first, second } = plan(input(video, 8));

		expect(first).toEqual({ length: 3 });
		expect(second).toEqual({ ...video, start: 8, length: 3, asset: { ...video.asset, trim: 5 } });
	});

	it("keeps the first half's id, alias and transition in, and gives the second half none of them", () => {
		const { first, second } = plan(input({ ...image, id: "a", alias: "intro", transition: { in: "fade" } }, 1));

		expect(first).toEqual({ length: 1 });
		expect(second).not.toHaveProperty("id");
		expect(second).not.toHaveProperty("alias");
		expect(second).not.toHaveProperty("transition");
	});

	it("splits a transition into its in on the first half and its out on the second", () => {
		const { first, second } = plan(input({ ...image, transition: { in: "fade", out: "fade" } }, 1));

		expect(first.transition).toEqual({ in: "fade" });
		expect(second.transition).toEqual({ out: "fade" });
	});

	it("drops the transition from the first half when it only had an out", () => {
		const { first, second } = plan(input({ ...image, transition: { out: "wipeLeft" } }, 1));

		expect(first.transition).toBeUndefined();
		expect(second.transition).toEqual({ out: "wipeLeft" });
	});

	it("keeps an end length on the second half", () => {
		const { first, second } = plan(input({ ...image, length: "end" }, 1, { start: 0, length: 4 }));

		expect(first).toEqual({ length: 1 });
		expect(second.length).toBe("end");
	});

	it("keeps an auto length on media whose auto length follows its trim", () => {
		expect(plan(input({ ...video, length: "auto" }, 8, { start: 5, length: 6 })).second.length).toBe("auto");
		expect(plan(input({ ...audio("fadeIn"), length: "auto" }, 1, { start: 0, length: 4 })).second.length).toBe("auto");
	});

	it("writes the remaining length for an auto length that ignores trim", () => {
		expect(plan(input({ ...image, length: "auto" }, 1, { start: 0, length: 3 })).second.length).toBe(2);
	});

	it("leaves the second half untrimmed when the asset has no in-point", () => {
		expect(plan(input(image, 1)).second.asset).not.toHaveProperty("trim");
	});

	it("trims a caption's second half", () => {
		const caption = { asset: { type: "caption", src: "https://example.com/c.srt" }, start: 1, length: 4 };

		expect(plan(input(caption, 3)).second.asset).toMatchObject({ trim: 2 });
	});

	it("restarts the clip effect on both halves", () => {
		const { first, second } = plan(input({ ...image, effect: "zoomIn" }, 1));

		expect(first).not.toHaveProperty("effect");
		expect(second.effect).toBe("zoomIn");
	});

	it("keeps an audio fade in on the first half only", () => {
		const { first, second } = plan(input(audio("fadeIn"), 1));

		expect(first).not.toHaveProperty("asset");
		expect(second.asset).not.toHaveProperty("effect");
	});

	it("moves an audio fade out to the second half", () => {
		const { first, second } = plan(input(audio("fadeOut"), 1));

		expect(first.asset).not.toHaveProperty("effect");
		expect(second.asset).toMatchObject({ effect: "fadeOut" });
	});

	it("turns an audio fade in and out into one fade on each half", () => {
		const { first, second } = plan(input(audio("fadeInFadeOut"), 1));

		expect(first.asset).toMatchObject({ effect: "fadeIn" });
		expect(second.asset).toMatchObject({ effect: "fadeOut" });
	});

	it("splits a video volume fade the same way", () => {
		const { first, second } = plan(input({ ...video, asset: { ...video.asset, volumeEffect: "fadeInFadeOut" } }, 8));

		expect(first.asset).toMatchObject({ volumeEffect: "fadeIn" });
		expect(second.asset).toMatchObject({ volumeEffect: "fadeOut" });
	});

	it("keeps a finished text animation on the first half only", () => {
		const text = { asset: { type: "text", text: "Hi", animation: { preset: "typewriter", duration: 1 } }, start: 0, length: 4 };
		const { first, second } = plan(input(text, 2));

		expect(first).toEqual({ length: 2 });
		expect(second.asset).not.toHaveProperty("animation");
	});

	it("splits rich text without an animation into two clips with the same asset", () => {
		const richText = { asset: { type: "rich-text", text: "Hi", font: { family: "Roboto" } }, start: 1, length: 4 };
		const { first, second } = plan(input(richText, 3));

		expect(first).toEqual({ length: 2 });
		expect(second).toEqual({ ...richText, start: 3, length: 2 });
	});

	it("splits an attached luma at the same cut with its own trim", () => {
		const luma = { asset: { type: "luma", src: "https://example.com/l.mp4", trim: 1 }, start: 5, length: 6 };
		const lumaInput = input(luma, 8);
		const result = plan(input(video, 8, undefined, { luma: { clip: lumaInput.clip, resolved: lumaInput.resolved, startTrim: t => 1 + t } }));

		expect(result.lumaFirst).toEqual({ start: 5, length: 3 });
		expect(result.lumaSecond).toEqual({ ...luma, start: 8, length: 3, asset: { ...luma.asset, trim: 4 } });
	});

	it.each(["auto", "end"])("gives each luma half its content half's numbers when the luma's length is %s", length => {
		const luma = { asset: { type: "luma", src: "https://example.com/l.mp4" }, start: 5, length };
		const lumaInput = input(luma, 8, { start: 5, length: 6 });
		const result = plan(input({ ...video, length: "end" }, 8, { start: 5, length: 6 }, { luma: { ...lumaInput, startTrim: t => t } }));

		expect(result.second.length).toBe("end");
		expect(result.lumaFirst).toEqual({ start: 5, length: 3 });
		expect(result.lumaSecond).toMatchObject({ start: 8, length: 3 });
	});

	describe("refusals", () => {
		it.each([
			["at the clip's start", 5],
			["half a frame from its end", 11 - 0.5 / 25],
			["past its end", 12],
			["not a number", Number.NaN],
			["infinite", Number.POSITIVE_INFINITY],
			["negatively infinite", Number.NEGATIVE_INFINITY]
		])("asks for the playhead inside the clip when the cut is %s", (_, cut) => {
			expect(refusal(input(video, cut))).toBe("Move the playhead inside the clip");
		});

		it("accepts a cut exactly one frame in, despite float error", () => {
			// 0.3 - 0.26 is 0.03999999999999998
			expect(refusal(input({ ...image, start: 0.26 }, 0.3))).toBeUndefined();
		});

		it.each(["rich-caption", "html5", "html", "image-to-video", "title", "luma"])("refuses a %s clip", type => {
			expect(refusal(input({ ...image, asset: { type } }, 1))).toBe("This clip type can't be split");
		});

		it("refuses rich text with an animation", () => {
			const richText = { asset: { type: "rich-text", text: "Hi", animation: { preset: "typewriter" } }, start: 0, length: 4 };

			expect(refusal(input(richText, 2))).toBe("Text with an animation can't be split");
		});

		it("names the clip type before the playhead", () => {
			expect(refusal(input({ ...image, asset: { type: "html5" } }, 9))).toBe("This clip type can't be split");
		});

		it("waits for generation", () => {
			expect(refusal(input(image, 1, undefined, { isGenerating: true }))).toBe("Wait for the clip to finish generating");
		});

		it("refuses a clip another clip links to", () => {
			expect(refusal(input(image, 1, undefined, { isReferenced: true }))).toBe("Another clip is linked to this one");
		});

		it.each([
			["an alias start", { ...image, start: "alias://intro" }, {}],
			["an alias length", { ...image, length: "alias://intro" }, {}],
			["a merge field start", { ...image, start: "{{ START }}" }, {}],
			["a merge field trim", { ...video, asset: { ...video.asset, trim: "{{ TRIM }}" } }, {}],
			["a bound start held as a number", image, { isTimingBound: true }]
		])("refuses %s", (_, clip, extra) => {
			expect(refusal(input(clip, 1, { start: 0, length: 4 }, extra))).toBe("This clip's timing is linked, so it can't be split");
		});

		it("refuses when the attached luma's timing is linked", () => {
			const luma = { asset: { type: "luma", src: "https://example.com/l.mp4" }, start: 5, length: "alias://intro" };
			const lumaInput = input(luma, 8, { start: 5, length: 6 });

			expect(refusal(input(video, 8, undefined, { luma: { ...lumaInput, startTrim: () => null } }))).toBe(
				"This clip's timing is linked, so it can't be split"
			);
		});

		it.each([
			["opacity", { ...image, opacity: [{ from: 0, to: 1, start: 0, length: 1 }] }],
			["a filter value", { ...image, filters: [{ type: "blur", value: [{ from: 0, to: 4, start: 0, length: 1 }] }] }],
			["the asset volume", { ...video, asset: { ...video.asset, volume: [{ from: 0, to: 1, start: 0, length: 1 }] } }],
			["the video speed", { ...video, asset: { ...video.asset, speed: [{ from: 1, to: 2, start: 0, length: 1 }] } }]
		])("refuses keyframes on %s", (_, clip) => {
			expect(refusal(input(clip, clip.start + 1))).toBe("Clips with keyframes can't be split yet");
		});

		it("waits for a text animation still running at the cut", () => {
			const text = { asset: { type: "text", text: "Hi", animation: { preset: "typewriter", duration: 2 } }, start: 0, length: 4 };

			expect(refusal(input(text, 1))).toBe("Split after the text animation finishes");
		});

		it("treats a text animation without a duration as running until 90% of the clip", () => {
			const text = { asset: { type: "text", text: "Hi", animation: { preset: "typewriter" } }, start: 0, length: 10 };

			expect(refusal(input(text, 8))).toBe("Split after the text animation finishes");
			expect(refusal(input(text, 9.5))).toBeUndefined();
		});
	});
});
