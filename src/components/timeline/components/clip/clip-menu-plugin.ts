import type { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";

import { ClipContextMenu } from "./clip-context-menu";

/** The menu a right click on a clip opens, or its button, on every timeline of the edit */
export function clipMenu(edit: Edit): StudioPlugin {
	return {
		name: "clip-menu",
		setup: ({ signal }) => {
			const remove = edit.clipMenus.add(tracks => {
				const menu = new ClipContextMenu(edit, tracks);
				menu.mount();
				return menu;
			});
			signal.addEventListener("abort", remove);
		}
	};
}
