import type { StudioPlugin } from "../../src/index";
import sceneStrip, { button } from "./scene-strip";

/** A design-first editor: photos from a panel become scenes, kept back to back in a strip, with filters for the selected one. Public calls only. */
export default function designKit(): StudioPlugin {
	return {
		name: "acme-design",
		setup({
			edit,
			signal,
			unstable_use: use,
			unstable_actions: actions,
			unstable_areas: areas,
			unstable_state: state,
			unstable_getTracks: getTracks,
			unstable_onTransaction: onTransaction,
			unstable_registerPanel: registerPanel,
			unstable_setLayout: setLayout
		}) {
			use(sceneStrip());
			// Closing the gap a trim or a move leaves joins that change, so one undo takes back both
			onTransaction({
				append: () => {
					let start = 0;
					return [...(getTracks()[0] ?? [])]
						.sort((a, b) => a.start - b.start)
						.flatMap(scene => {
							const at = start;
							start += scene.length;
							return scene.start === at ? [] : [{ id: scene.id, updates: { start: at } }];
						});
				}
			});
			registerPanel({
				id: "photos",
				title: "Photos",
				icon: "<svg></svg>",
				mount(container) {
					const add = (name: string) => () =>
						actions.run("clip.add", {
							clip: { asset: { type: "image", src: `https://example.com/${name}.jpg` }, start: edit.totalDuration, length: 3 },
							trackIndex: 0
						});
					container.append(button("beach", add("beach")), button("forest", add("forest")));
				},
				dispose() {}
			});
			areas.add("properties.tools", {
				id: "filters",
				label: "Filters",
				icon: "<svg></svg>",
				types: ["image"],
				mount(container) {
					container.append(
						button("greyscale", () => {
							const scene = state.get().selection.at(-1);
							if (scene) edit.updateClipById(scene, { filter: "greyscale" });
						})
					);
				},
				dispose() {}
			});
			setLayout({ desktop: { panels: "left" }, "touch-wide": { panels: "left" } });
			const { style } = document.documentElement;
			style.setProperty("--ss-accent", "#7c3aed");
			signal.addEventListener("abort", () => style.removeProperty("--ss-accent"));
		}
	};
}
