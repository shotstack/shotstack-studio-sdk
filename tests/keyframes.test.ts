import { decodeKeyframes, encodeKeyframes, evaluateKeyframes } from "@core/animations/keyframes";
import { decodeOpacityPoints, encodeOpacityPoints, evaluateOpacity } from "@core/animations/opacity-keyframes";

describe("keyframes on any numeric property", () => {
	const points = [
		{ time: 0, value: 0.5 },
		{ time: 1, value: 2.5 }
	];
	const tweens = encodeKeyframes(points, 1)!;

	it("round-trip values past opacity's range, which opacity refuses", () => {
		expect([decodeKeyframes(tweens, 1), encodeOpacityPoints(points, 1), decodeOpacityPoints(tweens, 1)]).toEqual([points, null, null]);
	});

	it("evaluate past opacity's range, where opacity stops at 1", () => {
		expect([evaluateKeyframes(tweens, 1, 1), evaluateOpacity(tweens, 1, 1)]).toEqual([2.5, 1]);
	});
});
