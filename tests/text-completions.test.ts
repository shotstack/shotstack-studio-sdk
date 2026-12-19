/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { mergeFields } from "@core/merge/merge-fields-plugin";
import type { StudioPlugin } from "@core/plugins";
import { UIController } from "@core/ui/ui-controller";
import type { RichTextAsset } from "@schemas";
import * as pixi from "pixi.js";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// Text editing and schema validation stay real; rendering needs no GPU or font downloads.
jest.mock("@shotstack/shotstack-canvas", () => ({
	...jest.requireActual("@shotstack/shotstack-canvas"),
	createTextEngine: async () => ({
		validate: (value: unknown) => ({ value }),
		createRenderer: () => ({ render: async () => {} }),
		renderFrame: async () => [],
		destroy: () => {}
	})
}));

// jsdom loads no fonts, and a text clip loads its font again once its text changes
Object.assign(globalThis, {
	FontFace: class {
		load(): Promise<this> {
			return Promise.resolve(this);
		}
	}
});
Object.defineProperty(document, "fonts", { value: { add: () => {} } });

describe("suggestions while typing a text", () => {
	let edit: Edit;
	let ui: UIController;
	let area: HTMLTextAreaElement;

	async function start(plugins: StudioPlugin[]): Promise<void> {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "rich-text", text: "Original" }, start: 0, length: 1 }] }] },
			merge: [
				{ find: "NAME", replace: "Jane" },
				{ find: "NICKNAME", replace: "J" },
				{ find: "CITY", replace: "Perth" }
			],
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		plugins.forEach(plugin => edit.use(plugin));
		// Measuring text needs a DOM canvas; its size doesn't matter here.
		jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
		const canvas = {
			setUIController: jest.fn(),
			getLayoutTier: () => undefined,
			setStageReserve: jest.fn(),
			getContentBounds: () => ({ top: 0, left: 0, right: 1920, bottom: 1080 })
		} as unknown as Canvas;
		ui = UIController.create(edit, canvas, { selectionHandles: false });
		ui.mount(document.body);
		edit.selectClip(0, 0);
		document.querySelector<HTMLButtonElement>('.ss-toolbar.visible [data-action="text-edit-toggle"]')!.click();
		area = document.querySelector<HTMLTextAreaElement>(".ss-toolbar.visible [data-text-edit-area]")!;
		jest.useFakeTimers();
	}

	afterEach(() => {
		ui.dispose();
		edit.dispose();
		jest.useRealTimers();
		jest.restoreAllMocks();
		document.body.replaceChildren();
	});

	/** Types `before`, leaving the caret ahead of `after` */
	function type(before: string, after = ""): void {
		area.value = before + after;
		area.setSelectionRange(before.length, before.length);
		area.dispatchEvent(new Event("input", { bubbles: true }));
	}
	const items = () => [...document.querySelectorAll<HTMLElement>(".ss-toolbar.visible .ss-autocomplete-popup.visible .ss-autocomplete-item")];
	const shown = () => items().map(item => [...item.children].map(part => part.textContent));
	const saved = () => (edit.getEdit().timeline.tracks[0].clips[0].asset as RichTextAsset).text;
	const showing = () => (edit.getResolvedEdit().timeline.tracks[0].clips[0].asset as RichTextAsset).text;

	it("suggests nothing without a plugin", async () => {
		await start([]);
		type("Hi {{ N");

		expect(items()).toEqual([]);
	});

	it("suggests the edit's fields the typing matches, and puts the one picked in", async () => {
		await start([mergeFields()]);
		type("Hi {{ N", "!");

		expect(shown()).toEqual([
			["{{ NAME }}", "Jane"],
			["{{ NICKNAME }}", "J"]
		]);

		items()[1]!.click();
		await jest.advanceTimersByTimeAsync(150);

		expect([area.value, area.selectionStart]).toEqual(["Hi {{ NICKNAME }}!", 17]);
		expect([saved(), showing()]).toEqual(["Hi {{ NICKNAME }}!", "Hi J!"]);
		expect(items()).toEqual([]);
	});

	it("picks with the keys", async () => {
		await start([mergeFields()]);
		type("{{ ");
		const key = (name: string) => area.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

		key("ArrowDown");
		key("ArrowDown");
		key("ArrowDown");
		key("ArrowUp");
		key("Enter");

		expect(area.value).toBe("{{ NICKNAME }}");
		type("{{ C");
		key("Escape");
		expect(items()).toEqual([]);
	});

	it("shows a plugin's suggestions as text, and puts one in place of the typing its trigger matched", async () => {
		const tags: StudioPlugin = {
			name: "tags",
			setup: ({ unstable_areas: areas }) =>
				areas.add("completions", {
					id: "tags",
					trigger: /:(\w*)$/,
					suggest: query => [{ text: `<img src=x>${query}`, detail: "<b>bold</b>" }]
				})
		};
		await start([tags]);
		type("A :sm", " B");

		expect(shown()).toEqual([["<img src=x>sm", "<b>bold</b>"]]);
		expect(document.querySelector(".ss-autocomplete-item img, .ss-autocomplete-item b")).toBeNull();

		items()[0]!.click();
		expect(area.value).toBe("A <img src=x>sm B");
	});
});
