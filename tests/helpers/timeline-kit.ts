import type { StudioPlugin } from "../../src/index";

import { button } from "./scene-strip";

/** A timeline-first editor on our timeline: media from a panel lands at the playhead, W trims to it, and the selected clip can go last. Public calls only. */
export default function timelineKit(): StudioPlugin {
	return {
		name: "acme-timeline",
		setup({
			edit,
			unstable_actions: actions,
			unstable_areas: areas,
			unstable_state: state,
			unstable_registerPanel: registerPanel,
			unstable_setLayout: setLayout
		}) {
			const selected = () => state.get().selection.at(-1);
			registerPanel({
				id: "media",
				title: "Media",
				icon: "<svg></svg>",
				mount(container) {
					container.append(
						button("clip", () =>
							actions.run("clip.add", {
								clip: { asset: { type: "image", src: "https://example.com/clip.jpg" }, start: 0, length: 3 },
								trackIndex: 0,
								start: edit.playbackTime
							})
						)
					);
				},
				dispose() {}
			});
			areas.add("properties.tools", {
				id: "opacity",
				label: "Opacity",
				icon: "<svg></svg>",
				types: ["image"],
				mount(container) {
					container.append(
						button("half", () => {
							const clipId = selected();
							if (clipId) edit.updateClipById(clipId, { opacity: 0.5 });
						})
					);
				},
				dispose() {}
			});
			actions.add("acme-timeline.trimEnd", {
				can: () => {
					const clipId = selected();
					return clipId ? actions.can("clip.trim", { clipId, edge: "end" }) : "Pick a clip";
				},
				run: () => actions.run("clip.trim", { clipId: selected(), edge: "end" })
			});
			actions.bindKey("KeyW", { action: "acme-timeline.trimEnd" });
			const last = {
				id: "last",
				label: "Last",
				icon: "<svg></svg>",
				onClick: () => {
					const clipId = selected();
					if (clipId) actions.run("clip.place", { clipId, start: edit.totalDuration });
				}
			};
			areas.add("timeline.menu", last);
			areas.add("timeline.actions", last, "delete");
			setLayout({ desktop: { toolbars: "bottom" } });
		}
	};
}
