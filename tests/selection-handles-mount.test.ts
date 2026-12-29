/**
 * @jest-environment node
 */

import * as pixi from "pixi.js";

import handlesOn from "./helpers/handles-on";
import selectOnEdit from "./helpers/selection-handles-edit";

import installGenerator from "./helpers/install-generator";

describe("SelectionHandles mounted while a clip is selected", () => {
	it.each([
		["after a remount", false],
		["after a selection made with none mounted", true]
	])("show on the clip %s", async (_, reselect) => {
		const { edit, handles } = await selectOnEdit();
		handles.dispose();
		if (reselect) {
			edit.clearSelection();
			edit.selectClip(0, 0);
		}
		const overlay = new pixi.Container();
		const mounted = handlesOn(edit, { layer: overlay });

		mounted.draw();

		expect(overlay.children.some(child => child.visible)).toBe(true);
		mounted.dispose();
		edit.dispose();
	});
});

it("SelectionHandles take a drag's guides with them", async () => {
	const { edit, handles } = await selectOnEdit();
	handles.dispose();
	const clearAlignmentGuides = jest.fn();

	handlesOn(edit, { clearAlignmentGuides }).dispose();

	expect(clearAlignmentGuides).toHaveBeenCalled();
	edit.dispose();
});

it.each([
	["afterwards", false],
	["under way as it lands", true]
])("SelectionHandles show on the new player a generation gives their clip, and drag it, with a drag %s", async (_, dragging) => {
	const { edit, handles, player, touch, drag, lift, dispose } = await selectOnEdit({
		asset: { type: "image", prompt: "Hi" },
		offset: undefined
	});
	installGenerator(edit, async () => ({ url: "https://example.com/a.png" }));
	const clipId = edit.getClipId(0, 0)!;
	const told = jest.fn();
	edit.events.on("clip:selected", told);
	if (dragging) {
		touch(200, 150);
		drag(250, 200);
	}
	await edit.generateClip(clipId);
	const made = edit.getPlayerByClipId(clipId)!;
	made.applyPlayheadState();
	if (!dragging) touch(200, 150);
	drag(300, 250);
	lift(300, 250);
	handles.draw();

	const { container } = handles as unknown as { container: pixi.Container };
	const { x, y } = edit.getClipFrame(clipId)!;
	expect([made !== player, told.mock.calls]).toEqual([true, []]);
	expect([container.visible, container.x, container.y]).toEqual([true, x, y]);
	expect(edit.getClip(0, 0)?.offset).toEqual({ x: expect.closeTo(100 / 1920, 5), y: expect.closeTo(-100 / 1080, 5) });
	dispose();
});
