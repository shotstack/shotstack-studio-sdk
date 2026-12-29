/**
 * opentype.js 1.3.5 splits the naming table by platform, so a Windows-only font
 * used to crash the loader reading the flat `names.fontFamily` its types describe.
 */
import * as opentype from "opentype.js";
import { FontLoadParser, readFaceDescriptors, readFamilyName, readPostscriptName } from "@loaders/font-load-parser";

jest.mock("pixi.js", () => ({ ExtensionType: { LoadParser: "load-parser" }, LoaderParserPriority: { High: 2 } }));

// Synthetic parse result — only the `names` field readFamilyName touches.
const font = (names: unknown) => ({ names }) as unknown as Parameters<typeof readFamilyName>[0];

describe("readFamilyName — opentype.js platform-split name tables", () => {
	it("reads a Windows-only name table (the regression)", () => {
		expect(readFamilyName(font({ windows: { fontFamily: { en: "Roboto" } } }))).toBe("Roboto");
	});

	it("reads a Macintosh-only name table", () => {
		expect(readFamilyName(font({ macintosh: { fontFamily: { en: "Helvetica Neue" } } }))).toBe("Helvetica Neue");
	});

	it("reads the flat name table older opentype.js versions exposed", () => {
		expect(readFamilyName(font({ fontFamily: { en: "Open Sans" } }))).toBe("Open Sans");
	});

	it("prefers Windows over Macintosh when both are present", () => {
		expect(readFamilyName(font({ windows: { fontFamily: { en: "Win" } }, macintosh: { fontFamily: { en: "Mac" } } }))).toBe("Win");
	});

	it("falls back to the first locale when there is no English entry", () => {
		expect(readFamilyName(font({ windows: { fontFamily: { ja: "ヒラギノ" } } }))).toBe("ヒラギノ");
	});

	it("throws a debuggable error when no platform table carries a family name", () => {
		expect(() => readFamilyName(font({ windows: {}, macintosh: {} }))).toThrow(/no readable family name.*windows, macintosh/);
	});
});

describe("readPostscriptName", () => {
	it("reads the flat, Windows and Macintosh name tables", () => {
		const postScriptName = { en: "Acme-Bold" };
		const tables = [{ postScriptName }, { windows: { postScriptName } }, { macintosh: { postScriptName } }];
		expect(tables.map(names => readPostscriptName(font(names)))).toEqual(["Acme-Bold", "Acme-Bold", "Acme-Bold"]);
	});

	it("returns nothing for a font without one", () => {
		expect(readPostscriptName(font({ windows: { fontFamily: { en: "Acme" } } }))).toBeUndefined();
	});

	it("comes back on the loaded face", async () => {
		const notdef = new opentype.Glyph({ name: ".notdef", unicode: 0, advanceWidth: 500, path: new opentype.Path() });
		const file = new opentype.Font({ familyName: "Acme", styleName: "Bold", unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: [notdef] });
		const globals = global as unknown as Record<string, unknown>;
		const original = { fetch: globals["fetch"], FontFace: globals["FontFace"], document: globals["document"] };
		globals["fetch"] = async () => ({ arrayBuffer: async () => file.toArrayBuffer() });
		globals["FontFace"] = jest.fn((family: string) => ({ family, load: async () => {} }));
		globals["document"] = { fonts: { add: () => {} } };
		try {
			expect(await new FontLoadParser().load("https://example.com/source.otf")).toMatchObject({ family: "Acme", postscriptName: "AcmeBold" });
		} finally {
			Object.assign(globals, original);
		}
	});
});

it("loads a woff2 font with a decoder fetched by its hash", async () => {
	const notdef = new opentype.Glyph({ name: ".notdef", unicode: 0, advanceWidth: 500, path: new opentype.Path() });
	const file = new opentype.Font({ familyName: "Acme", styleName: "Bold", unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: [notdef] });
	const decoder = "var Module = { decompress: buffer => buffer }; setTimeout(() => Module.onRuntimeInitialized())";
	const fetchFile = jest.fn().mockResolvedValue({ arrayBuffer: async () => file.toArrayBuffer(), text: async () => decoder });
	const globals = global as unknown as Record<string, unknown>;
	const original = { fetch: globals["fetch"], FontFace: globals["FontFace"], document: globals["document"] };
	Object.assign(globals, {
		fetch: fetchFile,
		FontFace: jest.fn((family: string) => ({ family, load: async () => {} })),
		document: { fonts: { add: () => {} } }
	});
	try {
		expect(await new FontLoadParser().load("https://example.com/acme.woff2")).toMatchObject({ family: "Acme", postscriptName: "AcmeBold" });
		expect(fetchFile.mock.calls[1]).toEqual([expect.stringContaining("wawoff2@"), { integrity: expect.stringMatching(/^sha384-.{64}$/) }]);
	} finally {
		Object.assign(globals, original);
	}
});

describe("readFaceDescriptors", () => {
	const withOs2 = (os2: Record<string, number>, tables: Record<string, unknown> = {}) =>
		({ tables: { os2, ...tables } }) as unknown as Parameters<typeof readFaceDescriptors>[0];

	it("reads the weight from the file when the family name doesn't carry it", () => {
		const notdef = new opentype.Glyph({ name: ".notdef", unicode: 0, advanceWidth: 500, path: new opentype.Path() });
		const options = { familyName: "Acme", styleName: "Bold", unitsPerEm: 1000, ascender: 800, descender: -200, weightClass: 700, glyphs: [notdef] };
		const bold = opentype.parse(new opentype.Font(options as unknown as opentype.FontConstructorOptions).toArrayBuffer());

		expect(readFamilyName(bold)).toBe("Acme");
		expect(readFaceDescriptors(bold)).toEqual({ weight: "700", style: "normal" });
	});

	it("reads italic from the selection flags", () => {
		expect(readFaceDescriptors(withOs2({ usWeightClass: 400, fsSelection: 1 }))).toEqual({ weight: "400", style: "italic" });
	});

	it("leaves the weight open for variable fonts and for values CSS would reject", () => {
		expect(readFaceDescriptors(withOs2({ usWeightClass: 100, fsSelection: 64 }, { fvar: {} }))).toEqual({ style: "normal" });
		expect(readFaceDescriptors(withOs2({ usWeightClass: 0, fsSelection: 64 }))).toEqual({ style: "normal" });
	});
});
