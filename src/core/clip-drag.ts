import { SELECTION_CONSTANTS } from "@core/interaction/selection-overlay";

import type { Edit } from "./edit-session";
import type { Clip } from "./schemas";

/** @internal Where a dragged clip can land. Points are in client pixels. */
export interface DropTarget {
	readonly element: Element;
	hover?(x: number, y: number): void;
	leave?(): void;
	drop(clip: Clip, x: number, y: number): void;
}

/** @internal Follows `press` until it lifts, cancels or `signal` aborts: `move` hears it past `slop`, then `up` or `cancel`. Returns the signal that ends with it. */
export function followPress(
	press: PointerEvent,
	signal: AbortSignal,
	slop: number,
	follower: { move(event: PointerEvent, dx: number, dy: number): void; up(event: PointerEvent, moved: boolean): void; cancel?(): void }
): AbortSignal {
	const done = new AbortController();
	const listen = { signal: done.signal };
	const ours = (event: PointerEvent) => event.pointerId === press.pointerId;
	const end = (event: PointerEvent, then: () => void) => {
		if (!ours(event)) return;
		done.abort();
		then();
	};
	let moved = false;
	signal.addEventListener("abort", () => done.abort(), listen);
	document.addEventListener(
		"pointermove",
		event => {
			const dx = event.clientX - press.clientX;
			const dy = event.clientY - press.clientY;
			if (!ours(event) || (!moved && Math.hypot(dx, dy) <= slop)) return;
			moved = true;
			follower.move(event, dx, dy);
		},
		listen
	);
	document.addEventListener("pointerup", event => end(event, () => follower.up(event, moved)), listen);
	document.addEventListener("pointercancel", event => end(event, () => follower.cancel?.()), listen);
	return done.signal;
}

/** @internal Drags `clip` from the element whose listener got `press`, and drops it where the press lifts */
export function dragClip(edit: Edit, press: PointerEvent, clip: Clip, signal: AbortSignal): void {
	if (press.button !== 0) return;
	const source = press.currentTarget instanceof HTMLElement ? press.currentTarget : null;
	let ghost: HTMLElement | null = null;
	let over: DropTarget | undefined;

	const targetAt = (x: number, y: number) => {
		const hit = document.elementFromPoint(x, y);
		return hit ? edit.dropTargets.items().find(target => target.element.contains(hit)) : undefined;
	};

	const done = followPress(press, signal, SELECTION_CONSTANTS.TOUCH_SLOP, {
		move: (event, dx, dy) => {
			if (!ghost && source) {
				const { left, top, width, height } = source.getBoundingClientRect();
				ghost = source.cloneNode(true) as HTMLElement;
				ghost.removeAttribute("id");
				ghost.dataset["shotstackDrag"] = "";
				Object.assign(ghost.style, {
					position: "fixed",
					left: `${left}px`,
					top: `${top}px`,
					width: `${width}px`,
					height: `${height}px`,
					margin: "0",
					opacity: "0.8",
					pointerEvents: "none",
					zIndex: "10000"
				});
				document.body.append(ghost);
			}
			if (ghost) ghost.style.translate = `${dx}px ${dy}px`;
			const target = targetAt(event.clientX, event.clientY);
			if (target !== over) over?.leave?.();
			over = target;
			target?.hover?.(event.clientX, event.clientY);
		},
		up: (event, moved) => {
			if (moved) targetAt(event.clientX, event.clientY)?.drop(clip, event.clientX, event.clientY);
		}
	});
	done.addEventListener("abort", () => {
		over?.leave?.();
		ghost?.remove();
	});
	// An image or link's own drag would take the pointer
	document.addEventListener("dragstart", event => event.preventDefault(), { signal: done });
	// The press is a drag, so it selects no text
	press.preventDefault();
}
