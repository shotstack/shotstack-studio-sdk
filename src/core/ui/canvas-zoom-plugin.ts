import type { Canvas } from "@canvas/shotstack-canvas";
import type { AreaView } from "@core/areas";
import type { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";

import { iconButton } from "./base-toolbar";

const ZOOM_STEP = 1.2;

const icon = (paths: string): string =>
	`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const ICON_OUT = icon('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M8 11h6"/>');
const ICON_FIT = icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>');
const ICON_IN = icon('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M8 11h6M11 8v6"/>');

/** Zoom buttons, as pinching takes two fingers. A touch screen's sit in the canvas strip; desktop's stay hidden, as the wheel zooms there. */
export function canvasZoom(edit: Edit, canvas: Canvas): StudioPlugin {
	return {
		name: "canvas-zoom",
		setup: ({ unstable_areas: areas }) => {
			// The plugin can outlast the canvas it was installed with, and the edit has the one loaded last
			const shown = (): Canvas => edit.getCanvas() ?? canvas;
			const button = (name: string, label: string, svg: string, onClick: () => void): HTMLButtonElement => {
				const made = iconButton(`ss-canvas-zoom-btn ss-canvas-zoom-${name}`, label, svg);
				made.addEventListener("click", onClick);
				return made;
			};
			const zoom = (reversed: (container: HTMLElement) => boolean): Omit<AreaView, "id"> => {
				let element: HTMLElement | undefined;
				return {
					mount: container => {
						element = document.createElement("div");
						element.className = "ss-canvas-zoom";
						element.setAttribute("role", "group");
						element.setAttribute("aria-label", "Canvas zoom");
						const buttons = [
							button("out", "Zoom out", ICON_OUT, () => shown().zoomBy(1 / ZOOM_STEP)),
							button("fit", "Fit to screen", ICON_FIT, () => shown().zoomToFit()),
							button("in", "Zoom in", ICON_IN, () => shown().zoomBy(ZOOM_STEP))
						];
						element.append(...(reversed(container) ? buttons.reverse() : buttons));
						container.append(element);
					},
					dispose: () => element?.remove()
				};
			};
			areas.add("canvas", { id: "zoom", tiers: ["desktop"], ...zoom(() => false) }, "asset-buttons:assets");
			// + leads a vertical strip, so tab order follows what is drawn
			areas.add("canvas.strip", {
				id: "zoom",
				tiers: ["compact", "touch-wide"],
				...zoom(container => container.closest('[aria-orientation="vertical"]') !== null)
			});
		}
	};
}
