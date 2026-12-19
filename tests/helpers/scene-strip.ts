import type { LayoutTier, StudioPlugin } from "../../src/index";

/** A timeline of scenes: the top track's clips in a row, with tools for the one selected. Public calls only. */
export default function sceneStrip(tiers?: readonly LayoutTier[]): StudioPlugin {
	return {
		name: "acme-scenes",
		setup({ on, unstable_areas: areas, unstable_actions: actions, unstable_state: state, unstable_getTracks: getTracks }) {
			let strip: HTMLElement | null = null;
			const draw = (): void => {
				if (!strip) return;
				const selected = state.get().selection.at(-1);
				const scenes = (getTracks()[0] ?? []).map(({ id, start, length }) => {
					const scene = document.createElement("button");
					scene.className = "acme-scene";
					scene.textContent = `${start}s, ${length}s`;
					scene.setAttribute("aria-pressed", String(id === selected));
					scene.addEventListener("click", () => actions.run("selection.set", { clipIds: [id] }));
					return scene;
				});
				const tool = (name: string, action: string, payload: (clipId: string) => unknown): HTMLButtonElement => {
					const button = document.createElement("button");
					button.dataset["tool"] = name;
					button.textContent = name;
					const refusal = selected ? actions.can(action, payload(selected)) : "Pick a scene";
					button.disabled = typeof refusal === "string";
					button.title = refusal ?? "";
					button.addEventListener("click", () => selected && actions.run(action, payload(selected)));
					return button;
				};
				strip.replaceChildren(
					...scenes,
					tool("split", "clip.split", clipId => ({ clipId })),
					tool("trim", "clip.trim", clipId => ({ clipId, edge: "end" })),
					tool("delete", "clip.delete", clipId => ({ clipId }))
				);
			};
			on("edit:changed", draw);
			state.on(draw);
			areas.replace("timeline", "timeline", {
				tiers,
				mount(container) {
					strip = container.appendChild(document.createElement("div"));
					strip.className = "acme-scenes";
					draw();
				},
				dispose() {
					strip?.remove();
					strip = null;
				}
			});
		}
	};
}
