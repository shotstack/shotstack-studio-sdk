import type { Canvas } from "@canvas/shotstack-canvas";

import type { UIRegistration } from "./ui-controller";

const ZOOM_STEP = 1.2;

const icon = (paths: string): string =>
	`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const ICON_OUT = icon('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M8 11h6"/>');
const ICON_FIT = icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>');
const ICON_IN = icon('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M8 11h6M11 8v6"/>');

/** Zoom buttons for the canvas. Pinching is a multipoint gesture, so touch needs a single-tap way to do the same. */
export class CanvasZoomControls implements UIRegistration {
	private element: HTMLDivElement | null = null;

	constructor(private readonly canvas: Canvas) {}

	/** `reversed` puts + first, for a vertical strip, so tab order follows what is drawn */
	mount(container: HTMLElement, reversed = false): void {
		const element = document.createElement("div");
		element.className = "ss-canvas-zoom";
		element.setAttribute("role", "group");
		element.setAttribute("aria-label", "Canvas zoom");
		const buttons = [
			this.button("out", "Zoom out", ICON_OUT, () => this.canvas.zoomBy(1 / ZOOM_STEP)),
			this.button("fit", "Fit to screen", ICON_FIT, () => this.canvas.zoomToFit()),
			this.button("in", "Zoom in", ICON_IN, () => this.canvas.zoomBy(ZOOM_STEP))
		];
		element.append(...(reversed ? buttons.reverse() : buttons));
		container.append(element);
		this.element = element;
	}

	dispose(): void {
		this.element?.remove();
		this.element = null;
	}

	private button(name: string, label: string, svg: string, onClick: () => void): HTMLButtonElement {
		const button = document.createElement("button");
		button.type = "button";
		button.className = `ss-canvas-zoom-btn ss-canvas-zoom-${name}`;
		button.setAttribute("aria-label", label);
		button.innerHTML = svg;
		button.addEventListener("click", onClick);
		return button;
	}
}
