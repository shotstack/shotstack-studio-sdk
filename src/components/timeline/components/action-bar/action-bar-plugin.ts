import type { AreaView } from "@core/areas";
import type { EditorState } from "@core/editor-state";
import type { StudioPlugin } from "@core/plugins";

import { ActionBar, type ActionBarPlacement } from "./action-bar";

export const BAR_ID = "action-bar:bar";
export const BAR_AREAS = { toolbar: "timeline.transport", bottom: "timeline.bottom" } as const;

/** The timeline's touch buttons, wherever the editor state says the timeline has room for them */
export function actionBar(): StudioPlugin {
	return {
		name: "action-bar",
		setup: context => {
			const { signal, unstable_areas: areas, unstable_state: state } = context;
			let bar: ActionBar | null = null;
			let placed: ActionBarPlacement = "hidden";
			let withdraw: (() => void) | null = null;

			const draw = ({ folded, tracksOpen }: EditorState): void => {
				bar?.setFolded(folded);
				if (folded) bar?.setTracksToggle(tracksOpen ? "hide" : "show");
				else bar?.setTracksToggle("hidden");
			};
			const itemFor = (at: ActionBarPlacement): AreaView => ({
				id: "bar",
				mount: container => {
					bar ??= new ActionBar(context);
					bar.setPlacement(at);
					draw(state.get());
					container.append(bar.element);
				},
				dispose: () => {
					// Out of a place the state still names, it left with its timeline, and a mask pick ends there. A move keeps the pick.
					bar?.setPlacement(placed === at ? "hidden" : placed);
					bar?.element.remove();
				}
			});
			const follow = (now: EditorState): void => {
				if (now.actionBar !== placed) {
					placed = now.actionBar;
					withdraw?.();
					withdraw = placed === "hidden" ? null : areas.add(BAR_AREAS[placed], itemFor(placed));
				}
				draw(now);
			};
			state.on(follow);
			follow(state.get());
			signal.addEventListener("abort", () => {
				withdraw?.();
				bar?.dispose();
			});
		}
	};
}
