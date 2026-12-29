/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import * as pixi from "pixi.js";

jest.mock("@shotstack/shotstack-canvas", () => ({
	...jest.requireActual("./helpers/idle-text-engine"),
	initResvg: async () => {},
	renderSvgAssetToPng: async () => ({ png: new Uint8Array(), width: 100, height: 100 })
}));

Object.assign(globalThis, {
	// jsdom loads no images or caption files
	fetch: async () => ({ ok: true, text: async () => "" }),
	Image: function LoadedImage(): HTMLImageElement {
		const image = document.createElement("img");
		queueMicrotask(() => image.dispatchEvent(new Event("load")));
		return image;
	}
});
Object.assign(URL, { createObjectURL: () => "blob:svg", revokeObjectURL: () => {} });

// Pixi reports the shape player's nested Graphics and the caption player's `new Text(message, style)` as deprecated
pixi.deprecation.quiet = true;

const COLOR = "{{ COLOR }}";
const OPACITY = "{{ OPACITY }}";
const SIZE = "{{ SIZE }}";
// A colour field gives lowercase and a slider whole percents, so neither gives these back as they are
const merge = [
	{ find: "NAME", replace: "Bo" },
	{ find: "COLOR", replace: "#AABBCC" },
	{ find: "OPACITY", replace: "0.125" },
	{ find: "SIZE", replace: "6" },
	{ find: "SRC", replace: "https://cdn.example/a.mp3" }
];

const font = { size: SIZE, color: COLOR, opacity: OPACITY };
const text = {
	type: "text",
	text: "Hi {{ NAME }}",
	font: { size: SIZE, color: COLOR },
	background: { color: COLOR, opacity: OPACITY },
	stroke: { width: SIZE, color: COLOR }
};
const rich = {
	type: "rich-text",
	text: "Hi {{ NAME }}",
	font,
	style: { letterSpacing: SIZE, wordSpacing: 0, lineHeight: 1.2 },
	border: { width: SIZE, color: COLOR, opacity: OPACITY, radius: SIZE },
	stroke: { width: SIZE, color: COLOR, opacity: OPACITY },
	shadow: { offsetX: SIZE, offsetY: SIZE, blur: SIZE, color: COLOR, opacity: OPACITY },
	background: { color: COLOR, opacity: OPACITY },
	padding: { top: 1, right: SIZE, bottom: 6, left: 6 },
	animation: { preset: "fadeIn", duration: SIZE }
};
const caption = {
	type: "rich-caption",
	src: "https://cdn.example/a.srt",
	font,
	active: {
		font: { color: COLOR, opacity: OPACITY, background: COLOR },
		stroke: { width: SIZE, color: COLOR, opacity: OPACITY },
		shadow: { offsetX: SIZE, offsetY: SIZE, blur: SIZE, color: COLOR, opacity: OPACITY }
	}
};
const speech = { type: "text-to-speech", text: "Hi {{ NAME }}", voice: "Matthew" };
const audio = { type: "audio", src: "{{ SRC }}", trim: SIZE, volume: 1 };

/** The clip's strings holding a placeholder, by path */
const placeholders = (value: unknown, path: string): [path: string, text: string][] => {
	if (typeof value === "string") return value.includes("{{") ? [[path, value]] : [];
	return value && typeof value === "object" ? Object.entries(value).flatMap(([key, child]) => placeholders(child, `${path}.${key}`)) : [];
};
const filled = (asset: object): object =>
	JSON.parse(
		merge.reduce((json, { find: field, replace }) => {
			const numbers = /^[\d.]+$/.test(replace) ? json.replaceAll(`"{{ ${field} }}"`, replace) : json;
			return numbers.replaceAll(`{{ ${field} }}`, replace);
		}, JSON.stringify(asset))
	);

const cases: [asset: object, path: string, value: unknown][] = [
	[text, "background.opacity", 0.5],
	[rich, "border.width", 3],
	[rich, "padding.top", 4],
	[caption, "active.font.color", "#00ff00"],
	[speech, "voice", "Joanna"],
	[audio, "volume", 0.5]
];

