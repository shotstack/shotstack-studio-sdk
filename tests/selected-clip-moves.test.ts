/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { Clip, EditConfig } from "@schemas";
import * as pixi from "pixi.js";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

const clip = (start: unknown, more = {}): Clip =>
	({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 1, ...more }) as Clip;

let edit: Edit;
let heard: unknown[];

const load = async (clips: Clip[]): Promise<void> => {
	edit = new Edit({
		timeline: { tracks: [{ clips }, { clips: [clip(0)] }] },
		output: { size: { width: 1280, height: 720 }, format: "mp4" }
	} as EditConfig);
	await edit.load();
	edit.selectClip(0, 1);
	heard = [];
	edit.events.on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => heard.push([trackIndex, clipIndex]));
	edit.events.on(EditEvent.SelectionCleared, () => heard.push("cleared"));
	edit.events.on(EditEvent.EditChanged, () => heard.push("changed"));
};

beforeEach(() => load([clip(0), clip(1), clip(2)]));
afterEach(() => edit.dispose());

const selected = () => {
	const info = edit.getSelectedClipInfo();
	const at = info && edit.getClipPositionById(info.player.clipId!);
	const drawn = at && edit.getPlayerClip(at.trackIndex, at.clipIndex) === info.player;
	return { ids: edit.editorState.get().selection, at: at && [at.trackIndex, at.clipIndex], drawn };
};

it("says nothing of a selected clip that stays where it is", async () => {
	await edit.deleteClip(0, 2);
	await edit.updateClip(0, 1, { opacity: 0.5 });
	await edit.undo();

	expect([selected().at, heard]).toEqual([
		[0, 1],
		["changed", "changed", "changed"]
	]);
});
