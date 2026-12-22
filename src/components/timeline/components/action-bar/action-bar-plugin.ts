import type { ViewItem } from "@core/areas";
import type { Edit } from "@core/edit-session";
import type { EditorState } from "@core/editor-state";
import type { StudioPlugin } from "@core/plugins";

import { ActionBar, type ActionBarPlacement } from "./action-bar";

export const BAR_ID = "action-bar:bar";
export const BAR_AREAS = { toolbar: "timeline.transport", bottom: "timeline.bottom" } as const;

/** The timeline's touch buttons, wherever the editor state says the timeline has room for them */
export function actionBar(edit: Edit): StudioPlugin {
	return {
		name: "action-bar",
		setup: ({ signal, unstable_state: state }) => {
			let bar: ActionBar | null = null;
			let placed: ActionBarPlacement = "hidden";
			let withdraw: (() => void) | null = null;

			const draw = ({ folded, tracksOpen }: EditorState): void => {
				bar?.setFolded(folded);
				if (folded) bar?.setTracksToggle(tracksOpen ? "hide" : "show");
				else bar?.setTracksToggle("hidden");
			};
			const itemFor = (at: ActionBarPlacement): ViewItem => ({
				id: BAR_ID,
				view: {
					mount: container => {
						bar ??= new ActionBar(edit, () => edit.zoomTargets.items().at(-1)?.masks());
						bar.setPlacement(at);
						draw(state.get());
						container.append(bar.element);
					},
					dispose: () => {
						// Out of a place the state still names, it left with its timeline, and a mask pick ends there. A move keeps the pick.
						bar?.setPlacement(placed === at ? "hidden" : placed);
						bar?.element.remove();
					}
				}
			});
			const follow = (now: EditorState): void => {
				if (now.actionBar !== placed) {
					placed = now.actionBar;
					withdraw?.();
					// With the plugin's rank, so a kit installed earlier still changes it
					withdraw = placed === "hidden" ? null : edit.areas.change("action-bar", BAR_AREAS[placed], { kind: "add", item: itemFor(placed) }, true);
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
