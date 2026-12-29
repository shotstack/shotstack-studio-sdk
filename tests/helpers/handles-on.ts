import type { Canvas } from "@canvas/shotstack-canvas";
import { SelectionHandles } from "@canvas/selection-handles";
import type { Edit } from "@core/edit-session";
import * as pixi from "pixi.js";

type Parts = Partial<Pick<Canvas, "clearAlignmentGuides" | "getFrame">> & { layer?: pixi.Container; stage?: pixi.Container; canvas?: EventTarget };

/** Selection handles over a stand-in canvas, mounted in `layer`. `parts` go in place of the canvas's own. */
export default function handlesOn(
	edit: Edit,
	{ layer = new pixi.Container(), stage = new pixi.Container(), canvas = new EventTarget(), ...parts }: Parts = {}
): SelectionHandles {
	const handles = new SelectionHandles(edit, {
		application: { stage, canvas },
		getFrame: () => null,
		showAlignmentGuide: () => {},
		clearAlignmentGuides: () => {},
		...parts
	} as unknown as Canvas);
	handles.mount(layer);
	return handles;
}
