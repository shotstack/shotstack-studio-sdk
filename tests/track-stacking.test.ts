/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { frames, mountStudio } from "./helpers/studio-canvas";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

let edit: Edit;
let canvas: Canvas;
let ids: Record<string, string>;

/** Shapes that fill the frame, on one track in this order. Each is named by its key. */
const open = async (clips: Record<string, { start: unknown; length?: number }>): Promise<void> => {
	const asset = { type: "shape", shape: "rectangle", rectangle: { width: 1280, height: 720 } };
	const track = Object.values(clips).map(clip => ({ asset, length: 4, ...clip })) as Clip[];
	await edit.loadEdit({ ...edit.getEdit(), timeline: { tracks: [{ clips: track }] } });
	ids = Object.fromEntries(Object.keys(clips).map((name, index) => [name, edit.getClipId(0, index)!]));
	edit.seek(3);
};
/** The clips from the bottom up as a frame draws them, and the one a click lands on */
const drawn = () => {
	frames(canvas, 1);
	const name = (clipId: string | null) => Object.keys(ids).find(key => ids[key] === clipId);
	const { children } = edit.getPlayerByClipId(Object.values(ids)[0])!.getContainer().parent!;
	const order = children.map(child => name(Object.values(ids).find(id => edit.getPlayerByClipId(id)!.getContainer() === child)!));
	return [order.join(" "), name(edit.getClipIdAt(640, 360))];
};
const setStart = (name: string, start: number) => edit.updateClipById(ids[name], { start });

beforeEach(async () => {
	({ edit, canvas } = await mountStudio());
	const element = canvas.application.canvas;
	element.getBoundingClientRect = () => DOMRect.fromRect({ width: element.width, height: element.height });
});

afterEach(() => {
	canvas.dispose();
	edit.dispose();
});

describe("clips that overlap on one track", () => {
	it("stack by when they start, whatever order they are listed in", async () => {
		await open({ late: { start: 2 }, early: { start: 0 }, middle: { start: 1 } });

		expect(drawn()).toEqual(["early middle late", "late"]);
	});

	it("stack by their order in the list when they start together, through an undo and a redo", async () => {
		await open({ first: { start: 2 }, second: { start: 0 } });
		const seen = [drawn()];
		await setStart("first", 0);
		seen.push(drawn());
		await edit.undo();
		seen.push(drawn());
		await edit.redo();
		seen.push(drawn());

		const [apart, together] = [
			["second first", "first"],
			["first second", "second"]
		];
		expect(seen).toEqual([apart, together, apart, together]);
	});

	it("change places part way through a drag, and back when it is cancelled", async () => {
		await open({ still: { start: 1 }, dragged: { start: 0 } });
		const gesture = edit.beginTransaction();
		gesture.update(ids["dragged"], { start: 2 });
		const during = drawn();
		gesture.cancel();

		expect([during, drawn()]).toEqual([
			["still dragged", "dragged"],
			["dragged still", "still"]
		]);
	});

	it.each([
		["auto", { lead: { start: 0, length: 2 }, led: { start: "auto" }, other: { start: 1 } }, { length: 0.5 }],
		["an alias", { lead: { start: 2, alias: "lead" }, led: { start: "alias://lead" }, other: { start: 1 } }, { start: 0 }]
	])("follow a start set by %s", async (_, clips, update) => {
		await open(clips);
		const order = () => drawn()[0]!.replace("lead ", "");
		const before = order();
		await edit.updateClipById(ids["lead"], update);

		expect([before, order()]).toEqual(["other led", "led other"]);
	});
});
