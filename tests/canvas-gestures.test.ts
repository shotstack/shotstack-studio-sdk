/**
 * @jest-environment jsdom
 */

import { CanvasGestures, pinch, zoomAbout, type Point, type View } from "@canvas/canvas-gestures";

import dispatchPointer from "./helpers/pointer-event";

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

const pair = (ax: number, ay: number, bx: number, by: number): [Point, Point] => [
	{ x: ax, y: ay },
	{ x: bx, y: by }
];

describe("pinch", () => {
	const view = { x: 20, y: 30, zoom: 1 };
	const midpoint = { x: 150, y: 100 };

	it("doubles the zoom when the pointers spread from 100px to 200px, and the midpoint stays put", () => {
		const next = pinch(view, pair(100, 100, 200, 100), pair(50, 100, 250, 100), LIMITS);

		expect(next.zoom).toBe(2);
		expect(worldAt(next, midpoint)).toEqual(worldAt(view, midpoint));
	});

	it("clamps the zoom at the limit and still holds the midpoint", () => {
		const start = { x: 20, y: 30, zoom: 3 };

		const next = pinch(start, pair(100, 100, 200, 100), pair(50, 100, 250, 100), LIMITS);

		expect(next.zoom).toBe(4);
		expect(worldAt(next, midpoint).x).toBeCloseTo(worldAt(start, midpoint).x);
	});

	it("pans by how far the midpoint moved when the spread is unchanged", () => {
		expect(pinch(view, pair(100, 100, 200, 100), pair(130, 90, 230, 90), LIMITS)).toEqual({ x: 50, y: 20, zoom: 1 });
	});

	it("carries the point under the midpoint along with it as it moves", () => {
		const before = worldAt(view, { x: 150, y: 120 });

		const after = worldAt(pinch(view, pair(100, 100, 200, 140), pair(120, 80, 300, 170), LIMITS), { x: 210, y: 125 });

		expect(after.x).toBeCloseTo(before.x);
		expect(after.y).toBeCloseTo(before.y);
	});

	it("leaves the zoom alone when the pointers start on the same spot", () => {
		expect(pinch(view, pair(100, 100, 100, 100), pair(100, 100, 160, 100), LIMITS).zoom).toBe(1);
	});
});

function pointerEvent(type: string, target: EventTarget, init: { id: number; x: number; y: number; pointerType?: string; primary?: boolean }): Event {
	// jsdom has no PointerEvent, so an Event carries the fields the handlers read.
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		pointerId: { value: init.id },
		pointerType: { value: init.pointerType ?? "touch" },
		isPrimary: { value: init.primary ?? init.id === 1 },
		clientX: { value: init.x },
		clientY: { value: init.y }
	});
	dispatchPointer(target, event);
	return event;
}

