/**
 * @jest-environment node
 */

import { SelectionHandles } from "@core/ui/selection-handles";
import * as pixi from "pixi.js";

import selectOnEdit from "./helpers/selection-handles-edit";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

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
		const mounted = new SelectionHandles(edit);
		mounted.mount(overlay, { stage: new pixi.Container(), canvas: new EventTarget() } as unknown as pixi.Application);

		mounted.update(0, 0);
		mounted.draw();

		expect(overlay.children.some(child => child.visible)).toBe(true);
		mounted.dispose();
		edit.dispose();
	});
});
