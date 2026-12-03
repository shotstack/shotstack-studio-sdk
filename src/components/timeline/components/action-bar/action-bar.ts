import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import { type CommandResult, CommandSuccess } from "@core/commands/types";
import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { DELETE_DISABLED_REASON, TOOLBAR_ICONS } from "@core/ui/base-toolbar";

import { MoreMenu } from "./more-menu";

export type ActionBarPlacement = "bottom" | "toolbar" | "hidden";

const ANNOUNCE_MS = 4000;
const PLAYING_REFRESH_MS = 250;

/** The most buttons the bar shows at once, so where it fits doesn't change with the selection */
export const ACTION_BAR_BUTTON_COUNT = 7;

/** Mirrors timeline.css: the controls move left at a 576px toolbar container query (600px with its padding), and the left section caps at calc(50% - 160px) */
export function fitsToolbar(toolbarWidth: number, coarse: boolean): boolean {
	const barWidth = ACTION_BAR_BUTTON_COUNT * (coarse ? 44 : 28) + (ACTION_BAR_BUTTON_COUNT - 1) * 8;
	return toolbarWidth > 600 && toolbarWidth >= 2 * (barWidth + 160);
}

type ClipRef = NonNullable<ReturnType<Edit["getSelectedClipInfo"]>>;

interface ClipAction {
	name: string;
	label: string;
	/** Why the action can't run at timeline time `at`, or null */
	refusal(edit: Edit, clip: ClipRef, at: number): string | null;
	run(edit: Edit, clip: ClipRef, at: number): Promise<CommandResult>;
}

const CLIP_ACTIONS: (ClipAction & { icon: keyof typeof TOOLBAR_ICONS })[] = [
	{
		name: "split",
		label: "Split",
		icon: "scissors",
		refusal: (edit, clip, at) => edit.getSplitRefusal(clip.trackIndex, clip.clipIndex, at),
		run: (edit, clip, at) => edit.splitClip(clip.trackIndex, clip.clipIndex, at)
	},
	{
		name: "trim-start",
		label: "Trim start",
		icon: "trimStart",
		refusal: (edit, clip, at) => edit.getTrimRefusal(clip.trackIndex, clip.clipIndex, "start", at),
		run: (edit, clip, at) => edit.trimClipToPlayhead(clip.trackIndex, clip.clipIndex, "start", at)
	},
	{
		name: "trim-end",
		label: "Trim end",
		icon: "trimEnd",
		refusal: (edit, clip, at) => edit.getTrimRefusal(clip.trackIndex, clip.clipIndex, "end", at),
		run: (edit, clip, at) => edit.trimClipToPlayhead(clip.trackIndex, clip.clipIndex, "end", at)
	},
	{
		name: "delete",
		label: "Delete",
		icon: "trash",
		refusal: (edit, clip) => (edit.canDeleteClip(clip.trackIndex, clip.clipIndex) ? null : DELETE_DISABLED_REASON),
		run: (edit, clip) => edit.deleteClip(clip.trackIndex, clip.clipIndex)
	}
];

const DUPLICATE: ClipAction = {
	name: "duplicate",
	label: "Duplicate",
	refusal: () => null,
	run: (edit, clip) => edit.duplicateClip(clip.trackIndex, clip.clipIndex).then(CommandSuccess)
};
const MORE_ACTIONS = [DUPLICATE];
const MORE_ITEMS = [DUPLICATE, { name: "paste", label: "Paste" }];

/** Touch-sized editing buttons for the timeline, with a line for saying what a tap did */
export class ActionBar {
	public readonly element: HTMLElement;
	private readonly undoButton: HTMLButtonElement;
	private readonly redoButton: HTMLButtonElement;
	private readonly pasteButton: HTMLButtonElement;
	private readonly clipButtons = new Map<ClipAction, HTMLButtonElement>();
	private readonly moreButton: HTMLButtonElement;
	private readonly menu: MoreMenu;
	private pasting: Promise<void> | null = null;
	private readonly row: HTMLElement;
	private readonly status: HTMLElement;
	private announceTimer: ReturnType<typeof setTimeout> | null = null;
	private frame: number | null = null;
	private playTimer: ReturnType<typeof setInterval> | null = null;
	private hasSelection = false;
	private disposed = false;

	constructor(private readonly edit: Edit) {
		this.element = document.createElement("div");
		this.element.className = "ss-action-bar";

		this.undoButton = this.createButton("undo", "Undo", "undo", () => this.stepHistory(this.undoButton, "undo", () => this.edit.undo()));
		this.redoButton = this.createButton("redo", "Redo", "redo", () => this.stepHistory(this.redoButton, "redo", () => this.edit.redo()));
		// Shown by refresh() until a clip is selected, when Paste moves into More
		this.pasteButton = this.createButton("paste", "Paste", "paste", () => this.paste());
		for (const action of CLIP_ACTIONS) {
			const button = this.createButton(action.name, action.label, action.icon, () => this.tap(action));
			// Shown by refresh() while a clip is selected
			button.hidden = true;
			this.clipButtons.set(action, button);
		}

		this.moreButton = this.createButton("more", "More", "more", () => this.menu.toggle());
		this.moreButton.hidden = true;
		this.menu = new MoreMenu(this.moreButton, MORE_ITEMS, name => this.choose(name));

		this.status = document.createElement("span");
		this.status.className = "ss-action-status";
		// Stays rendered and empty when idle: a live region announces text written into it, not one revealed by display.
		this.status.setAttribute("role", "status");

		this.row = document.createElement("div");
		this.row.className = "ss-action-buttons";
		this.row.append(this.undoButton, this.redoButton, this.pasteButton, ...this.clipButtons.values(), this.moreButton);
		this.element.append(this.row, this.status);
		this.edit.events.on(EditEvent.EditChanged, this.syncHistory);
		this.edit.events.on(EditEvent.EditChanged, this.schedule);
		this.edit.events.on(EditEvent.ClipSelected, this.schedule);
		this.edit.events.on(EditEvent.ClipSelected, this.closeMenu);
		this.edit.events.on(EditEvent.SelectionCleared, this.schedule);
		this.edit.events.on(EditEvent.PlaybackPlay, this.onPlay);
		this.edit.events.on(EditEvent.PlaybackPause, this.onPause);
		this.syncHistory();
		this.refresh();
	}

