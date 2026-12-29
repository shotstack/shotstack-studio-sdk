/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";

/** An edit whose clip draws at the given bounds, on a renderer at the given pixel density */
function editShowing(bounds: { x: number; y: number; width: number; height: number }, resolution: number): Edit {
	const player = { isActive: () => true, getContainer: () => ({ getBounds: () => bounds }) };
	return Object.assign(Object.create(Edit.prototype), {
		getPlayerClip: () => player,
		canvas: { application: { renderer: { resolution } } }
	});
}

describe("clip viewport rect", () => {
	it("gives the clip's bounds in CSS pixels at any pixel density", () => {
		const bounds = { x: 120, y: 80, width: 400, height: 225 };
		const rects = [1, 2].map(resolution => editShowing(bounds, resolution).getClipViewportRect(0, 0));

		expect(rects).toEqual([
			{ left: 120, top: 80, width: 400, height: 225 },
			{ left: 120, top: 80, width: 400, height: 225 }
		]);
	});

	it("gives none while the clip draws nothing", () => {
		const rects = [
			{ x: 0, y: 0, width: 0, height: 0 },
			{ x: 120, y: 80, width: 0, height: 0 },
			{ x: 120, y: 80, width: 400, height: 0 }
		].map(bounds => editShowing(bounds, 1).getClipViewportRect(0, 0));

		expect(rects).toEqual([null, null, { left: 120, top: 80, width: 400, height: 0 }]);
	});
});
