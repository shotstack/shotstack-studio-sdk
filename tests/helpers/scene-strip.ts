import type { LayoutTier, StudioPlugin } from "../../src/index";

export const button = (label: string, onClick: () => void): HTMLButtonElement => {
	const element = document.createElement("button");
	element.textContent = label;
	element.addEventListener("click", onClick);
	return element;
};

/** A timeline of scenes: the top track's clips in a row, with tools for the one selected. Public calls only. */
export default function sceneStrip(tiers?: readonly LayoutTier[]): StudioPlugin {
	return {
		name: "acme-scenes",
		setup({ edit, on, unstable_areas: areas, unstable_actions: actions, unstable_state: state, unstable_getTracks: getTracks }) {
			let strip: HTMLElement | null = null;
			const draw = (): void => {
				if (!strip) return;
				const selected = state.get().selection.at(-1);
				const scenes = (getTracks()[0] ?? []).map(({ id, start, length }) => {
					const scene = button(`${start}s, ${length}s`, () => actions.run("selection.set", { clipIds: [id] }));
					scene.className = "acme-scene";
					scene.setAttribute("aria-pressed", String(id === selected));
					return scene;
				});
				// A tool with a payload acts on the selected scene
				const tool = (name: string, action: string, payload?: (clipId: string) => unknown): HTMLButtonElement => {
					const picked = selected && payload?.(selected);
					const refusal = payload && !selected ? "Pick a scene" : actions.can(action, picked);
					const element = button(name, () => actions.run(action, picked));
					element.dataset["tool"] = name;
					element.disabled = typeof refusal === "string";
					element.title = refusal ?? "";
					return element;
				};
				strip.replaceChildren(
					...scenes,
					tool("split", "clip.split", clipId => ({ clipId })),
					tool("trim", "clip.trim", clipId => ({ clipId, edge: "end" })),
					tool("last", "clip.place", clipId => ({ clipId, start: edit.totalDuration })),
					tool("delete", "clip.delete", clipId => ({ clipId })),
					tool("undo", "edit.undo")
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
