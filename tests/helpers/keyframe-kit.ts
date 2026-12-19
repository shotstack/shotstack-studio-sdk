import type { StudioPlugin } from "../../src/index";

/** Lists the selected clip's opacity keyframes on its timeline block in place of our markers, and a pick removes one. Public calls only. */
export default function keyframeKit(): StudioPlugin {
	const list: StudioPlugin = {
		name: "acme-keyframe-list",
		setup({
			unstable_keyframes: keyframes,
			unstable_actions: actions,
			unstable_state: state,
			unstable_registerClipDecoration: registerClipDecoration
		}) {
			registerClipDecoration({
				render(clip, layer) {
					const kept = state.get().selection.includes(clip.id) ? (keyframes.get(clip.id, "opacity") ?? []) : [];
					layer.replaceChildren(
						...kept.map(({ time }) => {
							const item = document.createElement("button");
							item.className = "acme-keyframe";
							item.textContent = `${time.toFixed(2)} s`;
							item.addEventListener("click", () => actions.run("keyframe.remove", { clipId: clip.id, path: "opacity", time }));
							return item;
						})
					);
				}
			});
		}
	};
	return { name: "acme-keyframes", setup: ({ unstable_replace: replace }) => replace("keyframe-markers", list) };
}
