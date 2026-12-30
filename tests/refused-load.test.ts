/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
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
const UNKNOWN = /^Alias reference "alias:\/\/nope" not found/;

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

const state = () => ({
	edit: edit.getEdit({ includeIds: true }),
	resolved: structuredClone(edit.getResolvedEdit()),
	size: edit.getOutputSize(),
	background: edit.getTimelineBackground(),
	field: edit.getMergeFieldForProperty(edit.getClipId(0, 0)!, "opacity"),
	selected: edit.getSelectedClipInfo()?.clipIndex
});
/** The edit as a host would write it back, with something changed */
const changed = (change: (clips: Clips, edit: EditConfig) => void): EditConfig => {
	const next = edit.getEdit();
	change(next.timeline.tracks[0]!.clips as unknown as Clips, next);
	return next;
};

/** The next change is told, and undo then goes back through what the history had */
const goesOn = async (): Promise<void> => {
	heard.length = 0;
	await edit.updateClip(0, 1, { opacity: 0.3 });
	expect(heard).toEqual(expect.arrayContaining([EditEvent.ClipUpdated, EditEvent.EditChanged]));
	await edit.undo();
	await edit.undo();
	expect([edit.getEdit().timeline.tracks[0]!.clips[1]!.opacity, edit.canUndo]).toEqual([undefined, false]);
};

it.each([
	["a changed clip", (clips: Clips) => Object.assign(clips[1]!, { start: "alias://nope" })],
	["an added clip", (clips: Clips) => clips.push(clip("alias://nope"))]
])("a load refused for an alias on %s touches nothing", async (_, change) => {
	const before = state();
	const players = edit.getTracks().flat();

	await expect(edit.loadEdit(changed(change))).rejects.toThrow(UNKNOWN);

	expect(edit.getEdit({ includeIds: true })).toStrictEqual(before.edit);
	expect(state()).toStrictEqual(before);
	expect(
		edit
			.getTracks()
			.flat()
			.map(player => players.indexOf(player))
	).toEqual([0, 1]);
	expect([heard, edit.canRedo]).toEqual([[], true]);
	await goesOn();
});

it("a load refused part way puts back what it had changed, and tells of the edit it leaves", async () => {
	const before = state();
	const viewport = jest.fn();
	edit.getInternalEvents().on(InternalEvent.ViewportSizeChanged, viewport);

	// The size is set by the time the background fails
	jest.spyOn(edit as unknown as { setTimelineBackgroundInternal: () => void }, "setTimelineBackgroundInternal").mockImplementationOnce(() => {
		throw new Error("fails");
	});
	const next = changed((clips, { timeline, output }) => {
		Object.assign(clips[1]!, { start: 4 });
		Object.assign(output, { size: { width: 720, height: 1280 } });
		Object.assign(timeline, { background: "#222222" });
	});
	await expect(edit.loadEdit(next)).rejects.toThrow("fails");

	expect(state()).toStrictEqual(before);
	expect(viewport).toHaveBeenLastCalledWith({ width: 1280, height: 720, backgroundColor: "#111111" });
	expect(heard.at(-1)).toBe(EditEvent.TimelineUpdated);
	// The changes it made took the redo entry with them
	expect(edit.canRedo).toBe(false);
	await goesOn();
});

it("a load that fails with the clips already gone brings them back", async () => {
	const before = state();
	jest.spyOn(edit as unknown as { initializeFromDocument: () => Promise<void> }, "initializeFromDocument").mockRejectedValueOnce(new Error("fails"));

	await expect(edit.loadEdit(changed(clips => clips.pop()))).rejects.toThrow("fails");

	expect(state()).toStrictEqual(before);
	expect(
		edit
			.getTracks()
			.flat()
			.map(player => player.clipId)
	).toEqual([edit.getClipId(0, 0), edit.getClipId(0, 1)]);
	await edit.redo();
	expect(edit.getEdit().timeline.tracks[0]!.clips[1]!.opacity).toBe(0.8);
	await edit.undo();
	await goesOn();
});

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
