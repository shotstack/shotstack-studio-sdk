/**
 * @jest-environment jsdom
 */

import type { Canvas } from "@canvas/shotstack-canvas";
import { CanvasZoomControls } from "@core/ui/canvas-zoom-controls";

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";

describe("CanvasZoomControls", () => {
	let host: HTMLElement;
	let canvas: { zoomBy: jest.Mock; zoomToFit: jest.Mock };
	let controls: CanvasZoomControls;

	beforeEach(() => {
		document.body.innerHTML = "";
		host = document.createElement("div");
		document.body.append(host);
		canvas = { zoomBy: jest.fn(), zoomToFit: jest.fn() };
		controls = new CanvasZoomControls(canvas as unknown as Canvas);
		controls.mount(host);
	});

	afterEach(() => controls.dispose());

	const button = (name: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`.ss-canvas-zoom-${name}`) as HTMLButtonElement;

	it("mounts three real buttons with labels and stable class names", () => {
		const labelled = ["out", "fit", "in"].map(name => [button(name).tagName, button(name).type, button(name).getAttribute("aria-label")]);

		expect(labelled).toEqual([
			["BUTTON", "button", "Zoom out"],
			["BUTTON", "button", "Fit to screen"],
			["BUTTON", "button", "Zoom in"]
		]);
	});

	it("lists + first when it sits in a vertical strip, so tab order follows what is drawn", () => {
		controls.dispose();
		controls.mount(host, true);

		expect([...host.querySelectorAll("button")].map(item => item.getAttribute("aria-label"))).toEqual(["Zoom in", "Fit to screen", "Zoom out"]);
	});

	it("zooms out by a fifth", () => {
		button("out").click();

		expect(canvas.zoomBy).toHaveBeenCalledWith(1 / 1.2);
		expect(canvas.zoomToFit).not.toHaveBeenCalled();
	});

	it("zooms in by a fifth", () => {
		button("in").click();

		expect(canvas.zoomBy).toHaveBeenCalledWith(1.2);
		expect(canvas.zoomToFit).not.toHaveBeenCalled();
	});

	it("fits the edit to the canvas", () => {
		button("fit").click();

		expect(canvas.zoomToFit).toHaveBeenCalledTimes(1);
		expect(canvas.zoomBy).not.toHaveBeenCalled();
	});

	it("removes itself when disposed", () => {
		controls.dispose();

		expect(host.querySelector(".ss-canvas-zoom")).toBeNull();
	});
});

describe("canvas zoom buttons CSS", () => {
	const coarse: string[] = styles.match(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/g) ?? [];
	const outside = coarse.reduce((css, block) => css.replace(block, ""), styles as string);

	it("hides the buttons everywhere but under a coarse primary pointer", () => {
		const bodies = [...outside.matchAll(/[^{}]*ss-canvas-zoom[^{}]*\{([^}]*)\}/g)].map(([, body]) => body.trim());

		expect(bodies).toEqual(["display: none;"]);
		expect(coarse.join("\n")).toMatch(/\.ss-canvas-zoom \{[^}]*display: flex;/);
	});

	it("gives each button a target of at least 44px", () => {
		const [, width, height] = coarse.join("\n").match(/\.ss-canvas-zoom-btn \{[^}]*width: (\d+)px;[^}]*height: (\d+)px;/) ?? [];

		expect(Number(width)).toBeGreaterThanOrEqual(44);
		expect(Number(height)).toBeGreaterThanOrEqual(44);
	});
});
