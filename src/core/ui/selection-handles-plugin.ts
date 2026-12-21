import type { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";

import { SelectionHandles } from "./selection-handles";

/** Outlines the selected clip on the canvas, with handles that move, resize and rotate it */
export function selectionHandles(edit: Edit): StudioPlugin {
	return {
		name: "selection-handles",
		setup: ({ unstable_registerCanvasOverlay }) => {
			// One per mount: the canvas disposes only the overlays it has mounted
			let handles: SelectionHandles | null = null;
			unstable_registerCanvasOverlay({
				mount: layer => {
					// Above other plugins' overlays, whose layers sit at 0
					layer.zIndex = 17; // eslint-disable-line no-param-reassign -- placing its own layer is this overlay's job
					handles = new SelectionHandles(edit);
					handles.mount(layer, edit.getCanvas()!.application);
				},
				draw: () => {
					handles?.update(0, 0);
					handles?.draw();
				},
				dispose: () => {
					handles?.dispose();
					handles = null;
				}
			});
		}
	};
}