describe("CanvasGestures", () => {
	let root: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let button: HTMLButtonElement;
	let view: View;
	let onStart: jest.Mock;
	let gestures: CanvasGestures;

	beforeEach(() => {
		document.body.innerHTML = "";
		root = document.createElement("div");
		canvas = document.createElement("canvas");
		button = document.createElement("button");
		root.append(canvas, button);
		document.body.append(root);
		jest.spyOn(canvas, "getBoundingClientRect").mockReturnValue({ left: 10, top: 20, width: 800, height: 600 } as DOMRect);

		view = { x: 0, y: 0, zoom: 1 };
		onStart = jest.fn();
		gestures = new CanvasGestures(root, canvas, {
			getView: () => view,
			setView: next => {
				view = next;
			},
			limits: LIMITS,
			onStart
		});
	});

	afterEach(() => gestures.dispose());

	const twoFingers = (): void => {
		pointerEvent("pointerdown", canvas, { id: 1, x: 110, y: 120 });
		pointerEvent("pointerdown", canvas, { id: 2, x: 210, y: 120 });
	};

	it("zooms around the midpoint in canvas coordinates when two pointers spread", () => {
		twoFingers();

		pointerEvent("pointermove", canvas, { id: 1, x: 60, y: 120 });
		pointerEvent("pointermove", canvas, { id: 2, x: 260, y: 120 });

		expect(view.zoom).toBeCloseTo(2);
		// The midpoint is (150, 100) on the canvas: client (160, 120) less the canvas offset (10, 20).
		expect(worldAt(view, { x: 150, y: 100 }).x).toBeCloseTo(150);
		expect(worldAt(view, { x: 150, y: 100 }).y).toBeCloseTo(100);
	});

	it("pans when both pointers move together", () => {
		twoFingers();

		pointerEvent("pointermove", canvas, { id: 1, x: 140, y: 100 });
		pointerEvent("pointermove", canvas, { id: 2, x: 240, y: 100 });

		expect(view.zoom).toBeCloseTo(1);
		expect(view.x).toBeCloseTo(30);
		expect(view.y).toBeCloseTo(-20);
	});

	it("starts the gesture once, when the second pointer lands, and keeps that pointer from the canvas", () => {
		const reachedCanvas = jest.fn();
		canvas.addEventListener("pointerdown", reachedCanvas);

		pointerEvent("pointerdown", canvas, { id: 1, x: 110, y: 120 });
		expect(onStart).not.toHaveBeenCalled();

		pointerEvent("pointerdown", canvas, { id: 2, x: 210, y: 120 });
		pointerEvent("pointerdown", canvas, { id: 3, x: 310, y: 120 });

		expect(onStart).toHaveBeenCalledTimes(1);
		expect(reachedCanvas).toHaveBeenCalledTimes(1);
	});

	it("leaves a single pointer to the canvas", () => {
		const reachedCanvas = jest.fn();
		canvas.addEventListener("pointerdown", reachedCanvas);

		pointerEvent("pointerdown", canvas, { id: 1, x: 110, y: 120 });
		pointerEvent("pointermove", canvas, { id: 1, x: 300, y: 300 });

		expect(reachedCanvas).toHaveBeenCalledTimes(1);
		expect(view).toEqual({ x: 0, y: 0, zoom: 1 });
	});

	it("stops transforming once a pointer lifts, and again if it lands later", () => {
		twoFingers();
		pointerEvent("pointerup", canvas, { id: 2, x: 210, y: 120 });

		pointerEvent("pointermove", canvas, { id: 1, x: 400, y: 400 });

		expect(view).toEqual({ x: 0, y: 0, zoom: 1 });
		pointerEvent("pointerdown", canvas, { id: 4, x: 210, y: 120 });
		expect(onStart).toHaveBeenCalledTimes(2);
	});

	it("forgets a pointer the browser cancelled", () => {
		twoFingers();
		pointerEvent("pointercancel", canvas, { id: 2, x: 210, y: 120 });

		pointerEvent("pointermove", canvas, { id: 1, x: 400, y: 400 });

		expect(view).toEqual({ x: 0, y: 0, zoom: 1 });
	});

	it("ignores a mouse, which keeps its own wheel and middle-button handling", () => {
		const reachedCanvas = jest.fn();
		canvas.addEventListener("pointerdown", reachedCanvas);

		pointerEvent("pointerdown", canvas, { id: 1, x: 110, y: 120, pointerType: "mouse" });
		pointerEvent("pointerdown", canvas, { id: 2, x: 210, y: 120, pointerType: "mouse" });

		expect(onStart).not.toHaveBeenCalled();
		expect(reachedCanvas).toHaveBeenCalledTimes(2);
	});

	it("ignores pointers that start on something other than the canvas", () => {
		pointerEvent("pointerdown", canvas, { id: 1, x: 110, y: 120 });
		pointerEvent("pointerdown", button, { id: 2, x: 210, y: 120 });

		expect(onStart).not.toHaveBeenCalled();
	});

	it("stops Safari zooming the page while a touch pinch is on the canvas, and only then", () => {
		const idle = new Event("gesturestart", { bubbles: true, cancelable: true });
		canvas.dispatchEvent(idle);
		expect(idle.defaultPrevented).toBe(false);

		twoFingers();
		const overCanvas = new Event("gesturestart", { bubbles: true, cancelable: true });
		const overButton = new Event("gesturechange", { bubbles: true, cancelable: true });
		canvas.dispatchEvent(overCanvas);
		button.dispatchEvent(overButton);

		expect(overCanvas.defaultPrevented).toBe(true);
		expect(overButton.defaultPrevented).toBe(false);
	});

	describe("when the start hands the gesture to a target", () => {
		const target = { move: jest.fn(), end: jest.fn(), cancel: jest.fn() };

		beforeEach(() => {
			Object.values(target).forEach(fn => fn.mockClear());
			onStart.mockReturnValue(target);
		});

		it("gives it where the fingers landed and where they are, and leaves the view alone", () => {
			twoFingers();

			pointerEvent("pointermove", canvas, { id: 1, x: 60, y: 120 });
			pointerEvent("pointermove", canvas, { id: 2, x: 260, y: 150 });

			expect(target.move).toHaveBeenLastCalledWith(pair(110, 120, 210, 120), pair(60, 120, 260, 150));
			expect(view).toEqual({ x: 0, y: 0, zoom: 1 });
			const zoom = new Event("gesturechange", { bubbles: true, cancelable: true });
			canvas.dispatchEvent(zoom);
			expect(zoom.defaultPrevented).toBe(true);
		});

		it("ends it once, when one of its fingers lifts", () => {
			twoFingers();

			pointerEvent("pointerup", canvas, { id: 2, x: 210, y: 120 });
			pointerEvent("pointermove", canvas, { id: 1, x: 400, y: 400 });
			pointerEvent("pointerup", canvas, { id: 1, x: 400, y: 400 });

			expect(target.end).toHaveBeenCalledTimes(1);
			expect(target.move).not.toHaveBeenCalled();
			expect(view).toEqual({ x: 0, y: 0, zoom: 1 });
		});

		it.each([
			["the platform cancels one of its fingers", (): unknown => pointerEvent("pointercancel", canvas, { id: 2, x: 210, y: 120 })],
			[
				"a new touch sequence starts before its fingers lifted",
				(): unknown => pointerEvent("pointerdown", canvas, { id: 7, x: 110, y: 120, primary: true })
			],
			["the canvas goes", (): unknown => gestures.dispose()]
		])("cancels it, rather than ending it, when %s", (_when, interrupt) => {
			twoFingers();

			interrupt();

			expect(target.cancel).toHaveBeenCalledTimes(1);
			expect(target.end).not.toHaveBeenCalled();
		});
	});

	it("ends what the first finger was doing with a pointercancel on the canvas, before the start and once", () => {
		const heard: unknown[] = [];
		canvas.addEventListener("pointercancel", ({ pointerId }) => heard.push(pointerId));
		onStart.mockImplementation(() => {
			heard.push("start");
		});
		pointerEvent("pointerdown", canvas, { id: 1, x: 110, y: 120 });
		const alone = [...heard];

		pointerEvent("pointerdown", canvas, { id: 2, x: 210, y: 120 });
		pointerEvent("pointerdown", canvas, { id: 3, x: 310, y: 120 });

		expect([alone, heard]).toEqual([[], [1, "start"]]);
	});

	it("forgets pointers whose end never arrived when a new touch sequence begins", () => {
		twoFingers();
		expect(onStart).toHaveBeenCalledTimes(1);

		// Neither pointerup reached the root, so a fresh primary touch is a one-finger tap and not a second finger.
		const reachedCanvas = jest.fn();
		canvas.addEventListener("pointerdown", reachedCanvas);
		pointerEvent("pointerdown", canvas, { id: 7, x: 110, y: 120, primary: true });

		expect(onStart).toHaveBeenCalledTimes(1);
		expect(reachedCanvas).toHaveBeenCalledTimes(1);
	});

	it("removes every listener it added when disposed", () => {
		const added = jest.spyOn(root, "addEventListener");
		const removed = jest.spyOn(root, "removeEventListener");
		const other = new CanvasGestures(root, canvas, { getView: () => view, setView: jest.fn(), limits: LIMITS, onStart });

		other.dispose();

		expect(added.mock.calls.length).toBeGreaterThan(0);
		expect(removed.mock.calls).toHaveLength(added.mock.calls.length);
		expect(removed.mock.calls).toEqual(expect.arrayContaining(added.mock.calls));
	});

	it("stops listening when disposed", () => {
		gestures.dispose();

		twoFingers();

		expect(onStart).not.toHaveBeenCalled();
	});
});
