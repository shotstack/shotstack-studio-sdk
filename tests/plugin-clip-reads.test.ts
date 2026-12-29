/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;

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
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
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
