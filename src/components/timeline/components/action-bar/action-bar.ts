import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { TOOLBAR_ICONS } from "@core/ui/base-toolbar";

export type ActionBarPlacement = "bottom" | "toolbar" | "hidden";

const ANNOUNCE_MS = 4000;

/** Every button the bar can show, so where it fits doesn't change with the selection */
export const ACTION_BAR_BUTTON_COUNT = 2;

/** Mirrors timeline.css: the controls move left at a 576px toolbar container query (600px with its padding), and the left section caps at calc(50% - 160px) */
export function fitsToolbar(toolbarWidth: number, coarse: boolean): boolean {
	const barWidth = ACTION_BAR_BUTTON_COUNT * (coarse ? 44 : 28) + (ACTION_BAR_BUTTON_COUNT - 1) * 8;
	return toolbarWidth > 600 && toolbarWidth >= 2 * (barWidth + 160);
}

/** Touch-sized editing buttons for the timeline, with a line for saying what a tap did */
export class ActionBar {
	public readonly element: HTMLElement;
	private readonly undoButton: HTMLButtonElement;
	private readonly redoButton: HTMLButtonElement;
	private readonly status: HTMLElement;
	private announceTimer: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;

	constructor(private readonly edit: Edit) {
		this.element = document.createElement("div");
		this.element.className = "ss-action-bar";

		this.undoButton = this.createButton("undo", "Undo", () => this.edit.undo());
		this.redoButton = this.createButton("redo", "Redo", () => this.edit.redo());

		this.status = document.createElement("span");
		this.status.className = "ss-action-status";
		// Stays rendered and empty when idle: a live region announces text written into it, not one revealed by display.
		this.status.setAttribute("role", "status");

		this.element.append(this.undoButton, this.redoButton, this.status);
		this.edit.events.on(EditEvent.EditChanged, this.syncHistory);
		this.syncHistory();
	}

	public setPlacement(placement: ActionBarPlacement): void {
		this.element.dataset["placement"] = placement;
		if (placement === "hidden") this.element.remove();
	}

	/** Shows `message` in the status line for a few seconds; the latest message replaces any earlier one */
	public announce(message: string): void {
		if (this.disposed) return;
		if (this.announceTimer) clearTimeout(this.announceTimer);
		this.status.textContent = message;
		this.announceTimer = setTimeout(() => {
			this.announceTimer = null;
			this.status.textContent = "";
		}, ANNOUNCE_MS);
	}

	public dispose(): void {
		this.disposed = true;
		this.edit.events.off(EditEvent.EditChanged, this.syncHistory);
		if (this.announceTimer) clearTimeout(this.announceTimer);
		this.announceTimer = null;
		this.status.textContent = "";
		this.element.remove();
	}

	private readonly syncHistory = (): void => {
		this.undoButton.setAttribute("aria-disabled", String(!this.edit.canUndo));
		this.redoButton.setAttribute("aria-disabled", String(!this.edit.canRedo));
	};

	// aria-disabled, not disabled: a disabled button swallows the tap and drops out of the focus order.
	private createButton(action: "undo" | "redo", label: string, run: () => Promise<unknown>): HTMLButtonElement {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "ss-toolbar-btn";
		button.dataset["action"] = action;
		button.setAttribute("aria-label", label);
		button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOOLBAR_ICONS[action]}</svg>`;
		button.addEventListener("click", () => {
			if (button.getAttribute("aria-disabled") === "true") return;
			run().catch(err => console.warn(`[shotstack-studio:action-bar] ${action} failed`, err));
		});
		return button;
	}
}
