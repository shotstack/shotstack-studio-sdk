import * as opentype from "opentype.js";
import * as pixi from "pixi.js";

type Woff2Decompressor = {
	decompress: (buffer: ArrayBuffer) => ArrayBuffer;
	onRuntimeInitialized: (value: unknown) => void;
};

/** A loaded face, with the one name in the file that usually differs between styles of a family. */
export type LoadedFontFace = FontFace & { postscriptName?: string };

/**
 * opentype.js 1.3.5 splits the naming table by platform (`names.windows.fontFamily`,
 * `names.macintosh.fontFamily`); the flat `names.fontFamily` its types describe isn't
 * always present, so a Windows-only font would otherwise crash the parse.
 */
function readName(font: opentype.Font, key: "fontFamily" | "postScriptName"): string | undefined {
	// Cast past @types/opentype.js, which only knows the flat shape.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const names = font.names as any;
	const byLocale = names[key] ?? names.windows?.[key] ?? names.macintosh?.[key] ?? {};
	return byLocale.en ?? byLocale[Object.keys(byLocale)[0]];
}

export function readFamilyName(font: opentype.Font): string {
	const familyName = readName(font, "fontFamily");
	if (!familyName) {
		throw new Error(`Font has no readable family name; name tables present: ${Object.keys(font.names).join(", ") || "none"}`);
	}
	return familyName;
}

export const readPostscriptName = (font: opentype.Font): string | undefined => readName(font, "postScriptName");

/**
 * Files of one family usually share a family name, so weight and slant come from the OS/2 table.
 * A variable font gets no weight: a single value would pin it there.
 */
export function readFaceDescriptors(font: opentype.Font): FontFaceDescriptors {
	const os2 = font.tables["os2"] as { usWeightClass?: number; fsSelection?: number } | undefined;
	const weight = os2?.usWeightClass ?? 0;
	// Some old files hold 0, or a 1 to 9 scale
	const hasWeight = weight >= 100 && weight <= 1000 && !font.tables["fvar"];
	// eslint-disable-next-line no-bitwise -- fsSelection is a bit field; bit 0 is italic
	const italic = ((os2?.fsSelection ?? 0) & 1) === 1;
	return { style: italic ? "italic" : "normal", ...(hasWeight ? { weight: String(weight) } : {}) };
}

export class FontLoadParser implements pixi.LoaderParser<LoadedFontFace | null> {
	public static readonly Name = "FontLoadParser";

	public id: string;
	public name: string;
	public extension: pixi.ExtensionFormat;
	private validFontExtensions: string[];

	private woff2Decompressor: Woff2Decompressor | null;

	constructor() {
		this.id = FontLoadParser.Name;
		this.name = FontLoadParser.Name;
		this.extension = {
			type: [pixi.ExtensionType.LoadParser],
			priority: pixi.LoaderParserPriority.High,
			ref: null
		};
		this.validFontExtensions = ["ttf", "otf", "woff", "woff2"];
		this.woff2Decompressor = null;
	}

	public test(url: string): boolean {
		const extension = url.split("?")[0]?.split(".").pop()?.toLowerCase() ?? "";
		return this.validFontExtensions.includes(extension);
	}

	public async load(url: string, _?: pixi.ResolvedAsset<FontFace>, __?: pixi.Loader): Promise<LoadedFontFace | null> {
		const extension = url.split("?")[0]?.split(".").pop()?.toLowerCase() ?? "";
		const buffer = await fetch(url).then(res => res.arrayBuffer());

		if (extension !== "woff2") {
			const font = opentype.parse(new Uint8Array(buffer).buffer);
			const familyName = readFamilyName(font);

			const fontFace = new FontFace(familyName, `url(${url})`, readFaceDescriptors(font));
			await fontFace.load();

			document.fonts.add(fontFace);
			return Object.assign(fontFace, { postscriptName: readPostscriptName(font) });
		}

		await this.loadWoff2Decompressor();
		if (!this.woff2Decompressor) {
			throw new Error("Cannot initialize Woff2 decompressor.");
		}

		const decompressed = this.woff2Decompressor.decompress(buffer);

		const font = opentype.parse(new Uint8Array(decompressed).buffer);
		const familyName = readFamilyName(font);

		const blob = new Blob([decompressed], { type: "font/ttf" });
		const blobUrl = URL.createObjectURL(blob);

		const fontFace = new FontFace(familyName, `url(${blobUrl})`, readFaceDescriptors(font));
		await fontFace.load();

		document.fonts.add(fontFace);
		return Object.assign(fontFace, { postscriptName: readPostscriptName(font) });
	}

	private async loadWoff2Decompressor(): Promise<void> {
		if (this.woff2Decompressor) {
			return;
		}

		const bindingsSource = "https://unpkg.com/wawoff2@2.0.1/build/decompress_binding.js";
		// The file runs as code, so the browser refuses any copy but this one.
		const integrity = "sha384-SyYOOD4ZN4/JKhvBuL3NEccOr0/4SXH20eHO+IATCKa69DExD+YA32e/bcSN8iWD";
		const bindingsScript = `${await fetch(bindingsSource, { integrity }).then(res => res.text())}; return Module`;

		this.woff2Decompressor = new Function(bindingsScript)();
		await new Promise(resolve => {
			this.woff2Decompressor!.onRuntimeInitialized = resolve;
		});
	}

	public unload(asset: FontFace | null): void {
		if (!asset) {
			return;
		}

		document.fonts.delete(asset);
	}
}
