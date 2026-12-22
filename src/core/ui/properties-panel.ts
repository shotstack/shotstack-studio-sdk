import { EditEvent } from "@core/events/edit-events";
import type { PluginContext } from "@core/plugins";
import { same } from "@core/transactions";

import { TOOLBAR_ICONS } from "./base-toolbar";
import { holdRoom } from "./canvas-chrome";
import { selectedClip } from "./clip-reads";
import { blurWithin, contentSize, type LayoutTier } from "./layout-tier";
import { PROMPT_TOOL } from "./tool-views";

export type PanelPosition = "left" | "right" | "bottom";
export type PanelSide = Exclude<PanelPosition, "bottom">;

export interface PropertiesLayout {
	position: PanelPosition;
	persistent: boolean;
}

/** A side panel's `data-position` is `side`, and its `data-side` names the edge */
export const placePanel = (element: HTMLElement, position: PanelPosition): void => {
	element.setAttribute("data-position", position === "bottom" ? "bottom" : "side");
	if (position === "bottom") element.removeAttribute("data-side");
	else element.setAttribute("data-side", position);
};

/** The edge a shown panel docks to, which takes room from the stage */
export const dockedSide = (element: HTMLElement): PanelSide | null =>
	element.hidden ? null : ((element.dataset["side"] as PanelSide | undefined) ?? null);

/** Docked to a side a panel stays open. A phone's is a sheet, along the bottom while the screen is taller than wide and along a side otherwise. */
export const placed = (position: PanelPosition, tier: LayoutTier, orientation: "portrait" | "landscape"): PropertiesLayout => {
	if (tier !== "compact") return { position, persistent: position !== "bottom" };
	if (orientation === "portrait") return { position: "bottom", persistent: false };
	return { position: position === "bottom" ? "right" : position, persistent: false };
};

// A docked pane takes 30% of the root, held to 280–360px, with 8px either side
const paneRoom = (rootWidth: number): number => Math.min(360, Math.max(280, rootWidth * 0.3)) + 16;

/** Claims a docked pane's room from the stage as the root's width changes, and gives the stylesheet its width as `--ss-<name>-<side>` */
export function dockRoom(context: PluginContext, root: HTMLElement, name: string): { dock(side: PanelSide | null): void; stop(): void } {
	const claim = holdRoom(context);
	let side: PanelSide | null = null;
	let room: { side: PanelSide; px: number } | null = null;
	const sync = (): void => {
		const next = side && { side, px: paneRoom(contentSize(root).width) };
		if (same(next, room)) return;
		if (room) root.style.removeProperty(`--ss-${name}-${room.side}`);
		if (next) root.style.setProperty(`--ss-${name}-${next.side}`, `${next.px}px`);
		room = next;
		claim(next);
	};
	// Followed even while a field has the focus, as a keyboard changes only the height
	const resizes = new ResizeObserver(sync);
	resizes.observe(root);
	return {
		dock: next => {
			side = next;
			sync();
		},
		stop: () => {
			resizes.disconnect();
			side = null;
			sync();
		}
	};
}

export interface PanelTool {
	id: string;
	label: string;
	icon: string;
}

const warnOf =
	(name: string) =>
	(error: unknown): void =>
		console.warn(`[shotstack-studio:properties-panel] ${name} failed`, error);

// A page can hold more than one editor, and each Delete's description needs an id of its own
let reasonIds = 0;

/** Selected-clip properties where the layout docks a panel. One element in the canvas root whatever the layout, so a layout change never moves a focused field. */
export class PropertiesPanel {
	readonly element = document.createElement("div");
	readonly body = document.createElement("div");
	readonly launcher = document.createElement("div");
	readonly tools = document.createElement("div");
	private readonly header = document.createElement("div");
	private readonly title = document.createElement("span");
	private readonly done = document.createElement("button");
	private readonly actions = document.createElement("div");
	private readonly undoButton = this.createAction("undo", "Undo", "undo", () => this.context.edit.undo());
	private readonly redoButton = this.createAction("redo", "Redo", "redo", () => this.context.edit.redo());
	private readonly deleteButton = this.createAction("delete", "Delete", "trash", () => this.deleteSelected());
	private readonly deleteReason = document.createElement("span");
	private stopSyncingActions: (() => void) | null = null;
	private toolKey = "";
	private current: string | null = null;
	private root: HTMLElement | null = null;
	private persistent = false;

