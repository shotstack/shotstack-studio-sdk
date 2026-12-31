import { CurveInterpolator } from "@animations/curve-interpolator";
import { KeyframeBuilder } from "@animations/keyframe-builder";
import { planSplit, splitTweens, type SplitInput, type SplitPlan, type SplitRefusal } from "@core/editing/split-plan";
import { sec } from "@core/timing/types";
import type { Clip, ResolvedClip, Tween } from "@schemas";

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

	it("keeps each transition's length with it", () => {
		const { first, second } = plan(input({ ...image, transition: { in: "fade", inLength: 0.3, out: "zoom", outLength: 0.7 } }, 1));

		expect(first.transition).toEqual({ in: "fade", inLength: 0.3 });
		expect(second.transition).toEqual({ out: "zoom", outLength: 0.7 });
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
		const result = plan(input(video, 8, undefined, { lumas: [{ clip: lumaInput.clip, resolved: lumaInput.resolved, startTrim: t => 1 + t }] }));

		expect(result.lumas[0].first).toEqual({ start: 5, length: 3 });
		expect(result.lumas[0].second).toEqual({ ...luma, start: 8, length: 3, asset: { ...luma.asset, trim: 4 } });
	});

	it.each(["auto", "end"])("gives each luma half its content half's numbers when the luma's length is %s", length => {
		const luma = { asset: { type: "luma", src: "https://example.com/l.mp4" }, start: 5, length };
		const lumaInput = input(luma, 8, { start: 5, length: 6 });
		const result = plan(input({ ...video, length: "end" }, 8, { start: 5, length: 6 }, { lumas: [{ ...lumaInput, startTrim: t => t }] }));

		expect(result.second.length).toBe("end");
		expect(result.lumas[0].first).toEqual({ start: 5, length: 3 });
		expect(result.lumas[0].second).toMatchObject({ start: 8, length: 3 });
	});

	describe("keyframes", () => {
		const splitOpacity = (tweens: object[], cut: number) => plan(input({ ...image, opacity: tweens }, cut));
		const valueAt = (value: unknown, time: number) => new KeyframeBuilder(value as number | Tween[]).getValue(time);
		const get = (value: unknown, path: (string | number)[]) =>
			path.reduce<unknown>((node, key) => (node as Record<string | number, unknown> | undefined)?.[key], value);

		// a fade in and a fade out three seconds apart, with a gap between them
		const fadeIn = { start: 0, length: 1, from: 0, to: 1 };
		const fadeOut = { start: 3, length: 1, from: 0, to: 1 };

		it("splits a constant tween as it is", () => {
			const tween = { start: 0, length: 4, from: 0, to: 1, interpolation: "constant" };
			const { first, second } = splitOpacity([tween], 1);

			expect(first.opacity).toEqual([{ ...tween, length: 1 }]);
			expect(second.opacity).toEqual([{ ...tween, length: 3 }]);
		});

		it("splits a bezier tween at its eased value and keeps the easing on both pieces", () => {
			const tween = { start: 0, length: 4, from: 0, to: 1, interpolation: "bezier", easing: "easeInOut" };
			const curve = new CurveInterpolator();
			const eased = curve.getValue(0, 1, 0.25, curve.getHandles("easeInOut"));
			const { first, second } = splitOpacity([tween], 1);

			expect(eased).toBeLessThan(0.2);
			expect(first.opacity).toEqual([{ ...tween, length: 1, to: eased }]);
			expect(second.opacity).toEqual([{ ...tween, length: 3, from: eased }]);
		});

		it("leaves a bezier tween wholly on one side as it is, holding its value on the other", () => {
			const tween = { start: 2, length: 1, from: 0.2, to: 1, interpolation: "bezier", easing: "easeOut" };
			const before = splitOpacity([tween], 1);
			const after = splitOpacity([tween], 3.5);

			expect(before.first.opacity).toBe(0.2);
			expect(before.second.opacity).toEqual([{ ...tween, start: 1 }]);
			expect(after.first).toEqual({ length: 3.5 });
			expect(after.second.opacity).toBe(1);
		});

		it("cuts between adjacent tweens without adding one", () => {
			const a = { start: 0, length: 2, from: 0, to: 1 };
			const b = { start: 2, length: 2, from: 0.5, to: 0 };
			const { first, second } = splitOpacity([a, b], 2);

			expect(first.opacity).toEqual([a]);
			expect(second.opacity).toEqual([{ ...b, start: 0 }]);
		});

		describe("in the gap between two tweens", () => {
			it("bridges a linear gap to the cut on the first half and from it on the second", () => {
				const { first, second } = splitOpacity([fadeIn, fadeOut], 2);

				expect(first.opacity).toEqual([fadeIn, { start: 1, length: 1, from: 1, to: 0.5, interpolation: "linear" }]);
				expect(second.opacity).toEqual([
					{ start: 0, length: 1, from: 0.5, to: 0, interpolation: "linear" },
					{ ...fadeOut, start: 1 }
				]);
			});

			it("adds nothing for a flat gap", () => {
				const flat = { ...fadeOut, from: 1, to: 0 };
				const { first, second } = splitOpacity([fadeIn, flat], 2);

				expect(first.opacity).toEqual([fadeIn]);
				expect(second.opacity).toEqual([{ ...flat, start: 1 }]);
			});

			it("puts the whole gap on one side when the cut is at its edge", () => {
				const atStart = splitOpacity([fadeIn, fadeOut], 1);
				const atEnd = splitOpacity([fadeIn, fadeOut], 3);

				expect(atStart.first.opacity).toEqual([fadeIn]);
				expect(atStart.second.opacity).toEqual([
					{ start: 0, length: 2, from: 1, to: 0, interpolation: "linear" },
					{ ...fadeOut, start: 2 }
				]);
				expect(atEnd.first.opacity).toEqual([fadeIn, { start: 1, length: 2, from: 1, to: 0, interpolation: "linear" }]);
				expect(atEnd.second.opacity).toEqual([{ ...fadeOut, start: 0 }]);
			});

			it("holds a constant gap on both halves", () => {
				const held = { ...fadeOut, from: 0.2, interpolation: "constant" };
				const { first, second } = splitOpacity([fadeIn, held], 2);

				expect(first.opacity).toEqual([fadeIn, { start: 1, length: 1, from: 1, to: 0.2, interpolation: "constant" }]);
				expect(second.opacity).toEqual([
					{ start: 0, length: 1, from: 1, to: 0.2, interpolation: "constant" },
					{ ...held, start: 1 }
				]);
			});

			it("labels the pieces of a bezier gap easeInOut, with the exact value at the cut", () => {
				const eased = { ...fadeOut, interpolation: "bezier", easing: "easeIn" };
				const atCut = valueAt([fadeIn, eased], 1.5);
				const { first, second } = splitOpacity([fadeIn, eased], 1.5);

				expect(first.opacity).toEqual([fadeIn, { start: 1, length: 0.5, from: 1, to: atCut, interpolation: "bezier", easing: "easeInOut" }]);
				expect(second.opacity).toEqual([
					{ start: 0, length: 1.5, from: atCut, to: 0, interpolation: "bezier", easing: "easeInOut" },
					{ ...eased, start: 1.5 }
				]);
			});

			it.each([0.5, 1, 1.5, 2, 3, 3.5])("keeps linear and constant curves unchanged on both sides of a cut at %s", cut => {
				const cases = [[fadeIn, fadeOut], [fadeIn, { ...fadeOut, from: 0.2, interpolation: "constant" }], [{ ...fadeIn, start: 1, length: 2 }]];

				const times = (until: number) => Array.from({ length: Math.floor(until / 0.25) + 1 }, (_, step) => step * 0.25);

				cases.forEach(tweens => {
					const { first, second } = splitOpacity(tweens, cut);
					times(cut - 0.01).forEach(time => expect(valueAt(first.opacity ?? tweens, time)).toBeCloseTo(valueAt(tweens, time), 9));
					times(4 - cut).forEach(time => expect(valueAt(second.opacity, time)).toBeCloseTo(valueAt(tweens, cut + time), 9));
				});
			});
		});

		it("keeps tweens the player ignores on the first half only", () => {
			const ignored = { from: 5, to: 6 };
			const { first, second } = splitOpacity([{ start: 0, length: 4, from: 0, to: 1 }, ignored], 1);

			expect(first.opacity).toEqual([{ start: 0, length: 1, from: 0, to: 0.25 }, ignored]);
			expect(second.opacity).toEqual([{ start: 0, length: 3, from: 0.25, to: 1 }]);
			expect(splitTweens([ignored], sec(1))).toEqual([[ignored], []]);
		});

		it("gives an animated video speed shifted tweens, a linear gap and the trim from getStartTrim", () => {
			const rampUp = { start: 0, length: 1, from: 1, to: 2 };
			const rampDown = { start: 3, length: 1, from: 0.5, to: 1, interpolation: "bezier", easing: "easeIn" };
			const clip = { ...video, asset: { ...video.asset, speed: [rampUp, rampDown] } };
			const { first, second } = plan(input(clip, 6.5, undefined, { startTrim: t => 10 * t }));

			expect(get(first, ["asset", "speed"])).toEqual([rampUp, { start: 1, length: 0.5, from: 2, to: 1.625, interpolation: "linear" }]);
			expect(get(second, ["asset", "speed"])).toEqual([
				{ start: 0, length: 1.5, from: 1.625, to: 0.5, interpolation: "linear" },
				{ ...rampDown, start: 1.5 }
			]);
			expect(get(first, ["asset", "trim"])).toBe(2);
			expect(get(second, ["asset", "trim"])).toBe(15);
		});

		it("splits the attached luma's own keyframes", () => {
			const luma = {
				asset: { type: "luma", src: "https://example.com/l.mp4" },
				start: 5,
				length: 6,
				opacity: [{ start: 0, length: 4, from: 0, to: 1 }]
			};
			const lumaInput = input(luma, 6);
			const result = plan(input(video, 6, undefined, { lumas: [{ clip: lumaInput.clip, resolved: lumaInput.resolved, startTrim: () => null }] }));

			expect(result.lumas[0].first.opacity).toEqual([{ start: 0, length: 1, from: 0, to: 0.25 }]);
			expect(result.lumas[0].second.opacity).toEqual([{ start: 0, length: 3, from: 0.25, to: 1 }]);
		});

		type Case = [string, (string | number)[], object];
		const ramp = [{ start: 0, length: 4, from: 0, to: 1 }];
		const cases: Case[] = [
			["opacity", ["opacity"], { ...image, opacity: ramp }],
			["offset x", ["offset", "x"], { ...image, offset: { x: ramp } }],
			["blur filter value", ["filters", 0, "value"], { ...image, filters: [{ type: "blur", value: ramp }] }],
			["video volume", ["asset", "volume"], { ...video, asset: { ...video.asset, volume: ramp } }]
		];

		it.each(cases)("splits %s", (_, path, clip) => {
			const { first, second } = plan(input(clip, (clip as { start: number }).start + 1));

			expect(get(first, path)).toEqual([{ start: 0, length: 1, from: 0, to: 0.25 }]);
			expect(get(second, path)).toEqual([{ start: 0, length: 3, from: 0.25, to: 1 }]);
		});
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

			expect(refusal(input(video, 8, undefined, { lumas: [{ ...lumaInput, startTrim: () => null }] }))).toBe(
				"This clip's timing is linked, so it can't be split"
			);
		});

		it.each([
			["a tween start", { ...image, opacity: [{ from: 0, to: 1, start: "{{ T }}", length: 1 }] }],
			["a tween length", { ...image, filters: [{ type: "blur", value: [{ from: 0, to: 4, start: 0, length: "{{ T }}" }] }] }],
			["a speed tween start", { ...video, asset: { ...video.asset, speed: [{ from: 1, to: 2, start: "{{ T }}", length: 1 }] } }]
		])("refuses a merge field on %s as linked timing", (_, clip) => {
			expect(refusal(input(clip, clip.start + 1, { start: clip.start, length: 4 }))).toBe("This clip's timing is linked, so it can't be split");
		});

		it.each([
			["a tween from", { ...image, opacity: [{ from: "{{ A }}", to: 1, start: 0, length: 1 }] }],
			["a tween to", { ...image, asset: { ...image.asset, volume: [{ from: 0, to: "{{ A }}", start: 0, length: 1 }] } }],
			["a tween easing", { ...image, opacity: [{ from: 0, to: 1, start: 0, length: 4, interpolation: "bezier", easing: "{{ EASE }}" }] }],
			["a tween interpolation", { ...image, opacity: [{ from: 0, to: 1, start: 0, length: 4, interpolation: "{{ KIND }}" }] }]
		])("refuses a merge field on %s", (_, clip) => {
			expect(refusal(input(clip, 1))).toBe("This clip's keyframes are linked, so it can't be split");
		});

		describe("a bezier speed tween", () => {
			const speedClip = (tween: object) => ({ ...video, asset: { ...video.asset, speed: [tween] } });
			// the source span of an eased tween changes once its easing restarts, so the footage would jump
			const eased = { start: 0, length: 4, from: 0.5, to: 4, interpolation: "bezier", easing: "easeInOut" };

			it("refuses a cut across it", () => {
				expect(refusal(input(speedClip(eased), 7))).toBe("Split before or after the speed change");
			});

			it("splits when it ends before the cut or starts after it", () => {
				expect(refusal(input(speedClip({ ...eased, length: 1 }), 7))).toBeUndefined();
				expect(refusal(input(speedClip({ ...eased, start: 3 }), 7))).toBeUndefined();
			});

			it("splits a linear ramp across the cut", () => {
				expect(refusal(input(speedClip({ ...eased, interpolation: "linear" }), 7))).toBeUndefined();
			});
		});

		it("refuses keyframes that overlap, which the player can't build", () => {
			const overlapping = [
				{ start: 0, length: 3, from: 0, to: 1 },
				{ start: 2, length: 2, from: 1, to: 0 }
			];

			expect(refusal(input({ ...image, opacity: overlapping }, 1))).toBe("This clip's keyframes overlap, so it can't be split");
		});

		it("refuses when the attached luma's keyframes are linked", () => {
			const luma = {
				asset: { type: "luma", src: "https://example.com/l.mp4" },
				start: 5,
				opacity: [{ from: "{{ A }}", to: 1, start: 0, length: 1 }],
				length: 6
			};
			const lumaInput = input(luma, 8, { start: 5, length: 6 });

			expect(refusal(input(video, 8, undefined, { lumas: [{ ...lumaInput, startTrim: () => null }] }))).toBe(
				"This clip's keyframes are linked, so it can't be split"
			);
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
