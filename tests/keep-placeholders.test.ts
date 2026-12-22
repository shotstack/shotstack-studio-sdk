/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import { UIController } from "@core/ui/ui-controller";
import * as pixi from "pixi.js";

import standInCanvas from "./helpers/stand-in-canvas";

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
const image = { type: "text-to-image", prompt: "Hi {{ NAME }}", width: SIZE, height: 512 };
const audio = { type: "audio", src: "{{ SRC }}", trim: SIZE, volume: 1 };
const drawing = (fill: string, radius = "") =>
	`<svg xmlns="http://www.w3.org/2000/svg"><rect width="{{ SIZE }}" height="50" fill="${fill}"${radius}/><text>{{ NAME }}</text></svg>`;

const find = <T extends HTMLElement = HTMLInputElement>(selector: string): T =>
	document.querySelector<T>(`.ss-toolbar.visible ${selector}, .visible ${selector}`)!;
const press = (selector: string) => () => find(selector).click();
const type = (selector: string, value: string) => () => {
	const field = find(selector);
	field.value = value;
	field.dispatchEvent(new Event("input", { bubbles: true }));
	field.dispatchEvent(new Event("change", { bubbles: true }));
};
const drag =
	(selector: string, ...values: string[]) =>
	() => {
		const field = find(selector);
		field.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		values.forEach(value => {
			field.value = value;
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
		field.dispatchEvent(new Event("change", { bubbles: true }));
		field.dispatchEvent(new Event("blur"));
	};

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

type Case = [control: string, asset: object, use: () => void, path: string, value: unknown];
const cases: Case[] = [
	["text size", text, press('[data-size="48"]'), "font.size", 48],
	["text background colour", text, type("[data-bg-color]", "#00ff00"), "background.color", "#00ff00"],
	["text background opacity", text, type("[data-bg-opacity]", "50"), "background.opacity", 0.5],
	["text stroke width", text, type("[data-stroke-width]", "3"), "stroke.width", 3],
	["text stroke colour", text, type("[data-stroke-color]", "#00ff00"), "stroke.color", "#00ff00"],
	["speech fade", speech, press('[data-audio-fade="fadeIn"]'), "effect", "fadeIn"],
	["speech volume", speech, type("input[type=range]", "40"), "volume", 0.4],
	["speech volume, dragged", speech, drag("input[type=range]", "40"), "volume", 0.4],
	["image height", image, press('[data-dim-height="1024"]'), "height", 1024],
	["media fade", audio, press('[data-audio-fade="fadeIn"]'), "effect", "fadeIn"],
	["media volume", audio, type("[data-volume-slider]", "40"), "volume", 0.4],
	["media volume, dragged", audio, drag("[data-volume-slider]", "40"), "volume", 0.4],
	["media speed", audio, press('[data-speed-preset="2"]'), "speed", 2],
	["rich text colour", rich, type("[data-color-input]", "#00ff00"), "font.color", "#00ff00"],
	["rich text opacity", rich, type("[data-color-opacity]", "50"), "font.opacity", 0.5],
	["rich text transform", rich, press('[data-action="transform"]'), "style.textTransform", "uppercase"],
	["rich text line height, dragged", rich, drag("[data-line-height-slider]", "15"), "style.lineHeight", 1.5],
	["rich text border width", rich, type("[data-border-width-slider]", "3"), "border.width", 3],
	["rich text border width, dragged", rich, drag("[data-border-width-slider]", "3"), "border.width", 3],
	[
		"rich text stroke width, dragged through none",
		{ ...rich, stroke: { width: 1, color: COLOR, opacity: 1 } },
		drag("[data-stroke-width-slider]", "0", "3"),
		"stroke.width",
		3
	],
	["rich text shadow offset", rich, type("[data-shadow-offset-x]", "3"), "shadow.offsetX", 3],
	["rich text shadow offset, dragged", rich, drag("[data-shadow-offset-x]", "3"), "shadow.offsetX", 3],
	["rich text padding, to match the other sides", rich, type("[data-padding-top-slider]", "6"), "padding.top", 6],
	["rich text background opacity, dragged", rich, drag(".ss-color-picker-opacity", "50"), "background.opacity", 0.5],
	["rich text background colour, dragged", rich, drag(".ss-color-picker-color", "#00ff00"), "background.color", "#00ff00"],
	["caption active colour", caption, type("[data-active-font-color]", "#00ff00"), "active.font.color", "#00ff00"],
	["caption active opacity", caption, type("[data-active-font-opacity]", "50"), "active.font.opacity", 0.5],
	["caption active stroke width", caption, type("[data-active-stroke-width]", "3"), "active.stroke.width", 3],
	["caption active shadow offset", caption, type("[data-active-shadow-offset-x]", "3"), "active.shadow.offsetX", 3],
	["caption active decoration", caption, press('[data-active-text-decoration="underline"]'), "active.font.textDecoration", "underline"]
];

describe("a clip keeps its placeholders", () => {
	let edit: Edit;
	let ui: UIController;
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
		ui = UIController.create(edit, standInCanvas(), { selectionHandles: false });
		ui.mount(document.body);
		edit.selectClip(0, 1);
		await edit.actions.run("toolbar.mode", { mode: "asset" });
	};
	// The colour picker waits 50 ms between writes
	const settled = () =>
		new Promise(resolve => {
			setTimeout(resolve, 60);
		});

	beforeEach(() => {
		said = (["warn", "error"] as const).map(level => jest.spyOn(console, level));
		// jsdom loads no media and has no 2D context
		jest.spyOn(pixi.Assets, "load").mockResolvedValue({});
		jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
		// Measuring text needs a DOM canvas; its size doesn't matter here.
		jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	});
	afterEach(() => {
		ui.dispose();
		edit.dispose();
		// A refused change says so in the console
		const heard = said.flatMap(({ mock }) => mock.calls);
		jest.restoreAllMocks();
		document.body.replaceChildren();
		expect(heard).toEqual([]);
	});

	describe.each(["loaded with the edit", "on a clip added later", "bound later"])("%s", how => {
		it.each(cases)("as its %s changes", async (_, original, use, path, value) => {
			const asset = structuredClone(original);
			// The control used holds a plain value, as one holding a merge field can be locked
			if (/^{{/.test(String(getNestedValue(asset, path)))) setNestedValue(asset, path, typeof value === "number" ? 1 : "#112233");
			await show(asset, how);
			use();
			await settled();
			setNestedValue(asset, path, value);
			expect(written()).toEqual(asset);
		});

		it.each([
			["fill", drag("[data-fill-color]", "#00ff00"), drawing("#00ff00")],
			["corner radius", drag("[data-corner-radius-input]", "2"), drawing("#112233", ' rx="2" ry="2"')]
		])("in an SVG's markup, as its %s changes", async (_, use, src) => {
			await show({ type: "svg", src: drawing("#112233") }, how);
			use();
			await settled();
			expect(written()).toEqual({ type: "svg", src });
		});

		it.each<[string, object, () => void, () => void, [path: string, value: unknown][]]>([
			[
				"background colour, then its opacity",
				rich,
				drag(".ss-color-picker-color", "#00ff00"),
				drag(".ss-color-picker-opacity", "50"),
				[
					["background.color", "#00ff00"],
					["background.opacity", 0.5]
				]
			],
			[
				"border width, then its colour",
				rich,
				drag("[data-border-width-slider]", "3"),
				type("[data-border-color]", "#00ff00"),
				[
					["border.width", 3],
					["border.color", "#00ff00"]
				]
			],
			[
				"SVG fill, then its corner radius",
				{ type: "svg", src: drawing("#112233") },
				drag("[data-fill-color]", "#00ff00"),
				drag("[data-corner-radius-input]", "2"),
				[["src", drawing("#00ff00", ' rx="2" ry="2"')]]
			]
		])("but not over a dragged %s", async (_, asset, first, second, changes) => {
			await show(asset, how);
			const before = written();
			first();
			await settled();
			second();
			await settled();
			const after = structuredClone(asset);
			changes.forEach(([path, value]) => setNestedValue(after, path, value));
			expect([written(), edit.getResolvedClip(0, 1)?.asset]).toEqual([after, expect.objectContaining(filled(after))]);

			await edit.undo();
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
		await settled();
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

	it.each([
		["typed", type("[data-stroke-width-slider]", "3")],
		["dragged", drag("[data-stroke-width-slider]", "2", "3")]
	])("in a stroke moved from the font to the text, as its width is %s", async (_, use) => {
		const { stroke, ...asset } = rich;
		await show({ ...asset, font: { ...font, stroke: { ...stroke, width: 1 } } }, "on a clip added later");
		use();
		await settled();
		expect(written()).toEqual({ ...asset, stroke: { ...stroke, width: 3 } });
	});
});
