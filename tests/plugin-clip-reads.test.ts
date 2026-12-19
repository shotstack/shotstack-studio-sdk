/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { SvgPlayer } from "@canvas/players/svg-player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import type { PluginContext } from "@core/plugins";
import type { Clip } from "@schemas";
import { formatClipErrorMessage } from "@timeline/error-messages";

import { mountStudio } from "./helpers/studio-canvas";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;

const SHAPE: Clip["asset"] = { type: "shape", shape: "rectangle", rectangle: { width: 100, height: 100 } };

/** The studio's shape from 0 s to 2 s */
async function mount(): Promise<void> {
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
});
