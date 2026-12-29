/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import { GOOGLE_FONTS, GOOGLE_FONTS_BY_NAME } from "@core/fonts/google-fonts";
import type { PluginContext } from "@core/plugins";
import type { Clip, RichTextAsset } from "@schemas";
import * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// A font file here is its own URL: the last part names the font, and "Variable" in it gives it a weight axis
jest.mock("opentype.js", () => ({
	parse: (bytes: ArrayBuffer) => {
		const url = String.fromCharCode(...new Uint8Array(bytes));
		return {
			names: { fontFamily: { en: url.split("/").pop()?.replace(".ttf", "") } },
			tables: url.includes("Variable") ? { fvar: { axes: [{ tag: "wght" }] } } : {}
		};
	}
}));

Object.assign(globalThis, {
	FontFace: class {
		constructor(readonly family: string) {}

		load(): Promise<this> {
			return Promise.resolve(this);
		}
	}
});

const LISTED = GOOGLE_FONTS_BY_NAME.get("Open Sans")!;
const UNUSED = GOOGLE_FONTS_BY_NAME.get("Lato")!;
const BRAND = "https://cdn.example/BrandVariable.ttf";
const PLAIN = "https://cdn.example/Plain.ttf";

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;
let missing: Set<string>;

const text = (family?: string): Clip => ({
	asset: { type: "rich-text", text: "Hi", ...(family ? { font: { family, size: 48 } } : {}) } as RichTextAsset,
	start: 0,
	length: 2
});
const tick = () =>
	new Promise(resolve => {
		setTimeout(resolve, 5);
	});
const asked = () => (fetch as jest.Mock).mock.calls.map(([url]) => url);
const fontsOf = () => (edit.getEdit().timeline.fonts ?? []).map(({ src }) => src);
const familyOf = () => (edit.getEdit().timeline.tracks[0].clips[0].asset as RichTextAsset).font?.family;

/** Loads an edit with a track for each clip, once the plugin is in */
async function mount(fonts: string[], ...clips: Clip[]): Promise<void> {
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	missing = new Set();
	globalThis.fetch = jest.fn(async (url: string) => ({
		ok: !missing.has(url),
		status: missing.has(url) ? 404 : 200,
		arrayBuffer: async () => new Uint8Array([...url].map(letter => letter.charCodeAt(0))).buffer
	})) as unknown as typeof fetch;
	({ edit, canvas } = await mountStudio());
	context = edit.use({ name: "acme-fonts", setup: given => given });
	// The loader keeps a file for the page's life, so it is asked for here each time
	const load = edit.assetLoader.load.bind(edit.assetLoader);
	jest
		.spyOn(edit.assetLoader, "load")
		.mockImplementation(async (id, options) =>
			id.endsWith(".ttf") ? (new FontFace(id.split("/").pop()!.replace(".ttf", ""), "") as never) : load(id, options)
		);
	await edit.loadEdit({
		timeline: { fonts: fonts.map(src => ({ src })), tracks: clips.map(clip => ({ clips: [clip] })) },
		output: { format: "mp4", size: { width: 1280, height: 720 } }
	});
	await tick();
	(fetch as jest.Mock).mockClear();
}

afterEach(() => {
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
	localStorage.clear();
});

describe("adding a font", () => {
	it("puts a Google font from the picker's list in at once, with no request for its file", async () => {
		await mount([], text());
		const added = context.edit.addFont(LISTED.url);
		const atOnce = fontsOf();
		await added;

		expect([atOnce, asked()]).toEqual([[LISTED.url], []]);
	});

	it("takes a font the edit has without asking for its file again", async () => {
		await mount([BRAND], text());
		missing.add(BRAND);

		await expect(context.edit.addFont(BRAND)).resolves.toBeUndefined();
		expect([fontsOf(), asked()]).toEqual([[BRAND], []]);
	});

	it.each([
		["a plugin's own", PLAIN],
		["a Google", "https://fonts.gstatic.com/s/opensans/v1/unlisted.ttf"]
	])("refuses %s file that isn't there", async (_, src) => {
		await mount([], text());
		missing.add(src);

		await expect(context.edit.addFont(src)).rejects.toThrow(src);
		expect(fontsOf()).toEqual([]);
	});
});

