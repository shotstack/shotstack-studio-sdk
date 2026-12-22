/**
 * @jest-environment jsdom
 */
import { SvgPlayer } from "@canvas/players/svg-player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import type { PluginContext } from "@core/plugins";
import { UIController } from "@core/ui/ui-controller";
import type { Clip } from "@schemas";
import { formatClipErrorMessage } from "@timeline/error-messages";
import * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;
let ui: UIController | undefined;

const SHAPE: Clip["asset"] = { type: "shape", shape: "rectangle", rectangle: { width: 100, height: 100 } };

/** The studio's shape from 0 s to 2 s */
async function mount(): Promise<void> {
	// jsdom has no 2D context to measure text with
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	({ edit, canvas } = await mountStudio(made =>
		made.use({
			name: "acme-reads",
			setup: given => {
				context = given;
			}
		})
	));
}

afterEach(() => {
	ui?.dispose();
	ui = undefined;
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
});

const tick = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

describe("clip reads", () => {
	it("give each track's clips with their times resolved, the top track first, as a copy", async () => {
		await mount();
		await edit.addClip(0, { asset: SHAPE, start: "auto", length: 3 });
		await edit.addTrack(0, { clips: [{ asset: SHAPE, start: 1, length: "end" }] });
		const tracks = context.unstable_getTracks();
		const timing = tracks.map(track => track.map(({ id, start, length }) => [id, start, length]));
		(tracks[0][0] as { start: number }).start = 99;

		expect([timing, context.unstable_getTracks()[0][0].start]).toEqual([
			[
				[[edit.getClipId(0, 0), 1, 4]],
				[
					[edit.getClipId(1, 0), 0, 2],
					[edit.getClipId(1, 1), 2, 3]
				]
			],
			1
		]);
	});

	it("tell a generation under way, and why one failed", async () => {
		await mount();
		await edit.addTrack(0, { clips: [{ asset: { type: "image", prompt: "A harbour at dusk" }, start: 0, length: 2 }] });
		const clipId = edit.getClipId(0, 0)!;
		let refuse!: (error: Error) => void;
		edit.registerAssetGenerator(
			() =>
				new Promise((_, reject) => {
					refuse = reject;
				})
		);
		const generation = edit.generateClip(clipId);
		await tick();
		const during = context.unstable_getClipStatus(clipId);
		refuse(new Error("The provider refused the prompt"));
		await generation;

		expect([during, context.unstable_getClipStatus(clipId)]).toEqual([
			{ generating: true, preparing: null, error: null },
			{ generating: false, preparing: null, error: "The provider refused the prompt" }
		]);
	});

	it("report each change of status until the plugin is removed", async () => {
		await mount();
		const clipId = edit.getClipId(0, 0)!;
		const internal = edit.getInternalEvents();
		let heard = 0;
		context.unstable_onClipStatus(() => {
			heard += 1;
		});
		const changes = [
			() => internal.emit(EditEvent.ClipLoadFailed, { trackIndex: 0, clipIndex: 0, error: "Failed", assetType: "shape" }),
			() => internal.emit(EditEvent.ClipGenerationStarted, { clipId }),
			() => internal.emit(EditEvent.ClipGenerationCompleted, { clipId }),
			() => internal.emit(EditEvent.ClipGenerationFailed, { clipId, error: "Refused" }),
			() => internal.emit(EditEvent.ClipCaptureStarted, { clipId, assetType: "html5" }),
			() => internal.emit(InternalEvent.CaptureProgressChanged, { clipId }),
			() => internal.emit(EditEvent.ClipCaptureCompleted, { clipId, assetType: "html5", frameCount: 30 }),
			() => internal.emit(EditEvent.ClipCaptureFailed, { clipId, assetType: "html5", error: "Failed", fallback: "live" }),
			() => edit.assetLoader.loadTracker.emit("onAssetLoadInfoUpdated", { registry: {} })
		];
		changes.forEach(change => change());
		const installed = heard;
		edit.removePlugin("acme-reads");
		changes.forEach(change => change());
		await tick();

		expect([installed, heard]).toEqual([changes.length, changes.length]);
	});

	it("tell why an asset failed to load, as our timeline words it", async () => {
		await mount();
		// The svg renderer's wasm can't start under jest
		const renderer = SvgPlayer as unknown as { initializeResvg(): Promise<void> };
		jest.spyOn(renderer, "initializeResvg").mockRejectedValue(new Error("Failed to load SVG image"));
		jest.spyOn(console, "error").mockImplementation(() => undefined);
		await edit.addTrack(0, {
			clips: [{ asset: { type: "svg", src: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>' }, start: 0, length: 2 }]
		});
		await edit.whenSettled();

		expect(context.unstable_getClipStatus(edit.getClipId(0, 0)!)).toEqual({
			generating: false,
			preparing: null,
			error: formatClipErrorMessage("Failed to load SVG image", "svg")
		});
	});

	it("tell how far an html5 clip has prepared, and nothing of a clip that is gone", async () => {
		await mount();
		const clipId = edit.getClipId(0, 0)!;
		// Preparing bakes an html5 clip's frames, which takes a browser
		jest.spyOn(edit, "getClipCaptureProgress").mockReturnValue(0.4);

		expect([context.unstable_getClipStatus(clipId), context.unstable_getClipStatus("gone")]).toEqual([
			{ generating: false, preparing: 0.4, error: null },
			null
		]);
	});

	it("find a clip's id by its place", async () => {
		await mount();
		await edit.addClip(0, { asset: SHAPE, start: 2, length: 3 });

		expect([0, 1, 2].map(clipIndex => context.unstable_getClipId(0, clipIndex))).toEqual([
			...context.unstable_getTracks()[0].map(({ id }) => id),
			null
		]);
	});

	it("give copies of a clip that can't change the edit, and null once it is gone", async () => {
		await mount();
		const clipId = edit.getClipId(0, 0)!;
		const read = (id: string) => [context.unstable_getResolvedClip(id), context.unstable_getTemplateClip(id)];
		const box = (clip: Clip | null) => (clip?.asset as { rectangle: { width: number } }).rectangle;
		read(clipId).forEach(clip => {
			Object.assign(clip!, { start: 99 });
			box(clip).width = 99;
		});

		expect([read(clipId).map(clip => [clip?.start, box(clip).width]), read("gone")]).toEqual([
			[
				[0, 400],
				[0, 400]
			],
			[null, null]
		]);
	});

	it("give the clip as `getEdit()` writes it, with the placeholder the resolved clip fills", async () => {
		await mount();
		await edit.actions.run("merge.set", { find: "NAME", replace: "World" });
		await edit.addTrack(0, { clips: [{ asset: { type: "text", text: "Hi" }, start: "auto", length: "end" }] });
		await edit.updateClipTemplate(0, 0, "asset.text", "Yo {{ NAME }}");
		const clipId = edit.getClipId(0, 0)!;
		const template = context.unstable_getTemplateClip(clipId);

		expect([template, (template?.asset as { text?: string })?.text, context.unstable_getResolvedClip(clipId)]).toEqual([
			edit.getEdit().timeline.tracks[0].clips[0],
			"Yo {{ NAME }}",
			expect.objectContaining({ id: clipId, start: 0, length: 2, asset: expect.objectContaining({ text: "Yo World" }) })
		]);
	});

	it("give a clip to write that adds back as another", async () => {
		await mount();
		await edit.actions.run("merge.set", { find: "NAME", replace: "World" });
		await edit.addTrack(0, { clips: [{ asset: { type: "text", text: "Hi" }, start: 0, length: 1 }] });
		await edit.updateClipTemplate(0, 0, "asset.text", "Yo {{ NAME }}");
		const template = context.unstable_getTemplateClip(edit.getClipId(0, 0)!)!;
		await context.edit.addClip(0, { ...template, start: 1 });
		const { clips } = edit.getEdit().timeline.tracks[0];

		expect([clips.map(({ asset }) => (asset as { text?: string }).text), new Set([0, 1].map(index => edit.getClipId(0, index))).size]).toEqual([
			["Yo {{ NAME }}", "Yo {{ NAME }}"],
			2
		]);
	});
});

describe("our own bars and panel", () => {
	const typing = () =>
		new Promise(resolve => {
			setTimeout(resolve, 350);
		});

	it.each<[string, Clip["asset"], string, string]>([
		["a text clip", { type: "text", text: "Yo {{ NAME }}" }, "text", "[data-text-edit-area]"],
		["a rich-text clip", { type: "rich-text", text: "Yo {{ NAME }}" }, "text", "[data-text-edit-area]"],
		["an image's prompt", { type: "image", prompt: "Yo {{ NAME }}" }, "prompt", "[data-prompt-input]"],
		["a text-to-image prompt", { type: "text-to-image", prompt: "Yo {{ NAME }}", width: 100, height: 100 }, "prompt", "[data-prompt-textarea]"],
		["a speech clip", { type: "text-to-speech", text: "Yo {{ NAME }}", voice: "Matthew" }, "text", "[data-tts-textarea]"]
	])("show the placeholder a host wrote in %s, and keep it as more is typed", async (_, asset, property, field) => {
		// The rich-text renderer's wasm can't start under jest, so pixi draws the text and says how it was asked to
		(["error", "warn", "groupCollapsed"] as const).forEach(name => jest.spyOn(console, name).mockImplementation(() => undefined));
		await mount();
		ui = UIController.create(edit, canvas);
		await edit.actions.run("merge.set", { find: "NAME", replace: "World" });
		await edit.addClip(0, { asset, start: 2, length: 2 });
		const open = async () => {
			edit.selectClip(0, 1);
			if (asset.type.startsWith("text-to-")) await edit.actions.run("toolbar.mode", { mode: "asset" });
			document.querySelector<HTMLElement>('.visible [data-action="text-edit-toggle"]')?.click();
			return document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`.visible ${field}`)!;
		};
		const input = await open();
		const shown = input.value;
		input.value += "!";
		input.dispatchEvent(new Event("input", { bubbles: true }));
		await typing();

		const written = edit.getEdit().timeline.tracks[0].clips[1].asset;
		const drawn = edit.getPlayerClip(0, 1)!.clipConfiguration.asset;
		edit.clearSelection();
		const reopened = (await open()).value;
		expect([shown, Reflect.get(written, property), Reflect.get(drawn, property), reopened]).toEqual([
			"Yo {{ NAME }}",
			"Yo {{ NAME }}!",
			"Yo World!",
			"Yo {{ NAME }}!"
		]);
	});

	it("show a bound placeholder on the speech bar's Text button, and write only the text as more is typed", async () => {
		await mount();
		ui = UIController.create(edit, canvas);
		await edit.actions.run("merge.set", { find: "NAME", replace: "World" });
		await edit.actions.run("merge.set", { find: "VOICE", replace: "Matthew" });
		await edit.addClip(0, { asset: { type: "text-to-speech", text: "Hi", voice: "{{ VOICE }}" }, start: 2, length: 2 });
		await edit.updateClipTemplate(0, 1, "asset.text", "Yo {{ NAME }}");
		edit.selectClip(0, 1);
		await edit.actions.run("toolbar.mode", { mode: "asset" });
		const label = document.querySelector(".visible [data-text-preview]")!;
		const shown = label.textContent;
		const input = document.querySelector<HTMLTextAreaElement>(".visible [data-tts-textarea]")!;
		input.value += "!";
		input.dispatchEvent(new Event("input", { bubbles: true }));
		await typing();

		expect([shown, label.textContent, edit.getEdit().timeline.tracks[0].clips[1].asset]).toEqual([
			"Yo {{ NAME }}",
			"Yo {{ NAME }}!",
			{ type: "text-to-speech", text: "Yo {{ NAME }}!", voice: "{{ VOICE }}" }
		]);
	});

	it.each([
		[
			"speech",
			{ type: "text-to-speech", text: "Yo", voice: "Matthew" },
			"asset",
			"[data-tts-textarea]",
			{ type: "audio", src: "https://cdn.example/yo.mp3" }
		],
		[
			"speech",
			{ type: "text-to-speech", text: "Yo", voice: "Matthew" },
			"generate",
			"[data-prompt-input]",
			{ type: "audio", src: "https://cdn.example/yo.mp3" }
		],
		["a prompt", { type: "text-to-image", prompt: "Yo" }, "asset", "[data-prompt-textarea]", { type: "image", src: "https://cdn.example/yo.png" }],
		["a prompt", { type: "text-to-image", prompt: "Yo" }, "generate", "[data-prompt-input]", { type: "image", src: "https://cdn.example/yo.png" }]
	])("drop %s typed as the clip's generation finishes, which leaves another type of clip: %j in %s", async (_, asset, mode, field, generated) => {
		await mount();
		ui = UIController.create(edit, canvas);
		await edit.addClip(0, { asset: asset as Clip["asset"], start: 2, length: 2 });
		edit.selectClip(0, 1);
		let finish!: (result: { url: string }) => void;
		context.unstable_registerGenerator({
			generate: () =>
				new Promise(resolve => {
					finish = resolve;
				})
		});
		const generation = edit.generateClip(edit.getClipId(0, 1)!);
		await edit.actions.run("toolbar.mode", { mode });
		const input = document.querySelector<HTMLTextAreaElement>(`.visible ${field}`)!;
		input.value = "Yo!";
		input.dispatchEvent(new Event("input", { bubbles: true }));
		finish({ url: generated.src });
		await generation;
		await typing();

		expect(edit.getEdit().timeline.tracks[0].clips[1].asset).toEqual(generated);
	});

	it("list the edit's own fonts for a rich-text clip", async () => {
		(["error", "warn", "groupCollapsed"] as const).forEach(name => jest.spyOn(console, name).mockImplementation(() => undefined));
		await mount();
		ui = UIController.create(edit, canvas);
		await edit.addFont("https://cdn.example/Brand.ttf");
		await edit.addClip(0, { asset: { type: "rich-text", text: "Hi" }, start: 2, length: 2 });
		edit.selectClip(0, 1);
		document.querySelector<HTMLElement>('.visible [data-action="font-toggle"]')!.click();

		expect(document.querySelector(".visible .ss-font-picker-custom-item-name")?.textContent).toBe("Brand");
	});

	it("tell a canvas button that nothing is selected once the selected clip's track is deleted", async () => {
		await mount();
		const clicked: unknown[] = [];
		context.registerButton({ id: "which", icon: "", tooltip: "Which clip", onClick: ({ selectedClip }) => clicked.push(selectedClip) });
		ui = UIController.create(edit, canvas);
		await edit.addTrack(0, { clips: [{ asset: SHAPE, start: 0, length: 1 }] });
		const button = document.querySelector<HTMLElement>('[data-button-id="acme-reads:which"]')!;
		edit.selectClip(0, 0);
		button.click();
		await edit.deleteTrack(0);
		button.click();

		expect(clicked).toEqual([{ trackIndex: 0, clipIndex: 0 }, null]);
	});

	it("delete nothing from the panel once the selected clip's track is deleted, as undo brings it back unselected", async () => {
		await mount();
		ui = UIController.create(edit, canvas);
		edit.areas.setLayout({ desktop: { properties: "right" } });
		await edit.addTrack(0, { clips: [{ asset: SHAPE, start: 0, length: 1 }] });
		edit.selectClip(0, 0);
		const clipId = edit.getClipId(0, 0)!;
		const button = document.querySelector<HTMLElement>(".ss-properties [data-action=delete]")!;
		await edit.deleteTrack(0);
		const without = button.getAttribute("aria-disabled");
		await edit.undo();
		const restored = [button.getAttribute("aria-disabled"), edit.getClipById(clipId) !== null];
		button.click();
		await tick();

		expect([without, restored, edit.getClipById(clipId) !== null]).toEqual(["true", ["true", true], true]);
	});

	it("delete the clip selected last from the panel", async () => {
		await mount();
		ui = UIController.create(edit, canvas);
		edit.areas.setLayout({ desktop: { properties: "right" } });
		await edit.addTrack(0, { clips: [{ asset: SHAPE, start: 0, length: 1 }] });
		const clipIds = [0, 1].map(trackIndex => edit.getClipId(trackIndex, 0)!);
		edit.selectClips(clipIds);
		document.querySelector<HTMLElement>(".ss-properties [data-action=delete]")!.click();
		await tick();

		expect(clipIds.map(clipId => edit.getClipById(clipId) !== null)).toEqual([true, false]);
	});
});
