import { type AreaButton, clickPayload } from "@core/areas";
import type { Edit } from "@core/edit-session";
import type { PluginContext, RoomClaim } from "@core/plugins";
import { same } from "@core/transactions";

import type { ButtonSource } from "./asset-toolbar";
import type { CanvasToolbarLayout } from "./canvas-toolbar";
import { isEditable, MAX_PASSES } from "./layout-tier";
import type { ToolbarDragState } from "./toolbar-drag";
import type { ToolbarButtonConfig } from "./ui-controller";

const SIDEBAR_WIDTH = 48;
const SIDEBAR_GAP = 12;
// Keeps a sidebar clear of a host's navigation along the root's top and bottom
const SIDEBAR_MIN_Y = 80;

type Button = AreaButton & Pick<ToolbarButtonConfig, "dividerBefore">;
type Bar = { getDragState(): ToolbarDragState | null; setPosition(x: number, y: number): void };

// Where each bar was last placed, which a drag is measured from, kept while the bar is hidden
const lastPlaced = new WeakMap<Bar, { x: number; y: number }>();

/** A host without matchMedia, such as jsdom, has no touch layout, so it keeps the sidebars */
function layoutOf(edit: Edit): CanvasToolbarLayout {
	const { tier, orientation } = edit.editorState.get();
	if (!window.matchMedia || !tier || tier === "desktop") return "sidebar";
	return tier === "compact" && orientation === "landscape" ? "strip-vertical" : "strip";
}

/** Calls back with the canvas toolbar's layout now, as the tier or the orientation changes, and as focus leaves a field. A field in focus holds the layout, so nothing comes or goes from under it: `onHeld` hears the change instead. */
export function followLayout(edit: Edit, onLayout: (layout: CanvasToolbarLayout) => void, onHeld?: () => void): () => void {
	let { tier, orientation } = edit.editorState.get();
	const sync = (focused: EventTarget | null): void => {
		if (!isEditable(focused)) onLayout(layoutOf(edit));
		else onHeld?.();
	};
	const onFocusOut = (e: FocusEvent): void => sync(e.relatedTarget ?? document.activeElement);
	document.addEventListener("focusout", onFocusOut);
	// The canvas publishes both in one write, so a turn that changes the tier lays out once, with both
	const stop = edit.editorState.on(state => {
		if (state.tier === tier && state.orientation === orientation) return;
		({ tier, orientation } = state);
		sync(document.activeElement);
	});
	onLayout(layoutOf(edit));
	return () => {
		stop();
		document.removeEventListener("focusout", onFocusOut);
	};
}

/** Keeps one claim on the stage's room, or none. A claim restages the canvas before it returns, and what hears that can ask for other room meanwhile: the last asked for is what stays. */
export function holdRoom(context: PluginContext): (room: RoomClaim | null) => void {
	let wanted: RoomClaim | null = null;
	let claimed: RoomClaim | null = null;
	let giveBack = (): void => {};
	let claiming = false;
	return room => {
		wanted = room;
		if (claiming) return;
		claiming = true;
		try {
			for (let passes = 0; !same(claimed, wanted) && passes < MAX_PASSES; passes += 1) {
				claimed = null;
				giveBack();
				giveBack = () => {};
				const next = wanted;
				if (next) giveBack = context.unstable_claimRoom(next.side, next.px);
				claimed = next;
			}
		} finally {
			claiming = false;
		}
		if (!same(claimed, wanted)) console.error("The room claimed changes each time it is claimed, so it stays as it is");
	};
}

/** Keeps a sidebar beside the frame while the layout has the sidebars, clear of the room docked or claimed along the root's edge, and moved by as much as the user dragged it */
export function placeBeside(
	edit: Edit,
	context: PluginContext,
	root: HTMLElement,
	bar: Bar,
	side: "left" | "right"
): { place(): void; stop(): void } {
	let layout: CanvasToolbarLayout | null = null;
	const place = (): void => {
		const frame = context.unstable_getFrame()?.frame;
		if (layout !== "sidebar" || !frame) return;
		const room = (name: string): number => parseFloat(root.style.getPropertyValue(name)) || 0;
		const x =
			side === "left"
				? Math.max(room("--ss-stage-inset-left") + room("--ss-stage-claim-left") + SIDEBAR_GAP, frame.left - SIDEBAR_WIDTH - SIDEBAR_GAP)
				: Math.min(
						root.clientWidth - room("--ss-stage-inset") - room("--ss-stage-claim-right") - SIDEBAR_WIDTH - SIDEBAR_GAP,
						frame.right + SIDEBAR_GAP
					);
		const y = Math.max(SIDEBAR_MIN_Y, Math.min(root.clientHeight - SIDEBAR_MIN_Y, (frame.top + frame.bottom) / 2));
		const drag = bar.getDragState();
		const last = lastPlaced.get(bar) ?? { x: 0, y: 0 };
		if (drag?.hasUserPosition) bar.setPosition(x + drag.userX - last.x, y + drag.userY - last.y);
		else bar.setPosition(x, y);
		lastPlaced.set(bar, { x, y });
	};
	// Again once the page has laid out around the bar
	let queued = requestAnimationFrame(() => {
		queued = requestAnimationFrame(place);
	});
	const stops = [
		followLayout(edit, next => {
			if (next === layout) return;
			layout = next;
			place();
		}),
		context.unstable_onFrame(place)
	];
	return {
		place,
		stop: () => {
			cancelAnimationFrame(queued);
			stops.forEach(stop => stop());
		}
	};
}

/** The host's buttons, then plugins', on the current tier: the asset bar lists them on desktop, and the strip's More on a touch screen */
export function canvasButtons(edit: Edit): ButtonSource {
	const listed = (): Button[] => {
		const { tier } = edit.editorState.get();
		return [...edit.areas.items<Button>("canvas.buttons", [], tier), ...edit.areas.items<Button>("canvas.assets", [], tier)];
	};
	return {
		getButtons: () => listed().map(({ id, icon, label, dividerBefore }) => ({ id, icon, tooltip: label, dividerBefore })),
		onButtonsChanged: listener => {
			let { tier } = edit.editorState.get();
			const stops = [
				edit.areas.on(area => {
					if (area === "canvas.buttons" || area === "canvas.assets") listener();
				}),
				edit.editorState.on(state => {
					if (state.tier === tier) return;
					({ tier } = state);
					listener();
				})
			];
			return () => stops.forEach(stop => stop());
		},
		emitButtonClick: id =>
			listed()
				.find(button => button.id === id)
				?.onClick(clickPayload(edit.playbackTime, edit.getSelectedClipInfo()))
	};
}
