type RangeDragEvent =
	"pointerdown" | "input" | "change" | "pointerup" | "pointercancel" | "lostpointercapture" | "touchstart" | "touchend" | "touchcancel";

/**
 * Calls `start` at the first input of a pointer drag on a range, so a tap or a scroll that starts on it opens nothing,
 * and `end` once, at the first of `change`, `pointerup`, `touchend` or `touchcancel`, which browsers send in either order.
 * `pointercancel` and lost capture end it only outside a touch sequence, which Android Chrome cancels early on a styled range.
 * Register it before the range's own `input` listener, so the drag is open when that listener runs.
 * @internal
 */
export function trackRangeDrag(
	range: HTMLInputElement | null | undefined,
	listen: (type: RangeDragEvent, handler: (e: Event) => void, options?: AddEventListenerOptions) => void,
	start: () => void,
	end: () => void
): void {
	if (!range) return;
	let pointerDown = false;
	let dragging = false;
	let touching = false;
	// No pointer capture: WebKit's thumb stops following a captured pointer, and browsers already route a thumb drag's release here
	listen("pointerdown", () => {
		pointerDown = true;
	});
	listen(
		"touchstart",
		() => {
			touching = true;
		},
		{ passive: true }
	);
	listen("input", () => {
		if (!pointerDown || dragging) return;
		dragging = true;
		start();
	});
	const release = (): void => {
		pointerDown = false;
		if (!dragging) return;
		dragging = false;
		end();
	};
	const endTouch = (): void => {
		touching = false;
		release();
	};
	const cancel = (): void => {
		if (!touching) release();
	};
	for (const type of ["change", "pointerup"] as const) listen(type, release);
	for (const type of ["touchend", "touchcancel"] as const) listen(type, endTouch);
	for (const type of ["pointercancel", "lostpointercapture"] as const) listen(type, cancel);
}
