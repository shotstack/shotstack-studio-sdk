/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { mergeFields } from "@core/merge/merge-fields-plugin";
import { UIController } from "@core/ui/ui-controller";
import * as pixi from "pixi.js";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// Every image loads as a blank texture, so the edit needs no network.
jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: { on: jest.fn(), off: jest.fn() }
	}))
}));

// jsdom loads no fonts, and a text clip loads its font again once it changes
Object.assign(globalThis, {
	FontFace: class {
		load(): Promise<this> {
			return Promise.resolve(this);
		}
	}
});
Object.defineProperty(document, "fonts", { value: { add: () => {} } });

const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve, 0);
	});

describe("the merge fields plugin", () => {
	let edit: Edit;
	let ui: UIController;

	const canvas = (): Canvas =>
		({
			setUIController: () => {},
			setStageInset: () => {},
			setStageReserve: () => {},
			getContentBounds: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
			getLayoutTier: () => undefined,
			zoomBy: () => {},
			zoomToFit: () => {},
			overlayContainer: {}
		}) as unknown as Canvas;

	async function start(options: { mergeFields?: boolean } = { mergeFields: true }): Promise<void> {
		edit = new Edit({
			timeline: {
				tracks: [
					{ clips: [{ asset: { type: "text", text: "Hi {{ NAME }}" }, start: 0, length: "{{ LENGTH }}" }] },
					{ clips: [{ asset: { type: "image", src: "{{ PHOTO }}" }, start: 0, length: 2 }] },
					{ clips: [{ asset: { type: "image", src: "https://example.com/plain.jpg" }, start: 0, length: 2 }] }
				]
			},
			merge: [
				{ find: "NAME", replace: "Jane" },
				{ find: "LENGTH", replace: "2" },
				{ find: "PHOTO", replace: "https://example.com/a.jpg" }
			],
			output: { size: { width: 1280, height: 720 }, format: "mp4" }
		});
		await edit.load();
		// jsdom has no canvas to measure text with, and a changed text clip lays its text out again
		jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		ui = UIController.create(edit, canvas(), { selectionHandles: false, ...options });
	}

	const section = () => document.querySelector<HTMLButtonElement>('.ss-canvas-toolbar [data-section="merge-fields:variables"]');
	const rows = () =>
		[...document.querySelectorAll(".ss-variable-item")].map(row => [
			row.querySelector(".ss-variable-name")?.textContent,
			row.querySelector("input")?.value
		]);
	const input = (find: string) =>
		[...document.querySelectorAll<HTMLInputElement>(".ss-variable-item input")].find(field =>
			field.closest(".ss-variable-item")?.textContent?.includes(`{{ ${find} }}`)
		)!;
	const value = (find: string) => edit.getEdit().merge?.find(field => field.find === find)?.replace;
	const change = async (find: string, text: string) => {
		input(find).value = text;
		input(find).dispatchEvent(new Event("change"));
		await settle();
	};
	const add = async (text: string) => {
		document.querySelector<HTMLButtonElement>('[aria-label="Add merge field"]')!.click();
		const field = document.querySelector<HTMLInputElement>(".ss-variables-add-input")!;
		field.value = text;
		field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		await settle();
	};

	afterEach(() => {
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
		delete (globalThis as { fetch?: unknown }).fetch;
		jest.restoreAllMocks();
	});

	it("lists the edit's merge fields in a section of the canvas toolbar", async () => {
		await start();

		section()!.click();

		expect([section()!.getAttribute("aria-label"), rows()]).toEqual([
			"Merge Fields",
			[
				["{{ NAME }}", "Jane"],
				["{{ LENGTH }}", "2"],
				["{{ PHOTO }}", "https://example.com/a.jpg"]
			]
		]);
	});

	it("shows a value as text, whatever markup it holds", async () => {
		await start();
		await edit.actions.run("merge.set", { find: "NAME", replace: '"><img src="x">' });

		section()!.click();

		expect([document.querySelector(".ss-canvas-toolbar img"), input("NAME").value]).toEqual([null, '"><img src="x">']);
	});

	it("sets a value as one undo step, and shows the value an undo puts back", async () => {
		await start();
		section()!.click();

		await change("NAME", "Joe");
		const set = value("NAME");
		await edit.undo();

		expect([set, value("NAME"), input("NAME").value]).toEqual(["Joe", "Jane", "Jane"]);
	});

	it("shows why a value is refused, and leaves the field as it was", async () => {
		await start();
		section()!.click();
		const reason = edit.actions.can("merge.set", { find: "LENGTH", replace: "soon" });

		await change("LENGTH", "soon");

		expect([reason, value("LENGTH"), input("LENGTH").classList.contains("error"), input("LENGTH").title]).toEqual([
			expect.any(String),
			"2",
			true,
			reason
		]);
	});

	it("sets a source only to a URL that answers", async () => {
		globalThis.fetch = jest.fn(async () => ({ ok: false, status: 404, statusText: "Not Found" })) as never;
		await start();
		section()!.click();

		await change("PHOTO", "https://example.com/gone.jpg");

		expect([value("PHOTO"), input("PHOTO").title]).toEqual(["https://example.com/a.jpg", "URL returned 404 Not Found"]);
	});

	it("adds a field named in capitals, and removes one while its clip keeps the value it shows", async () => {
		await start();
		section()!.click();

		await add("first name");
		document.querySelector<HTMLButtonElement>(`[aria-label="Remove {{ NAME }}"]`)!.click();
		await settle();

		expect([rows().map(([name]) => name), value("FIRST_NAME"), edit.getEdit().timeline.tracks[0].clips[0].asset]).toEqual([
			["{{ LENGTH }}", "{{ PHOTO }}", "{{ FIRST_NAME }}"],
			"",
			expect.objectContaining({ text: "Hi Jane" })
		]);
	});

	it("adds no field a plugin refuses", async () => {
		await start();
		edit.use({
			name: "fixed",
			setup: ({ unstable_onTransaction }) => unstable_onTransaction({ veto: proposed => (proposed.merge ? "merge values are fixed" : undefined) })
		});
		section()!.click();

		await add("title");

		expect([edit.getEdit().merge?.length, rows().length]).toEqual([3, 3]);
	});

	it("is installed by the mergeFields option, and leaves with the UI that installed it", async () => {
		await start();
		const shown = section() !== null;

		ui.dispose();

		expect(shown).toBe(true);
		expect(() => edit.use(mergeFields())).not.toThrow();
	});

	it("leaves a host's own install alone", async () => {
		await start({ mergeFields: false });
		ui.dispose();
		edit.use(mergeFields());

		ui = UIController.create(edit, canvas(), { selectionHandles: false, mergeFields: true });
		ui.dispose();

		expect(() => edit.use(mergeFields())).toThrow('Plugin "merge-fields" is already installed');
	});

	describe("dynamic source", () => {
		const advanced = () => document.querySelector<HTMLButtonElement>('.ss-media-toolbar [data-section="merge-fields:advanced"]');
		const toggle = () => document.querySelector<HTMLInputElement>('.ss-media-toolbar input[aria-label="Dynamic Source"]')!;
		const url = () => document.querySelector<HTMLInputElement>(".ss-media-toolbar .ss-dynamic-input")!;
		const asset = (track: number) => edit.getEdit().timeline.tracks[track].clips[0].asset;
		const flip = async (on: boolean) => {
			toggle().checked = on;
			toggle().dispatchEvent(new Event("change"));
			await settle();
		};
		const enter = async (text: string) => {
			url().focus();
			url().value = text;
			url().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
			await settle();
		};

		beforeEach(() => {
			globalThis.fetch = jest.fn(async (address: string) => ({ ok: !address.includes("gone"), status: 404, statusText: "Not Found" })) as never;
		});

		it("binds a clip's source to a new field from a URL that answers, as one undo step", async () => {
			await start();
			edit.selectClip(2, 0);
			advanced()!.click();

			await flip(true);
			await enter("https://example.com/b.jpg");
			const bound = [asset(2), value("MEDIA_1")];
			await edit.undo();

			expect([bound, asset(2), value("MEDIA_1")]).toEqual([
				[expect.objectContaining({ src: "{{ MEDIA_1 }}" }), "https://example.com/b.jpg"],
				expect.objectContaining({ src: "https://example.com/plain.jpg" }),
				undefined
			]);
		});

		it("applies a URL to the clip it was typed for when the selection moves first", async () => {
			await start();
			edit.selectClip(2, 0);
			advanced()!.click();
			await flip(true);
			url().value = "https://example.com/b.jpg";

			edit.selectClip(1, 0);
			url().blur();
			await settle();

			expect([asset(2), value("PHOTO")]).toEqual([expect.objectContaining({ src: "{{ MEDIA_1 }}" }), "https://example.com/a.jpg"]);
		});

		it("shows the URL of a clip selected while another clip's URL is being edited", async () => {
			await start();
			edit.selectClip(2, 0);
			advanced()!.click();
			url().focus();
			url().value = "https://example.com/typed.jpg";
			globalThis.fetch = jest.fn(async () => ({ ok: false, status: 404, statusText: "Not Found" })) as never;

			edit.selectClip(1, 0);
			await settle();

			expect([toggle().checked, url().value, url().title]).toEqual([true, "https://example.com/a.jpg", ""]);
		});

		it("refuses a URL that doesn't answer", async () => {
			await start();
			edit.selectClip(2, 0);
			advanced()!.click();

			await flip(true);
			await enter("https://example.com/gone.jpg");

			expect([asset(2), url().title]).toEqual([expect.objectContaining({ src: "https://example.com/plain.jpg" }), "URL returned 404 Not Found"]);
		});

		it("shows a bound source's URL, sets a new one as its field's value, and keeps the URL it shows when turned off", async () => {
			await start();
			edit.selectClip(1, 0);
			advanced()!.click();
			const shown = [toggle().checked, url().value];

			await enter("https://example.com/c.jpg");
			const set = value("PHOTO");
			await flip(false);

			expect([shown, set, asset(1), value("PHOTO")]).toEqual([
				[true, "https://example.com/a.jpg"],
				"https://example.com/c.jpg",
				expect.objectContaining({ src: "https://example.com/c.jpg" }),
				undefined
			]);
		});
	});
});
