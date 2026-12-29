/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { EditConfig } from "@schemas";
import * as pixi from "pixi.js";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

type Clips = Record<string, unknown>[];
const clip = (start: unknown, more = {}): Clips[number] => ({
	asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } },
	start,
	length: 1,
	...more
});

let edit: Edit;
let heard: string[];

beforeEach(async () => {
	edit = new Edit({
		timeline: { background: "#111111", tracks: [{ clips: [clip(0, { opacity: "{{ FADE }}" }), clip(1)] }] },
		output: { size: { width: 1280, height: 720 }, format: "mp4", fps: 25 },
		merge: [{ find: "FADE", replace: 0.5 }]
	} as unknown as EditConfig);
	await edit.load();
	await edit.updateClip(0, 1, { opacity: 0.9 });
	await edit.updateClip(0, 1, { opacity: 0.8 });
	await edit.undo();
	edit.selectClip(0, 1);
	heard = [];
	Object.values(EditEvent).forEach(name => edit.events.on(name, () => heard.push(name)));
});

afterEach(() => edit.dispose());
/** The edit as a host would write it back, with something changed */
const changed = (change: (clips: Clips, edit: EditConfig) => void): EditConfig => {
	const next = edit.getEdit();
	change(next.timeline.tracks[0]!.clips as unknown as Clips, next);
	return next;
};

describe("a load of another edit starts a new history", () => {
	const step = () => [edit.canUndo, edit.canRedo];
	const other = () => changed(clips => clips.push(clip(3)));

	it("which edit:changed finds empty, and which undo and redo leave alone", async () => {
		const loaded = other();
		const steps: boolean[][] = [];
		edit.events.on(EditEvent.EditChanged, () => steps.push(step()));
		await edit.loadEdit(loaded);

		const results = [await edit.undo(), await edit.redo()];
		expect([steps, results.map(({ message }) => message)]).toEqual([[[false, false]], ["Nothing to undo", "Nothing to redo"]]);
		expect(edit.getEdit()).toEqual(loaded);
	});

	it("with the changes made to it while it loads", async () => {
		const loaded = other();
		// Its clips have their players by the time it pairs its mattes
		jest.spyOn(edit, "normalizeLumaAttachments").mockImplementationOnce(async () => {
			await edit.updateClip(0, 2, { opacity: 0.4 });
		});
		await edit.loadEdit(loaded);
		expect(step()).toEqual([true, false]);

		await edit.undo();
		expect([edit.getEdit(), step()]).toEqual([loaded, [false, true]]);
	});
});
