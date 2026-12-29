import { SelectionHandles } from "@canvas/selection-handles";
import type { Edit } from "@core/edit-session";
import * as pixi from "pixi.js";

type Parts = { layer?: pixi.Container; stage?: pixi.Container; canvas?: EventTarget };

/** Selection handles over a stand-in canvas, mounted in `layer`. `parts` go in place of the canvas's own. */
export default function handlesOn(
	edit: Edit,
	{ layer = new pixi.Container(), stage = new pixi.Container(), canvas = new EventTarget() }: Parts = {}
): SelectionHandles {
	const handles = new SelectionHandles(edit);
	handles.mount(layer, { stage, canvas } as unknown as pixi.Application);
	return handles;
}
