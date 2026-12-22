import type { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";

import { AssetToolbar } from "./asset-toolbar";
import { canvasButtons, placeBeside } from "./canvas-chrome";

/** The host's and plugins' buttons, in a bar left of the frame. A touch screen lists them in the canvas strip's More instead. */
export function assetButtons(edit: Edit): StudioPlugin {
	return {
		name: "asset-buttons",
		setup: context => {
			const bar = new AssetToolbar(canvasButtons(edit, context));
			let root: HTMLElement | null = null;
			let placed: ReturnType<typeof placeBeside> | null = null;
			const start = (): void => {
				if (root && !placed) placed = placeBeside(edit, context, root, bar, "left");
			};
			const stop = (): void => {
				placed?.stop();
				placed = null;
			};
			context.unstable_areas.add("canvas", {
				id: "assets",
				mount: container => {
					root = container;
					bar.mount(container, { onDragReset: () => placed?.place() });
					start();
				},
				show: start,
				hide: stop,
				dispose: () => {
					stop();
					bar.dispose();
				}
			});
		}
	};
}
