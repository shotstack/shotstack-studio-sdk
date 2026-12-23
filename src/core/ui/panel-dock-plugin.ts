import type { PanelItem } from "@core/areas";
import type { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";

import { followLayout } from "./canvas-chrome";
import { isEditable } from "./layout-tier";
import { PanelDock } from "./panel-dock";
import { dockRoom, placed } from "./properties-panel";

/** Plugins' panels, one at a time, where the layout puts them */
export function panelDock(edit: Edit): StudioPlugin {
	return {
		name: "panel-dock",
		setup: context => {
			const { unstable_areas: areas, unstable_actions: actions } = context;
			let root: HTMLElement | null = null;
			let room: ReturnType<typeof dockRoom> | null = null;
			let stops: (() => void)[] | null = null;
			const dock = new PanelDock(
				side => room?.dock(side),
				() => actions.run("panel.close", undefined)
			);

			const panels = () => edit.areas.items<PanelItem>("panels", []);
			const open = (): void => {
				if (!stops) return;
				const { panel } = edit.editorState.get();
				const item = panels().find(({ id }) => id === panel);
				if (item) dock.open(item);
				else dock.close();
			};
			const place = (): void => {
				const { tier, orientation } = edit.editorState.get();
				dock.setPosition(placed(context.unstable_getLayout().panels, tier ?? "desktop", orientation).position);
			};

			let shown = edit.editorState.get().panel;
			context.unstable_state.on(({ panel }) => {
				if (panel === shown) return;
				shown = panel;
				open();
			});
			// The panels area is ours alone, which a plugin's listener never hears
			const stopKeeping = edit.areas.on(area => {
				if (area === "panels") dock.keep(panels().map(({ view }) => view));
			});
			context.signal.addEventListener("abort", stopKeeping);

			const start = (): void => {
				const stage = root;
				if (!stage || stops) return;
				room = dockRoom(context, stage, "panel");
				stops = [followLayout(edit, place), areas.on(area => area === "layout" && !isEditable(document.activeElement) && place()), room.stop];
				open();
			};
			const stop = (): void => {
				stops?.forEach(off => off());
				stops = null;
				dock.close();
			};

			areas.add("canvas", {
				id: "dock",
				mount: container => {
					root = container;
					dock.mount(container);
					start();
				},
				show: start,
				hide: stop,
				dispose: () => {
					stop();
					dock.dispose();
					root = null;
				}
			});
		}
	};
}
