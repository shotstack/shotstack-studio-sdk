import { typedMergeValue } from "../src/core/resolver";

describe("typedMergeValue", () => {
	it("reads a bare number as a number", () => {
		expect([typedMergeValue("1920", "width"), typedMergeValue(" 2.5 ", "scale")]).toEqual([1920, 2.5]);
	});

	it("keeps text that merely starts or ends with digits", () => {
		expect([typedMergeValue("03 image pending, merge field a red apple", "opacity"), typedMergeValue("a red apple 42", "opacity")]).toEqual([
			"03 image pending, merge field a red apple",
			"a red apple 42"
		]);
	});

	it("keeps an empty value empty", () => {
		expect(typedMergeValue("", "opacity")).toBe("");
	});

	it("keeps a number as text where the property holds text", () => {
		expect([typedMergeValue("42", "text"), typedMergeValue("42", "src"), typedMergeValue("42", "prompt")]).toEqual(["42", "42", "42"]);
	});
});
