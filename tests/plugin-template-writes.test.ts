/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import { EditSchema, type Clip } from "@schemas";
import * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// Pixi reports the shape player's nested Graphics as deprecated
pixi.deprecation.quiet = true;

const TEXT = { type: "text", text: "Hi" } as const;

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;

/** The studio's shape, then these clips after it, a second each */
async function mount(...assets: Clip["asset"][]): Promise<string[]> {
	// jsdom has no 2D context to measure text with
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	({ edit, canvas } = await mountStudio(made =>
		made.use({
			name: "acme-writes",
			setup: given => {
				context = given;
			}
		})
	));
	await context.unstable_actions.run("merge.set", { find: "NAME", replace: "Bo" });
	await context.unstable_actions.run("merge.set", { find: "TWO", replace: "2" });
	await assets.reduce((last, asset, at) => last.then(() => edit.addClip(0, { asset, start: 2 + at, length: 1 })), Promise.resolve<unknown>(null));
	return assets.map((_, at) => edit.getClipId(0, at + 1)!);
}

afterEach(() => {
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
});

const clips = () => edit.getEdit().timeline.tracks[0].clips;
const valid = () => EditSchema.safeParse(edit.getEdit()).success;
/** False when refused, and "failed" when the run throws */
const run = (action: string, payload: unknown) => context.unstable_actions.run(action, payload).catch(() => "failed");

describe("clip.timing", () => {
	it("clip.timing sets an auto length and undo restores it", async () => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.timing", { clipId, length: "auto" });
		const { length } = clips()[1];
		if (ran === true) await edit.undo();

		expect([ran, length, clips()[1].length]).toEqual([true, "auto", 1]);
	});

	it("takes a length of 0", async () => {
		const [clipId] = await mount(TEXT);

		expect([await run("clip.timing", { clipId, length: 0 }), clips()[1].length, valid()]).toEqual([true, 0, true]);
	});

	it("sets a start and a length in one undo step", async () => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.timing", { clipId, start: 4, length: "end" });
		const { start, length } = clips()[1];
		if (ran === true) await edit.undo();

		expect([start, length, clips()[1].start, clips()[1].length]).toEqual([4, "end", 2, 1]);
	});
});

describe("both refuse, and change nothing,", () => {
	it.each(["asset.__proto__.place", "__proto__.place", "asset.constructor.prototype.place"])("a path the clip has no place for: %s", async path => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.template", { clipId, path, template: "Yo" });
		// Under jest a cloned clip's objects share another prototype than the test's own
		const shared = [{}, structuredClone({})].map(made => Object.getPrototypeOf(made) as object);
		const found = shared.map(prototype => Reflect.get(prototype, "place"));
		// Every object in the tests to come would have it too
		shared.forEach(prototype => Reflect.deleteProperty(prototype, "place"));

		expect([ran, found]).toEqual([false, [undefined, undefined]]);
	});
});

it("deleting a track gives a clip that follows another by its alias the start it shows", async () => {
	const asset = { type: "shape", shape: "rectangle", rectangle: { width: 4, height: 2 } } as Clip["asset"];
	await mount();
	await edit.loadEdit({
		...edit.getEdit(),
		merge: [{ find: "NAME", replace: "main" }],
		timeline: { tracks: [{ clips: [{ asset, alias: "{{ NAME }}", start: 3, length: 1 } as Clip] }, { clips: [{ asset, start: 0, length: 1 }] }] }
	});
	await run("clip.move", { clipId: edit.getClipId(0, 0), x: 5, y: 0 });
	await edit.updateClip(1, 0, { start: "alias://main" });
	await edit.deleteTrack(0);

	expect(clips().map(({ start }) => start)).toEqual([3]);
});