describe("font reads", () => {
	it("list the Google fonts, as copies, and one put in an edit names itself there", async () => {
		await mount([], text());
		const font = context.unstable_fonts.list().find(({ displayName }) => displayName === "Lato")!;
		await context.edit.addFont(font.url);
		await edit.updateClip(0, 0, { asset: { font: { family: font.filename } } as RichTextAsset });
		await tick();
		const read = [fontsOf(), familyOf(), context.unstable_fonts.supportsBold(edit.getClipId(0, 0)!)];
		font.displayName = "Changed";

		expect(read).toEqual([[UNUSED.url], UNUSED.filename, UNUSED.isVariable]);
		expect(context.unstable_fonts.list().map(({ displayName }) => displayName)).toEqual(GOOGLE_FONTS.map(({ displayName }) => displayName));
	});

	it("give each font's name and weight by its URL, as a copy", async () => {
		await mount([BRAND, PLAIN], text());
		const metadata = context.unstable_fonts.metadata();
		const read = structuredClone([...metadata]);
		metadata.get(PLAIN)!.baseFamilyName = "Changed";

		expect([read, context.unstable_fonts.metadata().get(PLAIN)]).toEqual([
			[
				[BRAND, { baseFamilyName: "BrandVariable", weight: 400, italic: false }],
				[PLAIN, { baseFamilyName: "Plain", weight: 400, italic: false }]
			],
			{ baseFamilyName: "Plain", weight: 400, italic: false }
		]);
	});

	it("say whether a clip's font can show bold, and nothing of a clip that names none", async () => {
		await mount([BRAND, PLAIN], text("BrandVariable"), text("Plain"), text(), { asset: { type: "text", text: "Hi" }, start: 0, length: 1 });
		const ids = [0, 1, 2, 3].map(track => edit.getClipId(track, 0)!);

		expect([...ids, "gone"].map(id => context.unstable_fonts.supportsBold(id))).toEqual([true, false, null, null, null]);
	});

	it("follow a clip to the font it changes to, and to none", async () => {
		await mount([BRAND, PLAIN], text("BrandVariable"));
		const clipId = edit.getClipId(0, 0)!;
		await edit.updateClipById(clipId, { asset: { font: { family: "Plain" } } as RichTextAsset });
		await tick();
		const plain = context.unstable_fonts.supportsBold(clipId);
		await edit.updateClipById(clipId, { asset: { font: { family: "Nobody's" } } as RichTextAsset });
		await tick();

		expect([plain, context.unstable_fonts.supportsBold(clipId)]).toEqual([false, null]);
	});
});

describe("hearing font changes", () => {
	it("runs once a clip's font is first checked, then after each change to a rich text clip, a font named or not", async () => {
		await mount([BRAND], text());
		const heard = jest.fn();
		context.unstable_fonts.on(() =>
			heard(...edit.getEdit().timeline.tracks.map((_, track) => context.unstable_fonts.supportsBold(edit.getClipId(track, 0)!)))
		);
		await edit.addTrack(1, { clips: [text("BrandVariable")] });
		await tick();
		const first = heard.mock.calls.splice(0);
		await edit.updateClip(0, 0, { asset: { text: "Yo" } as RichTextAsset });
		await tick();
		const unnamed = heard.mock.calls.splice(0);
		await edit.updateClip(1, 0, { asset: { text: "Yo" } as RichTextAsset });
		await tick();

		expect([first, unnamed, heard.mock.calls]).toEqual([[[null, true]], [[null, true]], [[null, true]]]);
	});

	it("stops on request, and when the plugin goes", async () => {
		await mount([], text());
		const [stopped, kept, late] = [jest.fn(), jest.fn(), jest.fn()];
		context.unstable_fonts.on(stopped)();
		context.unstable_fonts.on(kept);
		await edit.updateClip(0, 0, { asset: { text: "Yo" } as RichTextAsset });
		await tick();
		const before = kept.mock.calls.length;
		edit.removePlugin("acme-fonts");
		context.unstable_fonts.on(late);
		await edit.updateClip(0, 0, { asset: { text: "Hey" } as RichTextAsset });
		await tick();

		expect([stopped, kept, late].map(({ mock }) => mock.calls.length)).toEqual([0, 1, 0]);
		expect(before).toBe(1);
	});
});

describe("font.prune", () => {
	it("drops the Google fonts no clip uses and keeps custom ones, with nothing to undo", async () => {
		await mount([LISTED.url, UNUSED.url, BRAND], text(LISTED.filename));
		await context.unstable_actions.run("font.prune", undefined);

		expect([fontsOf(), edit.canUndo]).toEqual([[LISTED.url, BRAND], false]);
	});
});
