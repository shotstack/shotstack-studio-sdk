import { runLogged } from "@core/actions";
import { TIME_EPSILON } from "@core/animations/keyframe-builder";
import { snapKeyframeTime } from "@core/animations/keyframes";
import { followPress } from "@core/clip-drag";
import { SELECTION_CONSTANTS } from "@core/interaction/selection-overlay";
import type { StudioPlugin } from "@core/plugins";
import type { ResolvedClip } from "@schemas";

const PATH = "opacity";
// The timeline's own distance for a mouse press to become a drag
const MOUSE_SLOP = 3;

/** Marks the selected clip's opacity keyframes on its timeline block. A marker seeks to its keyframe, and a drag or Left and Right move the keyframe a frame at a time. */
export function keyframeMarkers(): StudioPlugin {
	return {
		name: "keyframe-markers",
		setup: ({
			edit,
			signal,
			unstable_keyframes: keyframes,
			unstable_actions: actions,
			unstable_state: state,
			unstable_registerClipDecoration: registerClipDecoration
		}) => {
			// The keyframe each marker last drew
			const marked = new WeakMap<HTMLElement, { clip: ResolvedClip; time: number }>();
			const place = (marker: HTMLElement, clip: ResolvedClip, time: number) => marker.style.setProperty("left", `${(time / clip.length) * 100}%`);
			const seek = (marker: HTMLElement) => {
				const { clip, time } = marked.get(marker)!;
				edit.seek(clip.start + time);
			};
			const move = (marker: HTMLElement, to: number) => {
				const { clip, time } = marked.get(marker)!;
				return runLogged(actions, "keyframe.move", { clipId: clip.id, path: PATH, time, to });
			};

			const create = (layer: HTMLElement) => {
				const marker = document.createElement("button");
				marker.type = "button";
				marker.className = "ss-clip-keyframe";
				// A pointer seeks on its lift, so only a key's or a screen reader's click seeks here
				marker.addEventListener("click", event => event.detail === 0 && seek(marker));
				marker.addEventListener("keydown", event => {
					if (!["ArrowLeft", "ArrowRight", "Enter", " "].includes(event.key)) return;
					// The marker's own keys, kept from the editor's shortcuts
					event.stopPropagation();
					if (!event.key.startsWith("Arrow")) return;
					event.preventDefault();
					move(marker, marked.get(marker)!.time + (event.key === "ArrowLeft" ? -1 : 1) / edit.getOutputFps());
				});
				marker.addEventListener("pointerdown", press => {
					if (press.button !== 0) return;
					const { clip, time } = marked.get(marker)!;
					const perSecond = layer.getBoundingClientRect().width / clip.length;
					let to = time;
					followPress(press, signal, press.pointerType === "touch" ? SELECTION_CONSTANTS.TOUCH_SLOP : MOUSE_SLOP, {
						move: (_event, dx) => {
							to = snapKeyframeTime(time + dx / perSecond, clip.length, edit.getOutputFps());
							place(marker, clip, to);
						},
						up: async (_event, moved) => {
							if (!moved) seek(marker);
							else if (to !== time && !(await move(marker, to))) place(marker, clip, time);
						},
						cancel: () => place(marker, clip, time)
					});
				});
				return marker;
			};

			registerClipDecoration({
				render(clip, layer) {
					// Only keyframes in the edit: a first one waits outside it until a second joins
					const kept = state.get().selection.includes(clip.id) && Array.isArray(clip.opacity) ? (keyframes.get(clip.id, PATH) ?? []) : [];
					const shown = kept.filter(({ time }) => time <= clip.length + TIME_EPSILON);
					const drawn = [...layer.children] as HTMLElement[];
					drawn.slice(shown.length).forEach(marker => marker.remove());
					// Each marker stays to draw the next keyframe, so a focused one keeps its focus through a move
					shown.forEach(({ time }, index) => {
						const marker = drawn[index] ?? layer.appendChild(create(layer));
						marked.set(marker, { clip, time });
						marker.setAttribute("aria-label", `Opacity keyframe at ${time.toFixed(2)} s`);
						place(marker, clip, time);
					});
				}
			});
		}
	};
}
