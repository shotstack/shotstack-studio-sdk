/**
 * Controls Paste-Dispatch Tests
 *
 * Verifies the Ctrl/Cmd+V priority ladder in pasteFromClipboard, and the clip.paste action over it:
 *   1. SVG MIME blob → addSvgClip
 *   2. Clip JSON in OS text → addClipFromJson
 *   3. SVG markup in OS text → addSvgClip
 *   4. Internal copiedClip fallback → pasteClip
 */

import { Actions } from "@core/actions";
import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import { addEditActions } from "@core/edit-actions";
import type { Edit } from "@core/edit-session";

jest.mock("@core/clipboard/svg-clipboard", () => ({
	readSvgFromClipboardItems: jest.fn(),
	looksLikeSvg: jest.fn((text: string) => /^\s*<svg/i.test(text))
}));

jest.mock("@core/clipboard/system-clipboard", () => ({
	readSystemClipboardText: jest.fn()
}));

jest.mock("@core/clipboard/clip-json", () => ({
	tryParseClipJson: jest.fn(),
	tryParseTracksJson: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports, global-require
const { readSvgFromClipboardItems: mockReadMime } = require("@core/clipboard/svg-clipboard") as { readSvgFromClipboardItems: jest.Mock };
// eslint-disable-next-line @typescript-eslint/no-require-imports, global-require
const { readSystemClipboardText: mockReadText } = require("@core/clipboard/system-clipboard") as { readSystemClipboardText: jest.Mock };
// eslint-disable-next-line @typescript-eslint/no-require-imports, global-require
const { tryParseClipJson: mockParseClipJson, tryParseTracksJson: mockParseTracksJson } = require("@core/clipboard/clip-json") as {
	tryParseClipJson: jest.Mock;
	tryParseTracksJson: jest.Mock;
};

function createMockEdit(): Edit & {
	addSvgClip: jest.Mock;
	addClipFromJson: jest.Mock;
	addTracksFromJson: jest.Mock;
	pasteClip: jest.Mock;
	hasCopiedClip: jest.Mock;
	playbackTime: number;
} {
	return {
		actions: new Actions(),
		life: new AbortController(),
		playbackTime: 0,
		hasCopiedClip: jest.fn().mockReturnValue(true),
		addSvgClip: jest.fn().mockResolvedValue(undefined),
		addClipFromJson: jest.fn().mockResolvedValue(undefined),
		addTracksFromJson: jest.fn().mockResolvedValue(undefined),
		pasteClip: jest.fn().mockResolvedValue(undefined)
	} as unknown as Edit & {
		addSvgClip: jest.Mock;
		addClipFromJson: jest.Mock;
		addTracksFromJson: jest.Mock;
		pasteClip: jest.Mock;
		hasCopiedClip: jest.Mock;
		playbackTime: number;
	};
}

beforeEach(() => {
	mockReadMime.mockReset();
	mockReadText.mockReset();
	mockParseClipJson.mockReset();
	mockParseTracksJson.mockReset();
});

describe("pasteFromClipboard — priority ladder", () => {
	it("addSvgClip wins when an svg+xml MIME blob is in the clipboard", async () => {
		const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
		mockReadMime.mockResolvedValueOnce(svg);
		const edit = createMockEdit();

		await pasteFromClipboard(edit, () => false);

		expect(edit.addSvgClip).toHaveBeenCalledWith(svg, { start: 0 });
		expect(mockReadText).not.toHaveBeenCalled();
		expect(edit.addClipFromJson).not.toHaveBeenCalled();
		expect(edit.pasteClip).not.toHaveBeenCalled();
	});

	it("addClipFromJson wins when text is parseable clip JSON (and no MIME SVG)", async () => {
		const clipObj = { asset: { type: "image", src: "x" }, start: 0, length: 5 };
		mockReadMime.mockResolvedValueOnce(null);
		mockReadText.mockResolvedValueOnce(JSON.stringify(clipObj));
		mockParseClipJson.mockReturnValueOnce(clipObj);
		const edit = createMockEdit();
		edit.playbackTime = 7;

		await pasteFromClipboard(edit, () => false);

		expect(edit.addClipFromJson).toHaveBeenCalledWith(clipObj, { start: 7 });
		expect(edit.addSvgClip).not.toHaveBeenCalled();
		expect(edit.pasteClip).not.toHaveBeenCalled();
	});

	it("addTracksFromJson wins when text is parseable tracks JSON (and not clip-shaped)", async () => {
		const tracksObj = [{ clips: [{ asset: { type: "image", src: "x" }, start: 0, length: 5 }] }];
		mockReadMime.mockResolvedValueOnce(null);
		mockReadText.mockResolvedValueOnce(JSON.stringify(tracksObj));
		mockParseClipJson.mockReturnValueOnce(null);
		mockParseTracksJson.mockReturnValueOnce(tracksObj);
		const edit = createMockEdit();
		edit.playbackTime = 12;

		await pasteFromClipboard(edit, () => false);

		expect(edit.addTracksFromJson).toHaveBeenCalledWith(tracksObj, { start: 12 });
		expect(edit.addClipFromJson).not.toHaveBeenCalled();
		expect(edit.addSvgClip).not.toHaveBeenCalled();
		expect(edit.pasteClip).not.toHaveBeenCalled();
	});

	it("addSvgClip with raw text wins when text is SVG and not parseable as clip or tracks JSON", async () => {
		const svg = "<svg></svg>";
		mockReadMime.mockResolvedValueOnce(null);
		mockReadText.mockResolvedValueOnce(svg);
		mockParseClipJson.mockReturnValueOnce(null);
		mockParseTracksJson.mockReturnValueOnce(null);
		const edit = createMockEdit();

		await pasteFromClipboard(edit, () => false);

		expect(edit.addSvgClip).toHaveBeenCalledWith(svg, { start: 0 });
		expect(edit.addClipFromJson).not.toHaveBeenCalled();
		expect(edit.addTracksFromJson).not.toHaveBeenCalled();
		expect(edit.pasteClip).not.toHaveBeenCalled();
	});

	it("falls back to pasteClip when text is neither JSON-parseable nor SVG", async () => {
		mockReadMime.mockResolvedValueOnce(null);
		mockReadText.mockResolvedValueOnce("hello world");
		mockParseClipJson.mockReturnValueOnce(null);
		mockParseTracksJson.mockReturnValueOnce(null);
		const edit = createMockEdit();

		await pasteFromClipboard(edit, () => false);

		expect(edit.pasteClip).toHaveBeenCalledTimes(1);
		expect(edit.addSvgClip).not.toHaveBeenCalled();
		expect(edit.addClipFromJson).not.toHaveBeenCalled();
		expect(edit.addTracksFromJson).not.toHaveBeenCalled();
	});

	it("does NOT fall back to pasteClip when addTracksFromJson throws — failure is logged only", async () => {
		const tracksObj = [{ clips: [{ asset: { type: "image", src: "x" }, start: 0, length: 5 }] }];
		mockReadMime.mockResolvedValueOnce(null);
		mockReadText.mockResolvedValueOnce("[]");
		mockParseClipJson.mockReturnValueOnce(null);
		mockParseTracksJson.mockReturnValueOnce(tracksObj);
		const edit = createMockEdit();
		edit.addTracksFromJson.mockRejectedValueOnce(new Error("schema validation failed"));
		const consoleSpy = jest.spyOn(console, "warn").mockImplementation();

		await pasteFromClipboard(edit, () => false);

		expect(edit.pasteClip).not.toHaveBeenCalled();
		expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("tracks JSON paste failed"), expect.any(Error));
		consoleSpy.mockRestore();
	});

	it("falls back to pasteClip when there is no OS clipboard content at all", async () => {
		mockReadMime.mockResolvedValueOnce(null);
		mockReadText.mockResolvedValueOnce(null);
		const edit = createMockEdit();

		await pasteFromClipboard(edit, () => false);

		expect(edit.pasteClip).toHaveBeenCalledTimes(1);
	});

	it("does NOT fall back to pasteClip when addClipFromJson throws — failure is logged only", async () => {
		const clipObj = { asset: { type: "image", src: "x" }, start: 0, length: 5 };
		mockReadMime.mockResolvedValueOnce(null);
		mockReadText.mockResolvedValueOnce("{}");
		mockParseClipJson.mockReturnValueOnce(clipObj);
		const edit = createMockEdit();
		edit.addClipFromJson.mockRejectedValueOnce(new Error("schema validation failed"));
		const consoleSpy = jest.spyOn(console, "warn").mockImplementation();

		await pasteFromClipboard(edit, () => false);

		expect(edit.pasteClip).not.toHaveBeenCalled();
		expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("clip JSON paste failed"), expect.any(Error));
		consoleSpy.mockRestore();
	});
});

describe("clip.paste", () => {
	const load = () => {
		const edit = createMockEdit();
		addEditActions(edit);
		return edit;
	};
	const nothing = { returned: { status: "noop", message: "Nothing to paste" } };

	it("pastes with no Controls loaded, and says when there was nothing to", async () => {
		const edit = load();
		const pasted = await edit.actions.attempt("clip.paste", undefined);
		edit.hasCopiedClip.mockReturnValue(false);

		expect([pasted, await edit.actions.attempt("clip.paste", undefined), edit.pasteClip.mock.calls.length]).toEqual([
			{ returned: undefined },
			nothing,
			1
		]);
	});

	it("reads the clipboard once however often it runs meanwhile, unless the first was stopped", async () => {
		const edit = load();
		const stop = new AbortController();
		let read!: (svg: null) => void;
		mockReadMime.mockReturnValueOnce(
			new Promise(resolve => {
				read = resolve;
			})
		);

		const first = edit.actions.run("clip.paste", { signal: stop.signal });
		const second = edit.actions.run("clip.paste", undefined);
		const reads = mockReadMime.mock.calls.length;
		stop.abort();
		await edit.actions.run("clip.paste", undefined);
		read(null);
		await Promise.all([first, second]);

		expect([reads, mockReadMime.mock.calls.length, edit.pasteClip.mock.calls.length]).toEqual([1, 2, 1]);
	});

	it.each<[string, (edit: Edit, stop: AbortController) => void]>([
		["its signal aborts", (_edit, stop) => stop.abort()],
		["the edit is disposed", edit => edit.life.abort()]
	])("does nothing, and says nothing, once %s while it reads", async (_, end) => {
		const edit = load();
		const stop = new AbortController();
		mockReadText.mockImplementationOnce(async () => {
			end(edit, stop);
			return "text";
		});

		expect([await edit.actions.attempt("clip.paste", { signal: stop.signal }), edit.pasteClip.mock.calls.length]).toEqual([
			{ returned: undefined },
			0
		]);
	});
});

describe("pasteFromClipboard — what it reports", () => {
	const tracks = [{ clips: [] }];

	const failed = { status: "noop", message: "Couldn't paste from the clipboard" };
	const deny = (...reads: jest.Mock[]) => reads.forEach(read => read.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError")));

	it.each<[string, (edit: ReturnType<typeof createMockEdit>) => void, object | undefined]>([
		["an SVG blob", () => mockReadMime.mockResolvedValueOnce("<svg/>"), undefined],
		[
			"an SVG blob that fails",
			edit => {
				mockReadMime.mockResolvedValueOnce("<svg/>");
				edit.addSvgClip.mockRejectedValueOnce(new Error("bad svg"));
			},
			failed
		],
		[
			"clip JSON",
			() => {
				mockReadText.mockResolvedValueOnce("{}");
				mockParseClipJson.mockReturnValueOnce({});
			},
			undefined
		],
		[
			"clip JSON that fails",
			edit => {
				mockReadText.mockResolvedValueOnce("{}");
				mockParseClipJson.mockReturnValueOnce({});
				edit.addClipFromJson.mockRejectedValueOnce(new Error("bad clip"));
			},
			failed
		],
		[
			"tracks JSON",
			() => {
				mockReadText.mockResolvedValueOnce("[]");
				mockParseTracksJson.mockReturnValueOnce(tracks);
			},
			undefined
		],
		[
			"tracks JSON that fails",
			edit => {
				mockReadText.mockResolvedValueOnce("[]");
				mockParseTracksJson.mockReturnValueOnce(tracks);
				edit.addTracksFromJson.mockRejectedValueOnce(new Error("bad tracks"));
			},
			failed
		],
		["SVG text", () => mockReadText.mockResolvedValueOnce("<svg/>"), undefined],
		["a clip copied inside the editor", () => undefined, undefined],
		["nothing, with no clip copied", edit => edit.hasCopiedClip.mockReturnValue(false), { status: "noop", message: "Nothing to paste" }],
		[
			"a clipboard the browser denies, with no clip copied",
			edit => {
				deny(mockReadMime, mockReadText);
				edit.hasCopiedClip.mockReturnValue(false);
			},
			failed
		],
		["a clip copied inside the editor, where the browser denies the clipboard", () => deny(mockReadMime, mockReadText), undefined],
		[
			"a clipboard whose text can be read and is empty",
			edit => {
				deny(mockReadMime);
				mockReadText.mockResolvedValueOnce("");
				edit.hasCopiedClip.mockReturnValue(false);
			},
			{ status: "noop", message: "Nothing to paste" }
		]
	])("reports what came of %s", async (source, setup, result) => {
		const edit = createMockEdit();
		setup(edit);
		jest.spyOn(console, "warn").mockImplementation();

		await expect(pasteFromClipboard(edit, () => false)).resolves.toEqual(result);
		expect(edit.pasteClip).toHaveBeenCalledTimes(source.startsWith("a clip copied") ? 1 : 0);
	});

	it("reports a clip copied inside the editor that fails, and logs it", async () => {
		const edit = createMockEdit();
		edit.pasteClip.mockRejectedValueOnce(new Error("bad paste"));
		const warn = jest.spyOn(console, "warn").mockImplementation();

		await expect(pasteFromClipboard(edit, () => false)).resolves.toEqual(failed);
		expect(warn).toHaveBeenCalledWith("[shotstack-studio:controls] copied clip paste failed", expect.any(Error));
	});

	it.each([1, 2])("reports nothing once cancelled, after read %d", async reads => {
		const edit = createMockEdit();
		let cancelled = false;
		mockReadMime.mockImplementationOnce(async () => {
			cancelled = reads === 1;
			return null;
		});
		mockReadText.mockImplementationOnce(async () => {
			cancelled = true;
			return "text";
		});

		await expect(pasteFromClipboard(edit, () => cancelled)).resolves.toBeUndefined();
		expect(edit.pasteClip).not.toHaveBeenCalled();
	});
});
