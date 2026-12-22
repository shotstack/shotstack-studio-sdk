/**
 * @jest-environment jsdom
 */

import { Canvas } from "@canvas/shotstack-canvas";
import { EditorStateStore } from "../src/core/editor-state";

// pixi.js ships untransformed ESM that jest can't parse; zooming never touches a renderer.
jest.mock("pixi.js", () => ({
	Application: jest.fn(),
	Container: jest.fn(),
	Graphics: jest.fn(),
	Rectangle: jest.fn()
}));
jest.mock("pixi.js/app", () => ({}));
jest.mock("pixi.js/events", () => ({}));
jest.mock("pixi.js/graphics", () => ({}));
jest.mock("pixi.js/text", () => ({}));
jest.mock("pixi.js/text-html", () => ({}));
jest.mock("pixi.js/sprite-tiling", () => ({}));
jest.mock("pixi.js/filters", () => ({}));
jest.mock("pixi.js/mesh", () => ({}));

const VIEWPORT = { width: 800, height: 600 };
const LIMITS = { min: 0.1, max: 4 };

interface State {
	zoom: number;
	x: number;
	y: number;
}

/** The Ctrl+wheel zoom as it was written before the shared helper, kept here as the oracle. */
function legacyCtrlWheel(start: State, deltaY: number): State {
	const scaleFactor = Math.exp(-deltaY / 100);
	const newZoom = start.zoom * scaleFactor;
	const oldZoom = start.zoom;
	const zoom = Math.min(Math.max(newZoom, LIMITS.min), LIMITS.max);

	const stageCenter = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
	const distanceFromCenter = { x: start.x - stageCenter.x, y: start.y - stageCenter.y };
	const zoomRatio = zoom / oldZoom;

	return { zoom, x: stageCenter.x + distanceFromCenter.x * zoomRatio, y: stageCenter.y + distanceFromCenter.y * zoomRatio };
}

function canvasAt({ zoom, x, y }: State) {
	const point = (px: number, py: number) => ({
		x: px,
		y: py,
		set(nx: number, ny: number = nx) {
			this.x = nx;
			this.y = ny;
		}
	});
	const viewportContainer = { position: point(x, y), scale: point(zoom, zoom) };
	const overlayContainer = { position: point(0, 0), scale: point(1, 1) };
	const canvas = Object.create(Canvas.prototype) as Canvas;
	Object.assign(canvas, {
		edit: { editorState: new EditorStateStore(), getCanvas: () => canvas },
		viewportContainer,
		overlayContainer,
		currentZoom: zoom,
		viewportSize: VIEWPORT,
		minZoom: LIMITS.min,
		maxZoom: LIMITS.max
	});
	return {
		canvas,
		viewportContainer,
		overlayContainer,
		read: (): State => ({ zoom: canvas.getZoom(), x: viewportContainer.position.x, y: viewportContainer.position.y })
	};
}

function wheel(
	canvas: Canvas,
	init: { deltaY: number; deltaX?: number; ctrlKey?: boolean; shiftKey?: boolean; target?: Element }
): { preventDefault: jest.Mock } {
	const event = {
		target: document.createElement("div"),
		deltaX: 0,
		ctrlKey: false,
		shiftKey: false,
		preventDefault: jest.fn(),
		stopPropagation: jest.fn(),
		...init
	};
	(canvas as unknown as { onWheel(e: unknown): void }).onWheel(event);
	return event;
}