	/** `onDock` hears the side the showing panel is docked to, which takes room from the stage, or null. */
	constructor(
		private readonly context: PluginContext,
		private readonly onDock: (side: PanelSide | null) => void
	) {
		this.element.className = "ss-properties";
		this.element.setAttribute("role", "region");
		this.element.tabIndex = -1;
		this.element.hidden = true;

		this.header.className = "ss-properties-header";
		this.title.className = "ss-properties-title";
		this.done.type = "button";
		this.done.className = "ss-properties-done";
		this.done.textContent = "Done";
		this.done.addEventListener("click", () => this.close());
		this.actions.className = "ss-properties-actions";
		// A tap mustn't take focus from a field, or Android drops the keyboard
		this.actions.addEventListener("mousedown", e => e.preventDefault());
		reasonIds += 1;
		this.deleteReason.id = `ss-properties-delete-reason-${reasonIds}`;
		this.deleteReason.hidden = true;
		this.actions.append(this.undoButton, this.redoButton, this.deleteButton, this.deleteReason);
		this.header.append(this.title, this.actions, this.done);
		this.body.className = "ss-properties-body ss-tool";
		this.element.append(this.header, this.body);

		this.launcher.className = "ss-properties-launcher";
		this.launcher.hidden = true;
		this.tools.className = "ss-properties-tools";
		this.tools.setAttribute("role", "group");
		this.tools.setAttribute("aria-label", "Properties");
		this.tools.addEventListener("click", this.onToolClick);
		this.launcher.append(this.tools);
	}

	get isOpen(): boolean {
		return !this.element.hidden;
	}

	/** Can mount again after `unmount`, with the same elements */
	mount(root: HTMLElement): void {
		this.root = root;
		this.stopSyncingActions = this.context.on(EditEvent.EditChanged, this.syncActions);
		this.syncActions();
	}

	setLayout(layout: PropertiesLayout | null): void {
		if (!layout) {
			// Removed with the focus inside, either sends focusout, which lays out again half way through the removal
			blurWithin(this.element, this.launcher);
			this.hide();
			this.element.remove();
			this.launcher.remove();
			return;
		}
		this.persistent = layout.persistent;
		placePanel(this.element, layout.position);
		// A persistent pane always shows, so it has no launcher and nothing to close
		const toolsHost = layout.persistent ? this.header : this.launcher;
		const moves = this.tools.parentElement !== toolsHost;
		const focused = moves && this.tools.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset["tool"];
		// A row that moves with the focus in it sends focusout, which lays out again half way through the move
		if (focused) blurWithin(this.tools);
		if (this.tools.parentElement !== toolsHost) toolsHost.prepend(this.tools);
		this.done.hidden = layout.persistent;
		if (!this.element.isConnected) this.root?.append(this.element);
		if (layout.persistent) this.launcher.remove();
		else if (!this.launcher.isConnected) this.root?.append(this.launcher);
		this.syncDock();
		if (focused) this.toolButton(focused)?.focus({ preventScroll: true });
	}

	/** Whether a selected clip's tools are hosted here. Without any a sheet closes; a persistent pane always shows. */
	setHosted(hosted: boolean): void {
		// A button hidden while focused would leave focus on the page
		if (!hosted && document.activeElement === this.deleteButton) this.undoButton.focus();
		this.deleteButton.hidden = !hosted;
		// A new selection changes nothing in the edit, so no edit event says whether its clip can go
		this.syncActions();
		this.launcher.hidden = !hosted;
		this.tools.hidden = !hosted;
		const { panel } = this.context.unstable_state.get();
		// A kit's panel that stood in for this one can leave the state naming it
		if (panel === "properties" && !this.isOpen) this.show();
		else if (!this.persistent && !hosted) this.hide();
		// A plugin's panel holds this place while open
		else if (this.persistent && !panel) this.open();
	}

	open(): void {
		if (!this.isOpen) this.run("panel.open", { id: "properties" });
	}

	/** A sheet shows only over a selected clip's tools, and lets go of the state where there are none */
	show(): void {
		if (this.isOpen) return;
		const { showing } = this.context.unstable_areas;
		showing("panels", "properties");
		if (!this.element.isConnected || (!this.persistent && this.tools.hidden)) {
			showing("panels", null);
			return;
		}
		this.element.hidden = false;
		this.syncCurrent();
		document.addEventListener("keydown", this.onKeyDown);
		// The region, not a field, so a phone raises no keyboard. A persistent pane opens by itself, not from a tap, so focus stays put.
		if (!this.persistent) this.element.focus({ preventScroll: true });
		this.syncDock();
	}

	hide(): void {
		if (!this.isOpen) return;
		const hadFocus = this.element.contains(document.activeElement);
		this.element.hidden = true;
		this.syncCurrent();
		document.removeEventListener("keydown", this.onKeyDown);
		if (hadFocus) this.toolButton(this.current)?.focus({ preventScroll: true });
		this.syncDock();
		this.context.unstable_areas.showing("panels", null);
	}

	/** Asks for an action, which a plugin's wrapper can refuse or throw in */
	run<Payload>(action: string, payload: Payload): void {
		this.context.unstable_actions.run(action, payload).catch(warnOf(action));
	}

	private close(): void {
		if (this.isOpen) this.run("panel.close", undefined);
	}

