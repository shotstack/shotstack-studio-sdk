import { MergeFieldService } from "../src/core/merge/merge-field-service";

import type { SerializedMergeField } from "../src/core/merge/types";

function serviceWith(fields: Record<string, string>): MergeFieldService {
	let stored: SerializedMergeField[] = [];
	const service = new MergeFieldService({
		get: () => stored,
		set: next => {
			stored = next;
		}
	});
	Object.entries(fields).forEach(([name, defaultValue]) => service.register({ name, defaultValue }));
	return service;
}

describe("MergeFieldService.resolveToNumber", () => {
	it("converts a template that resolves to a bare number", () => {
		expect(serviceWith({ WIDTH: "1920" }).resolveToNumber("{{ WIDTH }}")).toBe(1920);
		expect(serviceWith({ SCALE: " 2.5 " }).resolveToNumber("{{ SCALE }}")).toBe(2.5);
	});

	it("returns null when the resolved text merely starts with digits", () => {
		const service = serviceWith({ SUBJECT: "a red apple" });

		expect(service.resolveToNumber("03 image pending, merge field {{ SUBJECT }}")).toBeNull();
		expect(service.resolveToNumber("{{ SUBJECT }} 42")).toBeNull();
	});

	it("returns null for text that resolves to an empty string", () => {
		expect(serviceWith({ EMPTY: "" }).resolveToNumber("{{ EMPTY }}")).toBeNull();
	});

	it("returns null for a non-template input", () => {
		expect(serviceWith({ WIDTH: "1920" }).resolveToNumber("1920")).toBeNull();
	});
});
