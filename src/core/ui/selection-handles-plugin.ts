import type { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";
import type { Container } from "pixi.js";

import { SelectionHandles } from "./selection-handles";

/** Outlines the selected clip on the canvas, with handles that move, resize and rotate it */
export function selectionHandles(edit: Edit): StudioPlugin {
	return {
		name: "selection-handles",
		setup: context => {
			// One per mount: the canvas disposes only the overlays it has mounted
			let handles: SelectionHandles | null = null;
			context.unstable_registerCanvasOverlay({
				mount: layer => {
					// Above other plugins' overlays, whose layers sit at 0
					layer.zIndex = 17; // eslint-disable-line no-param-reassign -- placing its own layer is this overlay's job
					handles = new SelectionHandles(edit, context);
					let stage: Container = layer;
					while (stage.parent) stage = stage.parent;
					handles.mount(layer, { stage, canvas: context.unstable_getCanvasElement()! });
				},
				draw: () => handles?.draw(),
				dispose: () => {
					handles?.dispose();
					handles = null;
				}
			});
			// From set-up, so install order decides between these handles and another plugin
			context.unstable_onPinch(() => handles?.startPinch());
		}
	};
}
