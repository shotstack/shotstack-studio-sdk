export interface Point {
	x: number;
	y: number;
}

/** Where the edit sits in the canvas and how large it is drawn. */
export interface View {
	x: number;
	y: number;
	zoom: number;
}

export interface ZoomLimits {
	min: number;
	max: number;
}

export type Pair = [Point, Point];

const clamp = (value: number, { min, max }: ZoomLimits): number => Math.min(Math.max(value, min), max);

/** Zooms to `zoom`, within the limits, so the point under `anchor` stays under it. */
export function zoomAbout(view: View, anchor: Point, zoom: number, limits: ZoomLimits): View {
	const next = clamp(zoom, limits);
	const ratio = next / view.zoom;
	return { zoom: next, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}

const midpoint = ([a, b]: Pair): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = ([a, b]: Pair): number => Math.hypot(b.x - a.x, b.y - a.y);

/** The view after two pointers move from `from` to `to`: zoomed by their spread, then carried by their midpoint. */
export function pinch(view: View, from: Pair, to: Pair, limits: ZoomLimits): View {
	const start = distance(from);
	const before = midpoint(from);
	const after = midpoint(to);
	const zoomed = zoomAbout(view, before, start > 0 ? view.zoom * (distance(to) / start) : view.zoom, limits);
	return { ...zoomed, x: zoomed.x + after.x - before.x, y: zoomed.y + after.y - before.y };
}

/** Takes a two-finger gesture over from the canvas: `move` gets where the fingers landed and where they are now, in client pixels. */
export interface PinchTarget {
	move: (landed: Pair, now: Pair) => void;
	end: () => void;
	/** The browser took a finger, the canvas or the target's plugin went, or the sequence lost its end: whatever the gesture changed goes back. */
	cancel: () => void;
}

/** A two-finger gesture starting on the canvas. Of the listeners that claim it, the last is asked for a target first, and the asking stops at one. */
export interface CanvasGesture {
	claim: (ask: () => PinchTarget | undefined) => void;
}

export interface CanvasGesturesOptions {
	getView: () => View;
	setView: (view: View) => void;
	limits: ZoomLimits;
	/** The second pointer has landed: whatever one pointer was doing has to stop. A target returned takes the gesture over. */
	onStart: () => PinchTarget | undefined;
}

/** Two touches on the canvas pinch and pan it, unless the start hands them to a target. One touch, a mouse, or anything that starts off the canvas is left alone. */
export class CanvasGestures {
	private readonly pointers = new Map<number, Point>();
	private target: PinchTarget | undefined;
	private landed = new Map<number, Point>();

	constructor(
		private readonly root: HTMLElement,
		private readonly canvas: HTMLElement,
		private readonly options: CanvasGesturesOptions
	) {
		// Capture, so a second finger is claimed before the canvas can start a drag with it.
		root.addEventListener("pointerdown", this.onDown, true);
		root.addEventListener("pointermove", this.onMove);
		root.addEventListener("pointerup", this.onEnd);
		root.addEventListener("pointercancel", this.onEnd);
		// Safari's own page pinch, which touch-action does not always stop.
		root.addEventListener("gesturestart", this.blockPageZoom);
		root.addEventListener("gesturechange", this.blockPageZoom);
	}

	dispose(): void {
		this.root.removeEventListener("pointerdown", this.onDown, true);
		this.root.removeEventListener("pointermove", this.onMove);
		this.root.removeEventListener("pointerup", this.onEnd);
		this.root.removeEventListener("pointercancel", this.onEnd);
		this.root.removeEventListener("gesturestart", this.blockPageZoom);
		this.root.removeEventListener("gesturechange", this.blockPageZoom);
		this.pointers.clear();
		this.target?.cancel();
	}

	private onDown = (e: PointerEvent): void => {
		// A new touch sequence has begun, so whatever is still tracked lost its pointerup somewhere.
		if (e.pointerType === "touch" && e.isPrimary) {
			this.pointers.clear();
			this.target?.cancel();
			this.release();
		}
		if (e.pointerType !== "touch" || e.target !== this.canvas) return;

		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (this.pointers.size < 2) return;

		e.stopPropagation();
		if (this.pointers.size !== 2) return;
		// As a browser does on taking a touch for itself, so whoever follows the first finger puts back what it did before a target writes
		const [pointerId] = this.pointers.keys();
		this.canvas.dispatchEvent(new PointerEvent("pointercancel", { pointerId, pointerType: "touch", isPrimary: true }));
		this.target = this.options.onStart();
		if (this.target) this.landed = new Map(this.pointers);
	};

	private onMove = (e: PointerEvent): void => {
		const before = this.pointers.get(e.pointerId);
		if (!before) return;

		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (this.pointers.size !== 2) return;
		// A third finger lifting leaves the target's own two, in the order they landed.
		if (this.target) {
			this.target.move([...this.landed.values()] as Pair, [...this.pointers.values()] as Pair);
			return;
		}

		const { left, top } = this.canvas.getBoundingClientRect();
		const local = (point: Point): Point => ({ x: point.x - left, y: point.y - top });
		const entries = [...this.pointers.entries()];
		const from = entries.map(([id, point]) => local(id === e.pointerId ? before : point)) as Pair;
		const to = entries.map(([, point]) => local(point)) as Pair;
		this.options.setView(pinch(this.options.getView(), from, to, this.options.limits));
	};

	private onEnd = (e: PointerEvent): void => {
		this.pointers.delete(e.pointerId);
		if (!this.landed.has(e.pointerId)) return;

		if (e.type === "pointercancel") this.target?.cancel();
		else this.target?.end();
		this.release();
	};

	private release(): void {
		this.target = undefined;
		this.landed.clear();
	}

	// Only a pinch of ours: a trackpad pinch on desktop Safari is the user's page zoom.
	private blockPageZoom = (e: Event): void => {
		if (e.target === this.canvas && this.pointers.size > 0) e.preventDefault();
	};
}
