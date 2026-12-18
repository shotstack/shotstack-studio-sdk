import { decodeKeyframes, encodeKeyframes, evaluateKeyframes } from "@core/animations/keyframes";

describe("keyframes on any numeric property", () => {
	const points = [
		{ time: 0, value: 0.5 },
		{ time: 1, value: 2.5 }
	];
	const tweens = encodeKeyframes(points, 1)!;

	it("round-trip values past opacity's range", () => {
		expect(decodeKeyframes(tweens, 1)).toEqual(points);
	});

	it("evaluate past opacity's range", () => {
		expect(evaluateKeyframes(tweens, 1, 1)).toBe(2.5);
	});
});
