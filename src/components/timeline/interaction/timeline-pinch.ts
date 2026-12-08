import type { Seconds } from "@core/timing/types";

import { distance, timeToViewX, viewXToTime } from "./interaction-calculations";

interface TimelinePinchOptions {
	/** The scroller whose scrollLeft keeps the pinched time under the fingers */
	scroller: HTMLElement;
	getPixelsPerSecond: () => number;
	getOrigin: () => number;
	/** A time to hold at x (from the scroller's left edge) in place of the fingers' midpoint */
	getAnchor?: () => { time: Seconds; x: number } | null;
	setZoom: (pixelsPerSecond: number) => void;
	/** The timeline writes the scroll, as it tells its own scrolls from the user's */
	setScrollLeft: (scrollLeft: number) => void;
	/** Ends any lift or drag the first finger started */
	onPinchStart: () => void;
}

type Pair = [Touch, Touch];
const span = ([a, b]: Pair) => distance(b.clientX - a.clientX, b.clientY - a.clientY);
const midX = ([a, b]: Pair) => (a.clientX + b.clientX) / 2;

/** Two fingers on the timeline zoom it around their midpoint; a single finger keeps the browser's own touch handling. */
export class TimelinePinch {
	private pinch: { span: number; pixelsPerSecond: number; time: Seconds } | null = null;
	/**
	 * From a pinch's start until its last finger lifts: touch presses and moves don't reach the timeline, and lifts are
	 * cancelled so they don't count as taps. The second finger's press lands before the pinch is known, so on the ruler it seeks.
	 */
	private gestureActive = false;

	constructor(
		private readonly root: HTMLElement,
		private readonly options: TimelinePinchOptions
	) {}

	public mount(): void {
		this.root.addEventListener("touchstart", this.onTouchStart, { passive: false });
		this.root.addEventListener("touchmove", this.onTouchMove, { passive: false });
		this.root.addEventListener("touchend", this.onTouchEnd);
		this.root.addEventListener("touchcancel", this.onTouchEnd);
		// iOS Safari zooms the page from its own gesture events unless they are cancelled too
		this.root.addEventListener("gesturestart", this.onGesture);
		this.root.addEventListener("gesturechange", this.onGesture);
		["pointerdown", "pointermove"].forEach(type => this.root.addEventListener(type, this.swallowPointer, true));
		// Lifts still reach every handler, as drags such as the playhead's only end on them
		this.root.addEventListener("pointerup", this.markLift, true);
	}

	public dispose(): void {
		this.root.removeEventListener("touchstart", this.onTouchStart);
		this.root.removeEventListener("touchmove", this.onTouchMove);
		this.root.removeEventListener("touchend", this.onTouchEnd);
		this.root.removeEventListener("touchcancel", this.onTouchEnd);
		this.root.removeEventListener("gesturestart", this.onGesture);
		this.root.removeEventListener("gesturechange", this.onGesture);
		["pointerdown", "pointermove"].forEach(type => this.root.removeEventListener(type, this.swallowPointer, true));
		this.root.removeEventListener("pointerup", this.markLift, true);
	}

	private readonly onTouchStart = (e: TouchEvent): void => {
		const pair = this.pairOnTimeline(e);
		if (!pair) return;
		e.preventDefault();
		this.gestureActive = true;
		this.options.onPinchStart();

		const pixelsPerSecond = this.options.getPixelsPerSecond();
		this.pinch = {
			span: Math.max(1, span(pair)),
			pixelsPerSecond,
			time: viewXToTime(this.contentX(midX(pair)), pixelsPerSecond, this.options.getOrigin())
		};
	};

	private readonly onTouchMove = (e: TouchEvent): void => {
		const pair = this.pairOnTimeline(e);
		if (!pair || !this.pinch) return;
		e.preventDefault();

		this.options.setZoom(this.pinch.pixelsPerSecond * (span(pair) / this.pinch.span));
		// Read back after the timeline clamps the zoom
		const pixelsPerSecond = this.options.getPixelsPerSecond();
		const anchor = this.options.getAnchor?.() ?? { time: this.pinch.time, x: midX(pair) - this.options.scroller.getBoundingClientRect().left };
		this.options.setScrollLeft(timeToViewX(anchor.time, pixelsPerSecond, this.options.getOrigin()) - anchor.x);
	};

	private readonly onTouchEnd = (e: TouchEvent): void => {
		const left = this.onTimeline(e).length;
		if (left < 2) this.pinch = null;
		if (left === 0) this.gestureActive = false;
	};

	private readonly onGesture = (e: Event): void => {
		if (this.gestureActive) e.preventDefault();
	};

	private readonly swallowPointer = (e: Event): void => {
		if (this.gestureActive && (e as PointerEvent).pointerType === "touch") e.stopPropagation();
	};

	private readonly markLift = (e: Event): void => {
		if (this.gestureActive && (e as PointerEvent).pointerType === "touch") e.preventDefault();
	};

	/** `touches` spans the whole document, and a finger elsewhere on the page is no part of a timeline pinch */
	private onTimeline(e: TouchEvent): Touch[] {
		return Array.from(e.touches).filter(touch => this.root.contains(touch.target as Node));
	}

	private pairOnTimeline(e: TouchEvent): Pair | null {
		const touches = this.onTimeline(e);
		return touches.length === 2 ? [touches[0], touches[1]] : null;
	}

	private contentX(clientX: number): number {
		const { scroller } = this.options;
		return clientX - scroller.getBoundingClientRect().left + scroller.scrollLeft;
	}
}