	public setPlacement(placement: ActionBarPlacement): void {
		this.element.dataset["placement"] = placement;
		this.menu.setPlacement(placement);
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
		this.edit.events.off(EditEvent.EditChanged, this.schedule);
		this.edit.events.off(EditEvent.ClipSelected, this.schedule);
		this.edit.events.off(EditEvent.ClipSelected, this.closeMenu);
		this.edit.events.off(EditEvent.SelectionCleared, this.schedule);
		this.edit.events.off(EditEvent.PlaybackPlay, this.onPlay);
		this.edit.events.off(EditEvent.PlaybackPause, this.onPause);
		if (this.frame !== null) cancelAnimationFrame(this.frame);
		this.frame = null;
		this.stopPlayTimer();
		this.menu.close();
		if (this.announceTimer) clearTimeout(this.announceTimer);
		this.announceTimer = null;
		this.status.textContent = "";
		this.element.remove();
	}

	private readonly syncHistory = (): void => {
		this.undoButton.setAttribute("aria-disabled", String(!this.edit.canUndo));
		this.redoButton.setAttribute("aria-disabled", String(!this.edit.canRedo));
	};

	/** Events are bursty (a scrub seeks on every pointer move), so they share one pass per frame */
	private readonly schedule = (): void => {
		if (this.disposed || this.frame !== null) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = null;
			this.refresh();
		});
	};

	private readonly onPlay = (): void => {
		// The playhead moves without an event, so enabled states are re-read while it does
		this.playTimer ??= setInterval(() => {
			if (this.hasSelection) this.schedule();
		}, PLAYING_REFRESH_MS);
		this.schedule();
	};

	private readonly onPause = (): void => {
		this.stopPlayTimer();
		this.schedule();
	};

	private stopPlayTimer(): void {
		if (this.playTimer) clearInterval(this.playTimer);
		this.playTimer = null;
	}

	private selected(): ClipRef | null {
		const info = this.edit.getSelectedClipInfo();
		return info && info.clipIndex >= 0 ? info : null;
	}

	/** Shows the clip actions for a selection and dims those that would refuse. Advisory: a tap asks again. */
	private readonly refresh = (): void => {
		const selected = this.selected();
		this.hasSelection = selected !== null;
		const at = this.edit.playbackTime;
		const focused = document.activeElement;
		for (const [action, button] of this.clipButtons) {
			button.hidden = !selected;
			if (selected) button.setAttribute("aria-disabled", String(action.refusal(this.edit, selected, at) !== null));
		}
		this.moreButton.hidden = !selected;
		this.pasteButton.hidden = selected !== null;
		if (!selected) this.menu.close();
		// A button that hides while focused would leave focus on the page
		if (focused instanceof HTMLElement && focused.hidden && this.element.contains(focused)) this.undoButton.focus();
	};

	private readonly closeMenu = (): void => this.menu.close();

	private choose(name: string): void {
		if (name === "paste") {
			this.paste();
			return;
		}
		const action = MORE_ACTIONS.find(candidate => candidate.name === name);
		if (action) this.tap(action);
	}

	private paste(): void {
		if (this.pasting) return;
		// Started inside the tap: a browser only lets a gesture read the clipboard
		this.pasting = pasteFromClipboard(this.edit, () => this.disposed)
			.then(pasted => {
				if (!pasted) this.announce("Nothing to paste");
			})
			.catch(err => console.warn("[shotstack-studio:action-bar] paste failed", err))
			.finally(() => {
				this.pasting = null;
			});
	}

	/** Acts on the clip and playhead as they are at the tap, even for a button that looks dimmed */
	private tap(action: ClipAction): void {
		const selected = this.selected();
		if (!selected) return;
		const at = this.edit.playbackTime;
		const refusal = action.refusal(this.edit, selected, at);
		if (refusal) {
			this.announce(refusal);
			return;
		}
		action
			.run(this.edit, selected, at)
			.then(result => {
				if (result.status === "noop" && result.message) this.announce(result.message);
			})
			.catch(err => console.warn(`[shotstack-studio:action-bar] ${action.name} failed`, err));
	}

	private stepHistory(button: HTMLButtonElement, name: string, run: () => Promise<unknown>): void {
		if (button.getAttribute("aria-disabled") === "true") return;
		run().catch(err => console.warn(`[shotstack-studio:action-bar] ${name} failed`, err));
	}

	// aria-disabled, not disabled: a disabled button swallows the tap and drops out of the focus order.
	private createButton(name: string, label: string, icon: keyof typeof TOOLBAR_ICONS, onTap: () => void): HTMLButtonElement {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "ss-toolbar-btn";
		button.dataset["action"] = name;
		button.setAttribute("aria-label", label);
		button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOOLBAR_ICONS[icon]}</svg><span class="ss-action-label">${label}</span>`;
		button.addEventListener("click", onTap);
		return button;
	}
}
