import { type Keyframe, decodeKeyframes, encodeKeyframes, evaluateKeyframes, upsertKeyframe } from "@core/animations/keyframes";
import { encodeOpacityPoints, evaluateOpacity } from "@core/animations/opacity-keyframes";
import type { Tween } from "@schemas";

describe("keyframes on any numeric property", () => {
	const points = [
		{ time: 0, value: 0.5 },
		{ time: 1, value: 2.5 }
	];
	const tweens = encodeKeyframes(points, 1)!;

	it("round-trip values past opacity's range, which opacity refuses", () => {
		expect([decodeKeyframes(tweens, 1), encodeOpacityPoints(points, 1)]).toEqual([points, null]);
	});

	it("evaluate past opacity's range, where opacity stops at 1", () => {
		expect([evaluateKeyframes(tweens, 1, 1), evaluateOpacity(tweens, 1, 1)]).toEqual([2.5, 1]);
	});
});

describe("eased keyframes", () => {
	const tweens: Tween[] = [
		{ from: 0, to: 1, start: 0, length: 1, interpolation: "bezier", easing: "easeInOut" },
		{ from: 1, to: 0.5, start: 1, length: 1, interpolation: "linear" }
	];
	const points: Keyframe[] = [
		{ time: 0, value: 0, easing: "easeInOut" },
		{ time: 1, value: 1 },
		{ time: 2, value: 0.5 }
	];

	it("decode a segment's easing onto the keyframe it leaves, and encode it back", () => {
		expect([decodeKeyframes(tweens, 2), encodeKeyframes(points, 2)]).toEqual([points, tweens]);
	});

	it("keep a keyframe's easing when its value changes", () => {
		expect(upsertKeyframe(points, 0, 0.2, 2, 30)[0]).toEqual({ time: 0, value: 0.2, easing: "easeInOut" });
	});
});
