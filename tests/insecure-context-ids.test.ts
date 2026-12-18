/**
 * `crypto.randomUUID` exists only in secure contexts, so a host page on plain http throws on boot
 * unless ids come from `crypto.getRandomValues`, which every context has.
 */

import fs from "fs";
import path from "path";

import { remintPastedClipIdentity } from "@core/clipboard/remint-pasted-alias";
import { EditDocument } from "@core/edit-document";
import { EventEmitter } from "@core/events/event-emitter";
import { MergeFieldService } from "@core/merge/merge-field-service";
import { resolve } from "@core/resolver";
import { generateUuid } from "@core/shared/utils";
import type { Edit } from "@schemas";

const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

function withoutRandomUUID(): void {
	Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true, writable: true });
}

function restoreRandomUUID(): void {
	delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID;
}

function sourceFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(full);
		return /\.tsx?$/.test(entry.name) ? [full] : [];
	});
}

const edit: Edit = {
	timeline: {
		tracks: [
			{
				clips: [
					{ asset: { type: "image", src: "https://example.com/1.jpg" }, start: 0, length: 2 },
					{ asset: { type: "image", src: "https://example.com/2.jpg" }, start: 2, length: 2 }
				]
			}
		]
	},
	output: { format: "mp4", size: { width: 1920, height: 1080 } }
};

describe("in a context without crypto.randomUUID", () => {
	beforeEach(withoutRandomUUID);
	afterEach(restoreRandomUUID);

	it("is actually missing", () => {
		expect(typeof crypto.randomUUID).not.toBe("function");
	});

	it("loads an edit, giving each clip a unique v4 id", () => {
		const document = new EditDocument(structuredClone(edit));
		const ids = [document.getClipId(0, 0), document.getClipId(0, 1)];

		ids.forEach(id => expect(id).toMatch(UUID_V4));
		expect(new Set(ids).size).toBe(2);
	});

	it("resolves the loaded edit", () => {
		const doc = new EditDocument(structuredClone(edit));
		const mergeFields = new MergeFieldService(new EventEmitter(), { get: () => doc.getMergeFields(), set: fields => doc.setMergeFields(fields) });
		const resolved = resolve(doc, { mergeFields });

		resolved.timeline.tracks[0].clips.forEach(clip => expect(clip.id).toMatch(UUID_V4));
	});

	it("remints a pasted clip's id", () => {
		const clip = { id: "old", alias: "VOICEOVER" };
		remintPastedClipIdentity(clip);

		expect(clip.id).toMatch(UUID_V4);
	});
});

describe("generateUuid", () => {
	afterEach(() => {
		restoreRandomUUID();
		jest.restoreAllMocks();
	});

	it("uses crypto.randomUUID when the context has it", () => {
		jest.spyOn(crypto, "randomUUID").mockReturnValue("11111111-1111-4111-8111-111111111111");

		expect(generateUuid()).toBe("11111111-1111-4111-8111-111111111111");
	});

	describe("without crypto.randomUUID", () => {
		beforeEach(withoutRandomUUID);

		it("returns v4-shaped ids", () => {
			expect(generateUuid()).toMatch(UUID_V4);
		});

		it("returns a distinct id each time", () => {
			const ids = new Set(Array.from({ length: 1000 }, generateUuid));

			expect(ids.size).toBe(1000);
		});

		it.each([
			[0x00, "00000000-0000-4000-8000-000000000000"],
			[0xff, "ffffffff-ffff-4fff-bfff-ffffffffffff"]
		])("sets the version and variant bits over random bytes of %i", (fill, expected) => {
			jest.spyOn(crypto, "getRandomValues").mockImplementation(array => (array as Uint8Array).fill(fill));

			expect(generateUuid()).toBe(expected);
		});
	});
});

describe("every id minted in src/", () => {
	it("goes through the shared helper rather than calling crypto.randomUUID directly", () => {
		const offenders = sourceFiles(path.join(__dirname, "../src")).filter(
			file => !file.endsWith(path.join("shared", "utils.ts")) && /crypto\.randomUUID\s*\(/.test(fs.readFileSync(file, "utf-8"))
		);

		expect(offenders).toEqual([]);
	});
});
