import type { StudioPlugin } from "@core/plugins";

import { ClipContextMenu } from "./clip-context-menu";

/** The menu a right click on a clip opens, or its button, on every timeline of the edit */
export function clipMenu(): StudioPlugin {
	return {
		name: "clip-menu",
		setup: context => {
			const menu = new ClipContextMenu(context);
			context.unstable_actions.add<{ clipId: string; x: number; y: number }>("clip.menu", {
				can: ({ clipId }) => (context.edit.getClipPositionById(clipId) ? undefined : `No clip with id ${clipId}`),
				run: ({ clipId, x, y }) => menu.toggle(clipId, x, y)
			});
			context.signal.addEventListener("abort", () => menu.hide());
		}
	};
}
