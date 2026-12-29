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

/** @internal Drags `clip` from the element whose listener got `press`, and drops it where the press lifts */
export function dragClip(edit: Edit, press: PointerEvent, clip: Clip, signal: AbortSignal): void {
	if (press.button !== 0) return;
	const source = press.currentTarget instanceof HTMLElement ? press.currentTarget : null;
	const done = new AbortController();
	const listen = { signal: done.signal };
	let ghost: HTMLElement | null = null;
	let over: DropTarget | undefined;
	let moved = false;

	const targetAt = (x: number, y: number) => {
		const hit = document.elementFromPoint(x, y);
		return hit ? edit.dropTargets.items().find(target => target.element.contains(hit)) : undefined;
	};

	signal.addEventListener("abort", () => done.abort(), listen);
	document.addEventListener(
		"pointermove",
		event => {
			const dx = event.clientX - press.clientX;
			const dy = event.clientY - press.clientY;
			if (event.pointerId !== press.pointerId || (!moved && Math.hypot(dx, dy) <= SELECTION_CONSTANTS.TOUCH_SLOP)) return;
			moved = true;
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
		listen
	);
	const end = (event: PointerEvent): void => {
		if (event.pointerId !== press.pointerId) return;
		done.abort();
		if (moved && event.type === "pointerup") targetAt(event.clientX, event.clientY)?.drop(clip, event.clientX, event.clientY);
	};
	document.addEventListener("pointerup", end, listen);
	document.addEventListener("pointercancel", end, listen);
	done.signal.addEventListener("abort", () => {
		over?.leave?.();
		ghost?.remove();
	});
	// An image or link's own drag would take the pointer
	document.addEventListener("dragstart", event => event.preventDefault(), listen);
	// The press is a drag, so it selects no text
	press.preventDefault();
}