describe("Ctrl+wheel zoom", () => {
	const starts: State[] = [
		{ zoom: 1, x: 100, y: 50 },
		{ zoom: 0.5, x: -250, y: 310.5 },
		{ zoom: 2.25, x: 640.25, y: -80.125 },
		{ zoom: 3.9, x: 12, y: 700 },
		{ zoom: 0.11, x: 400, y: 300 }
	];
	// Gentle, strong and extreme ticks in both directions, so some runs hit each limit.
	const deltas = [-400, -120, -17.5, 0, 3, 40, 120, 400];

	it.each(starts.flatMap(start => deltas.map(deltaY => [start, deltaY] as const)))(
		"matches the previous maths from %j with deltaY %d",
		(start, deltaY) => {
			const { canvas, read } = canvasAt(start);

			wheel(canvas, { deltaY, ctrlKey: true });

			expect(read()).toEqual(legacyCtrlWheel(start, deltaY));
		}
	);

	it("keeps the overlay container in step with the viewport container", () => {
		const { canvas, viewportContainer, overlayContainer } = canvasAt({ zoom: 1, x: 100, y: 50 });

		wheel(canvas, { deltaY: -120, ctrlKey: true });

		expect(overlayContainer.scale.x).toBe(viewportContainer.scale.x);
		expect(overlayContainer.position.x).toBe(viewportContainer.position.x);
		expect(overlayContainer.position.y).toBe(viewportContainer.position.y);
	});

	it("still pans, rather than zooms, without Ctrl", () => {
		const { canvas, read } = canvasAt({ zoom: 1.5, x: 100, y: 50 });

		const event = wheel(canvas, { deltaX: 10, deltaY: 30 });

		expect(read()).toEqual({ zoom: 1.5, x: 90, y: 20 });
		expect(event.preventDefault).toHaveBeenCalled();
	});

	it.each([
		["the properties sheet", "ss-properties"],
		["the tool row, which sits outside the sheet on phones", "ss-properties-launcher"],
		["our tool in a kit's card", "ss-tool"]
	])("leaves the wheel to %s, which scrolls", (_name, className) => {
		const { canvas, read } = canvasAt({ zoom: 1.5, x: 100, y: 50 });
		const field = document.createElement("div").appendChild(document.createElement("div"));
		field.parentElement!.className = className;

		const event = wheel(canvas, { deltaY: 30, target: field });

		expect(event.preventDefault).not.toHaveBeenCalled();
		expect(read()).toEqual({ zoom: 1.5, x: 100, y: 50 });
	});
});

describe("Canvas.zoomBy", () => {
	const worldAtCentre = ({ zoom, x, y }: State) => ({ x: (VIEWPORT.width / 2 - x) / zoom, y: (VIEWPORT.height / 2 - y) / zoom });

	it("keeps the centre of the viewport fixed", () => {
		const start = { zoom: 1.5, x: 120, y: -40 };
		const { canvas, read } = canvasAt(start);

		canvas.zoomBy(1.2);

		expect(read().zoom).toBeCloseTo(1.8);
		expect(worldAtCentre(read()).x).toBeCloseTo(worldAtCentre(start).x);
		expect(worldAtCentre(read()).y).toBeCloseTo(worldAtCentre(start).y);
	});

	it("agrees with a Ctrl+wheel tick of the same factor", () => {
		const start = { zoom: 1, x: 100, y: 50 };
		const byWheel = canvasAt(start);
		const byButton = canvasAt(start);

		wheel(byWheel.canvas, { deltaY: -50, ctrlKey: true });
		byButton.canvas.zoomBy(Math.exp(0.5));

		expect(byButton.read()).toEqual(byWheel.read());
	});

	it("stops at the limits", () => {
		const { canvas } = canvasAt({ zoom: 3.8, x: 0, y: 0 });

		canvas.zoomBy(1.2);
		expect(canvas.getZoom()).toBe(4);

		canvas.zoomBy(0.0001);
		expect(canvas.getZoom()).toBe(0.1);
	});
});

describe("Canvas.zoomToFit", () => {
	const fitted = (tier: string | undefined, padding?: number): number => {
		const { canvas } = canvasAt({ zoom: 1, x: 0, y: 0 });
		Object.assign(canvas, {
			edit: { editorState: new EditorStateStore(), getCanvas: () => canvas, size: { width: 1000, height: 500 } },
			layoutTier: tier && { tier }
		});
		canvas.zoomToFit(padding);
		return canvas.getZoom();
	};

	it.each(["compact", "touch-wide"])("leaves 16 px each side in the %s tier", tier => {
		expect(fitted(tier)).toBeCloseTo((VIEWPORT.width - 32) / 1000);
	});

	it.each(["desktop", undefined])("leaves 40 px each side with a %s tier", tier => {
		expect(fitted(tier)).toBeCloseTo((VIEWPORT.width - 80) / 1000);
	});

	it("uses a padding it is given, even 0, in any tier", () => {
		expect(fitted("compact", 0)).toBeCloseTo(VIEWPORT.width / 1000);
		expect(fitted("desktop", 100)).toBeCloseTo((VIEWPORT.width - 200) / 1000);
	});
});