describe("a clip keeps its placeholders", () => {
	let edit: Edit;
	let said: jest.SpyInstance[];

	const written = () => edit.getEdit().timeline.tracks[0].clips[1].asset;
	const bind = async (asset: object): Promise<void> => {
		await Promise.all(
			placeholders(asset, "asset").map(([path, template]) => {
				const field = /^{{ (\w+) }}$/.exec(template)?.[1];
				return field
					? edit.actions.run("merge.bind", { clipId: edit.getClipId(0, 1), path, find: field })
					: edit.updateClipTemplate(0, 1, path, template);
			})
		);
		expect(written()).toEqual(asset);
	};
	const show = async (asset: object, how: string): Promise<void> => {
		const clip = { asset: how === "bound later" ? filled(asset) : asset, start: 1, length: 4 };
		const first = { asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start: 0, length: 1 };
		edit = new Edit({
			timeline: { tracks: [{ clips: how === "loaded with the edit" ? [first, clip] : [first] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" },
			merge
		} as never);
		await edit.load();
		if (how !== "loaded with the edit") await edit.addClip(0, clip as never);
		if (how === "bound later") await bind(asset);
		edit.selectClip(0, 1);
	};
	beforeEach(() => {
		said = (["warn", "error"] as const).map(level => jest.spyOn(console, level));
		// jsdom loads no media and has no 2D context
		jest.spyOn(pixi.Assets, "load").mockResolvedValue({});
		jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
		// Measuring text needs a DOM canvas; its size doesn't matter here.
		jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	});
	afterEach(() => {
		edit.dispose();
		// A refused change says so in the console
		const heard = said.flatMap(({ mock }) => mock.calls);
		jest.restoreAllMocks();
		document.body.replaceChildren();
		expect(heard).toEqual([]);
	});

	describe.each(["loaded with the edit", "on a clip added later", "bound later"])("%s", how => {
		it.each(cases)("of %j as its %s changes, and through an undo", async (original, path, value) => {
			const asset = structuredClone(original);
			// A property that holds a merge field refuses a value, so this one holds none
			if (/^{{/.test(String(getNestedValue(asset, path)))) setNestedValue(asset, path, typeof value === "number" ? 1 : "#112233");
			await show(asset, how);
			const before = written();
			await edit.actions.run("clip.set", { clipId: edit.getClipId(0, 1), path: `asset.${path}`, value });
			const after = structuredClone(asset);
			setNestedValue(after, path, value);
			expect([written(), edit.getResolvedClip(0, 1)?.asset]).toEqual([after, expect.objectContaining(filled(after))]);
			await edit.undo();
			expect(written()).toEqual(before);
		});
	});

	it.each(["loaded with the edit", "bound later"])("%s as an arrow key moves it, and through undo and redo", async how => {
		await show(rich, how);
		await edit.actions.run("merge.bind", { clipId: edit.getClipId(0, 1), path: "opacity", find: "OPACITY" });
		const values = () => {
			const clip = edit.getEdit().timeline.tracks[0].clips[1];
			const { asset, opacity, offset } = edit.getResolvedClip(0, 1)!;
			return [clip.asset, clip.opacity, getNestedValue(asset, "font.size"), opacity, Boolean(offset?.x)];
		};
		await edit.actions.run("clip.nudge", { x: 1, y: 0 });
		expect(values()).toEqual([rich, OPACITY, 6, 0.125, true]);
		await edit.actions.run("merge.set", { find: "SIZE", replace: "8" });
		await edit.actions.run("merge.set", { find: "OPACITY", replace: "0.75" });
		expect(values()).toEqual([rich, OPACITY, 8, 0.75, true]);

		await [1, 2, 3].reduce(undone => undone.then(() => edit.undo()), Promise.resolve() as Promise<unknown>);
		expect(values()).toEqual([rich, OPACITY, 6, 0.125, false]);
		await edit.redo();
		expect(values()).toEqual([rich, OPACITY, 6, 0.125, true]);
		await edit.redo();
		await edit.redo();
		expect(values()).toEqual([rich, OPACITY, 8, 0.75, true]);
	});
});