	/** The selected clip's tools. The current one titles the panel; with none, the edit's settings do. */
	setTools(tools: readonly PanelTool[], current: string | null): void {
		const described = tools.map(({ id, label, icon }) => ({ id, label, icon }));
		const key = JSON.stringify(described);
		const moved = key !== this.toolKey || current !== this.current;
		if (key !== this.toolKey) {
			this.toolKey = key;
			this.tools.replaceChildren(
				...described.flatMap(({ id, label, icon }) => {
					const button = document.createElement("button");
					button.type = "button";
					button.className = "ss-properties-tool";
					button.dataset["tool"] = id;
					button.innerHTML = icon;
					const name = document.createElement("span");
					name.textContent = label;
					button.append(name);
					if (id !== PROMPT_TOOL) return [button];
					const divider = document.createElement("span");
					divider.className = "ss-properties-tools-divider";
					return [button, divider];
				})
			);
		}
		this.current = current;
		const title = described.find(({ id }) => id === current)?.label ?? "Canvas settings";
		this.title.textContent = title;
		this.element.setAttribute("aria-label", title);
		this.syncCurrent();
		if (moved) this.revealCurrent();
	}

	unmount(): void {
		this.stopSyncingActions?.();
		this.stopSyncingActions = null;
		this.setLayout(null);
		this.root = null;
	}

	private deleting(): { clipId: string } | null {
		const selected = selectedClip(this.context);
		return selected && { clipId: selected.clipId };
	}

	private readonly syncActions = (): void => {
		const { edit, unstable_actions: actions } = this.context;
		const deleting = this.deleting();
		const reason = deleting ? actions.can("clip.delete", deleting) : undefined;
		this.undoButton.setAttribute("aria-disabled", String(!edit.canUndo));
		this.redoButton.setAttribute("aria-disabled", String(!edit.canRedo));
		this.deleteButton.setAttribute("aria-disabled", String(deleting === null || typeof reason === "string"));
		// A touch screen has no tooltip to say why, so a screen reader hears the reason
		if (typeof reason === "string") {
			this.deleteReason.textContent = reason;
			this.deleteButton.setAttribute("aria-describedby", this.deleteReason.id);
		} else this.deleteButton.removeAttribute("aria-describedby");
	};

	/** The selection clears as the clip goes, which closes a sheet. */
	private deleteSelected(): Promise<unknown> {
		const deleting = this.deleting();
		return deleting ? this.context.unstable_actions.run("clip.delete", deleting) : Promise.resolve();
	}

	// aria-disabled, so a dimmed button keeps its place in the focus order
	private createAction(name: string, label: string, icon: keyof typeof TOOLBAR_ICONS, run: () => Promise<unknown>): HTMLButtonElement {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "ss-properties-action";
		button.dataset["action"] = name;
		button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOOLBAR_ICONS[icon]}</svg><span>${label}</span>`;
		button.addEventListener("click", () => {
			if (button.getAttribute("aria-disabled") === "true") return;
			run().catch(warnOf(name));
		});
		return button;
	}

	private syncDock(): void {
		this.onDock(dockedSide(this.element));
	}

	private toolButton(tool: string | null): HTMLButtonElement | null {
		return this.tools.querySelector(`[data-tool="${tool}"]`);
	}

	// A closed sheet shows no tool's sections, so none is current
	private syncCurrent(): void {
		const current = this.isOpen ? this.toolButton(this.current) : null;
		this.tools.querySelectorAll(".ss-properties-tool").forEach(button => {
			if (button === current) button.setAttribute("aria-current", "true");
			else button.removeAttribute("aria-current");
		});
	}

	// Scrolls the row alone; scrollIntoView would scroll the page too
	private revealCurrent(): void {
		const button = this.toolButton(this.current);
		if (!button) return;
		const left = button.offsetLeft - this.tools.offsetLeft;
		this.tools.scrollLeft = Math.max(Math.min(this.tools.scrollLeft, left), left + button.offsetWidth - this.tools.clientWidth);
	}

	private readonly onToolClick = (e: MouseEvent): void => {
		const tool = (e.target as Element).closest<HTMLElement>(".ss-properties-tool")?.dataset["tool"];
		if (!tool) return;
		if (this.isOpen && tool === this.current) {
			if (!this.persistent) this.close();
			return;
		}
		const switching = this.isOpen;
		this.run("properties.tool", { tool });
		this.open();
		// iOS doesn't focus a tapped button, and the section that held focus is now hidden
		if (switching) this.toolButton(tool)?.focus({ preventScroll: true });
	};

	// A field takes Esc to revert what was typed, and that Esc must not close the sheet too
	private readonly onKeyDown = (e: KeyboardEvent): void => {
		if (e.key === "Escape" && !e.defaultPrevented && !this.persistent) this.close();
	};
}
