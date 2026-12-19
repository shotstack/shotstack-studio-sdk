import type { Player } from "@canvas/players/player";
import { type AreaButton, type AreaItem, clickPayload } from "@core/areas";
import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import { type CommandResult, CommandSuccess } from "@core/commands/types";
import { DELETE_DISABLED_REASON } from "@core/edit-actions";
import type { ClipMove, Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { generateUuid } from "@core/shared/utils";
import { TOOLBAR_ICONS } from "@core/ui/base-toolbar";
import type { LayoutTier } from "@core/ui/layout-tier";

import type { InteractionController } from "../../interaction/interaction-controller";
import { formatTime } from "../toolbar/toolbar-component";

import { MoreMenu } from "./more-menu";

export type ActionBarPlacement = "bottom" | "toolbar" | "hidden";
export type TracksToggle = "hidden" | "show" | "hide";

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

const move = (name: string, label: string, to: ClipMove, keepOpen = false): ClipAction & { keepOpen: boolean } => ({
	name,
	label,
	keepOpen,
	refusal: (edit, clip) => edit.getMoveRefusal(clip.trackIndex, clip.clipIndex, to),
	run: (edit, clip) => edit.moveClipWithMatte(clip.trackIndex, clip.clipIndex, to)
});

const DUPLICATE: ClipAction = {
	name: "duplicate",
	label: "Duplicate",
	refusal: () => null,
	run: (edit, clip) => edit.duplicateClip(clip.trackIndex, clip.clipIndex).then(CommandSuccess)
};

// A nudge stays open so a clip can be walked frame by frame
const MOVES = [
	move("nudge-left", "Nudge left", { kind: "nudge", direction: -1 }, true),
	move("nudge-right", "Nudge right", { kind: "nudge", direction: 1 }, true),
	move("move-up", "Move up a track", { kind: "track", direction: -1 }),
	move("move-down", "Move down a track", { kind: "track", direction: 1 })
];
const MORE_ACTIONS = [DUPLICATE, ...MOVES];
const USE_AS_MASK = "use-as-mask";
const MORE_ITEMS = [DUPLICATE, { name: "paste", label: "Paste" }, ...MOVES, { name: USE_AS_MASK, label: "Use as mask" }];
const NO_MASK_ITEM: ReadonlySet<string> = new Set([USE_AS_MASK]);

type MaskPicker = Pick<InteractionController, "canPickMask" | "pickMaskTarget">;

const buttonFace = (label: string, icon: keyof typeof TOOLBAR_ICONS): string =>
	`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOOLBAR_ICONS[icon]}</svg><span class="ss-action-label">${label}</span>`;

/** Touch-sized editing buttons for the timeline, with a line for saying what a tap did */
export class ActionBar {
	public readonly element: HTMLElement;
	private readonly undoButton: HTMLButtonElement;
	private readonly redoButton: HTMLButtonElement;
	private readonly pasteButton: HTMLButtonElement;
	private readonly clipButtons = new Map<ClipAction, HTMLButtonElement>();
	private readonly moreButton: HTMLButtonElement;
	private readonly playButton: HTMLButtonElement;
	private readonly timeDisplay: HTMLElement;
	private readonly tracksButton: HTMLButtonElement;
	private readonly menu: MoreMenu;
	/** The clip the menu was opened for, which it closes on losing */
	private menuClip: Player | null = null;
	private pasting: Promise<void> | null = null;
	private readonly row: HTMLElement;
	/** Ours, by the ids a plugin names them by */
	private readonly own: Map<AreaItem, HTMLElement>;
	private readonly pluginButtons = new WeakMap<AreaButton, HTMLButtonElement>();
	private readonly stopListening: Array<() => void>;
	private tier: LayoutTier | null;
	private readonly status: HTMLElement;
	private readonly prompt: HTMLElement;
	private readonly cancelButton: HTMLButtonElement;
	private endPick: (() => void) | null = null;
	private announceTimer: ReturnType<typeof setTimeout> | null = null;
	private frame: number | null = null;
	private playTimer: ReturnType<typeof setInterval> | null = null;
	private hasSelection = false;
	private folded = false;
	private tracksToggle: TracksToggle = "hidden";
	private disposed = false;

	constructor(
		private readonly edit: Edit,
		private readonly onTracks?: () => void,
		private readonly masks?: MaskPicker
	) {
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

		this.moreButton = this.createButton("more", "More", "more", () => this.toggleMore());
		this.moreButton.hidden = true;
		this.menu = new MoreMenu(this.moreButton, MORE_ITEMS, name => this.choose(name));

		// The three below belong to a folded timeline, whose toolbar is hidden: setFolded and setTracksToggle show them
		this.playButton = this.createButton("play", "Play", "play", () => (this.edit.isPlaying ? this.edit.pause() : this.edit.play()));
		this.timeDisplay = document.createElement("span");
		this.timeDisplay.className = "ss-action-time";
		this.tracksButton = this.createButton("tracks", "Tracks", "chevronUp", () => this.onTracks?.());
		this.playButton.hidden = true;
		this.timeDisplay.hidden = true;
		this.tracksButton.hidden = true;

		this.status = document.createElement("span");
		this.status.className = "ss-action-status";
		// Stays rendered and empty when idle: a live region announces text written into it, not one revealed by display.
		this.status.setAttribute("role", "status");

		// Like the status line, a live region that stays rendered while empty
		this.prompt = document.createElement("span");
		this.prompt.className = "ss-action-prompt";
		this.prompt.setAttribute("role", "status");
		this.prompt.id = `ss-action-prompt-${generateUuid()}`;
		this.cancelButton = this.createButton("cancel", "Cancel", "close", () => this.endPick?.());
		this.cancelButton.hidden = true;
		// Focus lands on Cancel as the prompt appears, and a screen reader reads the focus over the live region
		this.cancelButton.setAttribute("aria-describedby", this.prompt.id);

		this.row = document.createElement("div");
		this.row.className = "ss-action-buttons";
		const own: [string, HTMLElement][] = [
			["undo", this.undoButton],
			["redo", this.redoButton],
			["play", this.playButton],
			["time", this.timeDisplay],
			["paste", this.pasteButton],
			...[...this.clipButtons].map(([{ name }, button]): [string, HTMLElement] => [name, button]),
			["more", this.moreButton],
			["tracks", this.tracksButton],
			["cancel", this.cancelButton]
		];
		this.own = new Map(own.map(([id, element]) => [{ id }, element]));
		this.tier = this.edit.editorState.get().tier;
		this.renderRow();
		this.element.append(this.row, this.status, this.prompt);
		this.stopListening = [
			this.edit.areas.on(area => {
				if (area === "timeline.actions") this.renderRow();
			}),
			this.edit.editorState.on(({ tier }) => {
				if (tier === this.tier) return;
				this.tier = tier;
				this.renderRow();
			})
		];
		this.edit.events.on(EditEvent.EditChanged, this.syncHistory);
		this.edit.events.on(EditEvent.EditChanged, this.schedule);
		this.edit.events.on(EditEvent.ClipSelected, this.schedule);
		this.edit.events.on(EditEvent.SelectionCleared, this.schedule);
		this.edit.events.on(EditEvent.PlaybackPlay, this.onPlay);
		this.edit.events.on(EditEvent.PlaybackPause, this.onPause);
		this.syncHistory();
		this.refresh();
	}

	public setPlacement(placement: ActionBarPlacement): void {
		this.element.dataset["placement"] = placement;
		this.menu.setPlacement(placement);
		if (placement !== "hidden") return;
		// A pick needs its Cancel in view
		this.endPick?.();
		this.element.remove();
	}

	/** A folded timeline has no toolbar, so the bar carries Play and the time */
	public setFolded(folded: boolean): void {
		if (folded === this.folded) return;
		this.folded = folded;
		const focused = document.activeElement;
		this.playButton.hidden = !folded;
		this.timeDisplay.hidden = !folded;
		if (folded) this.showTransport();
		else if (focused === this.playButton) this.undoButton.focus();
	}

	public setTracksToggle(state: TracksToggle): void {
		if (state === this.tracksToggle) return;
		this.tracksToggle = state;
		const focused = document.activeElement;
		this.tracksButton.hidden = state === "hidden";
		if (state === "hidden") {
			if (focused === this.tracksButton) this.undoButton.focus();
			return;
		}
		const open = state === "hide";
		this.tracksButton.setAttribute("aria-label", open ? "Hide tracks" : "Show tracks");
		this.tracksButton.innerHTML = buttonFace(open ? "Hide tracks" : "Tracks", open ? "chevronDown" : "chevronUp");
		this.tracksButton.setAttribute("aria-expanded", String(open));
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
		this.stopListening.forEach(stop => stop());
		this.edit.events.off(EditEvent.EditChanged, this.syncHistory);
		this.edit.events.off(EditEvent.EditChanged, this.schedule);
		this.edit.events.off(EditEvent.ClipSelected, this.schedule);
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

	private renderRow(): void {
		const items = this.edit.areas.items<AreaButton>("timeline.actions", [...this.own.keys()], this.tier);
		const elements = items.map(item => this.own.get(item) ?? this.pluginButton(item));
		// Re-attaching a button would drop its focus
		if (elements.length !== this.row.children.length || elements.some((element, i) => element !== this.row.children[i]))
			this.row.replaceChildren(...elements);
	}

	private pluginButton(item: AreaButton): HTMLButtonElement {
		const made = this.pluginButtons.get(item);
		if (made) return made;
		const label = document.createElement("span");
		label.className = "ss-action-label";
		label.textContent = item.label;
		const button = document.createElement("button");
		button.type = "button";
		button.className = "ss-toolbar-btn";
		button.dataset["action"] = item.id;
		button.setAttribute("aria-label", item.label);
		button.innerHTML = item.icon;
		button.append(label);
		button.addEventListener("click", () => item.onClick(clickPayload(this.edit.playbackTime, this.selected())));
		this.pluginButtons.set(item, button);
		return button;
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
			if (this.hasSelection || this.folded) this.schedule();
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

		// A move reselects the same clip, which keeps the menu open for the next one
		if (!selected || (this.menu.isOpen && selected.player !== this.menuClip)) this.menu.close();
		else if (this.menu.isOpen) this.menu.update(this.dimmedMoves(selected, at));
		// A button that hides while focused would leave focus on the page
		if (focused instanceof HTMLElement && focused.hidden && this.element.contains(focused)) this.undoButton.focus();
		if (this.folded) this.showTransport();
	};

	private showTransport(): void {
		const { isPlaying } = this.edit;
		const label = isPlaying ? "Pause" : "Play";
		if (this.playButton.getAttribute("aria-label") !== label) {
			this.playButton.setAttribute("aria-label", label);
			this.playButton.innerHTML = buttonFace(label, isPlaying ? "pause" : "play");
		}
		this.timeDisplay.textContent = `${formatTime(this.edit.playbackTime)} / ${formatTime(this.edit.totalDuration)}`;
	}

	private dimmedMoves(clip: ClipRef, at: number): Set<string> {
		return new Set(MORE_ACTIONS.filter(action => action.refusal(this.edit, clip, at) !== null).map(({ name }) => name));
	}

	private toggleMore(): void {
		const selected = this.selected();
		if (!selected) return;
		this.menuClip = selected.player;
		this.menu.update(this.dimmedMoves(selected, this.edit.playbackTime));
		this.menu.toggle(this.masks?.canPickMask(selected.player) ? undefined : NO_MASK_ITEM);
	}

	private choose(name: string): void {
		if (name === "paste") {
			this.paste();
			return;
		}
		if (name === USE_AS_MASK) {
			this.pickMask();
			return;
		}
		const action = MORE_ACTIONS.find(candidate => candidate.name === name);
		if (action) this.tap(action);
	}

	/** The controller ends the pick on a tap, a selection change or an edit, and calls back to restore the buttons */
	private pickMask(): void {
		const selected = this.selected();
		if (!selected || !this.masks) return;
		this.endPick = this.masks.pickMaskTarget(selected.player, () => this.showPick(false));
		this.showPick(true);
	}

	private showPick(picking: boolean): void {
		const hadFocus = document.activeElement === this.cancelButton;
		this.element.toggleAttribute("data-picking", picking);
		this.prompt.textContent = picking ? "Choose the clip to mask" : "";
		this.cancelButton.hidden = !picking;
		// The menu handed focus back to More, which picking hides
		if (picking) this.cancelButton.focus({ preventScroll: true });
		else {
			this.endPick = null;
			if (hadFocus) this.moreButton.focus({ preventScroll: true });
		}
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
		button.innerHTML = buttonFace(label, icon);
		button.addEventListener("click", onTap);
		return button;
	}
}
