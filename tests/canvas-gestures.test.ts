/**
 * @jest-environment jsdom
 */

import { zoomAbout, type Point, type View } from "@canvas/canvas-gestures";

const LIMITS = { min: 0.1, max: 4 };

/** The point of the edit that sits under a screen point. */
const worldAt = (view: View, screen: Point): Point => ({ x: (screen.x - view.x) / view.zoom, y: (screen.y - view.y) / view.zoom });

describe("zoomAbout", () => {
	it("keeps the point under the anchor still", () => {
		const view = { x: 40, y: -20, zoom: 1.5 };
		const anchor = { x: 300, y: 200 };

		const zoomed = zoomAbout(view, anchor, 3, LIMITS);

		expect(zoomed.zoom).toBe(3);
		expect(worldAt(zoomed, anchor)).toEqual(worldAt(view, anchor));
	});

	it("clamps to the limits and anchors on the zoom it reached", () => {
		const view = { x: 10, y: 10, zoom: 3 };
		const anchor = { x: 120, y: 80 };

		const zoomed = zoomAbout(view, anchor, 12, LIMITS);

		expect(zoomed.zoom).toBe(4);
		expect(worldAt(zoomed, anchor).x).toBeCloseTo(worldAt(view, anchor).x);
		expect(zoomAbout(view, anchor, 0.001, LIMITS).zoom).toBe(0.1);
	});
});
