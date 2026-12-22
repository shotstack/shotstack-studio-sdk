import type { AreaTool } from "@core/areas";
import { EditEvent } from "@core/events/edit-events";
import { keepPlaceholders } from "@core/merge";
import type { PluginContext, PluginEdit } from "@core/plugins";
import type { Clip, ResolvedClip } from "@schemas";

import { clipAt } from "./clip-reads";
import { isEditable } from "./layout-tier";
import type { PropertiesTool } from "./tool-views";
import { makeToolbarDraggable, type ToolbarDragHandle } from "./toolbar-drag";

/** Asset, clip and generate tabs. The `clip-toolbars` plugin keeps every copy's active tab in step. */
export const MODE_TOGGLE = `
	<div class="ss-toolbar-mode-toggle" data-mode="clip">
		<button class="ss-toolbar-mode-btn" data-mode="asset" title="Asset properties (\`)">
			<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
				<rect x="2" y="2" width="12" height="12" rx="1.5"/>
				<path d="M2 6h12M6 6v8"/>
			</svg>
		</button>
		<button class="ss-toolbar-mode-btn active" data-mode="clip" title="Clip timing (\`)">
			<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
				<circle cx="8" cy="8" r="6"/>
				<path d="M8 5v3l2 2"/>
			</svg>
		</button>
		<button class="ss-toolbar-mode-btn" data-mode="generate" title="Generate (\`)">
			<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
				<path d="M8 2.5l1.3 3.2 3.2 1.3-3.2 1.3L8 11.5 6.7 8.3 3.5 7l3.2-1.3z"/>
			</svg>
		</button>
		<span class="ss-toolbar-mode-indicator"></span>
	</div>`;

/** Preset font sizes used by text toolbars */
export const FONT_SIZES = [6, 8, 10, 12, 14, 16, 18, 21, 24, 28, 32, 36, 42, 48, 56, 64, 72, 96, 128];

/** Built-in font families */
export const BUILT_IN_FONTS = [
	"Arapey",
	"Clear Sans",
	"Didact Gothic",
	"Montserrat",
	"MovLette",
	"Open Sans",
	"Permanent Marker",
	"Roboto",
	"Sue Ellen Francisco",
	"Work Sans"
];

/** Shared SVG icon paths for toolbars */
export const TOOLBAR_ICONS = {
	alignLeft: `<path d="M3 5h12v2H3V5zm0 4h18v2H3V9zm0 4h12v2H3v-2zm0 4h18v2H3v-2z"/>`,
	alignCenter: `<path d="M3 5h18v2H3V5zm3 4h12v2H6V9zm-3 4h18v2H3v-2zm3 4h12v2H6v-2z"/>`,
	alignRight: `<path d="M9 5h12v2H9V5zm-6 4h18v2H3V9zm6 4h12v2H9v-2zm-6 4h18v2H3v-2z"/>`,
	anchorTop: `<line x1="12" y1="5" x2="12" y2="19"/><polyline points="5 12 12 5 19 12"/>`,
	anchorMiddle: `<line x1="12" y1="5" x2="12" y2="19"/><polyline points="5 9 12 5 19 9"/><polyline points="5 15 12 19 19 15"/>`,
	anchorBottom: `<line x1="12" y1="5" x2="12" y2="19"/><polyline points="5 12 12 19 19 12"/>`,
	sizeUp: `<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>`,
	sizeDown: `<line x1="5" y1="12" x2="19" y2="12"/>`,
	spacing: `<path d="M17.952 15.75a.75.75 0 0 1 .535.238l2.147 2.146a1.255 1.255 0 0 1 0 1.77l-2.147 2.145a.75.75 0 0 1-1.06-1.06l1.22-1.22H5.352l1.22 1.22a.753.753 0 0 1 .019 1.078.752.752 0 0 1-1.08-.018l-2.146-2.146a1.255 1.255 0 0 1-.342-.64 1.253 1.253 0 0 1-.02-.225L3 19.018c0-.02.002-.041.004-.062a1.25 1.25 0 0 1 .09-.416 1.25 1.25 0 0 1 .27-.406l2.147-2.146a.751.751 0 0 1 1.279.53c0 .2-.08.39-.22.53l-1.22 1.22h13.298l-1.22-1.22a.752.752 0 0 1-.02-1.078.752.752 0 0 1 .544-.22ZM15.854 3c.725 0 1.313.588 1.313 1.313v1.31a.782.782 0 0 1-1.563 0v-.956a.104.104 0 0 0-.104-.104l-2.754.005.007 8.245c0 .252.206.457.459.457h.996a.782.782 0 0 1 0 1.563H9.736a.781.781 0 0 1 0-1.563h.996a.458.458 0 0 0 .458-.457l-.006-8.245-2.767-.005a.104.104 0 0 0-.104.104v.976a.781.781 0 0 1-1.563 0v-1.33C6.75 3.587 7.338 3 8.063 3h7.791Z"/>`,
	fontColor: `<path d="M4 20h16"/><path d="M12 4l6 12H6L12 4z" fill="currentColor"/>`,
	background: `<path d="M462.089,151.673h-88.967c2.115,10.658,2.743,21.353,1.806,31.918h85.05v247.93H212.051v-59.488l-11.615,11.609 c-5.921,5.733-12.882,10.113-20.304,13.591v36.4c0,16.423,13.363,29.79,29.791,29.79h252.166c16.425,0,29.79-13.367,29.79-29.79 V181.467C491.879,165.039,478.514,151.673,462.089,151.673z"/><path d="M333.156,201.627c-1.527-3.799-0.837-6.296,0.225-10.065c0.311-1.124,0.613-2.205,0.855-3.3 c3.189-14.43,1.178-31.357-5.57-46.378c-8.859-19.715-24.563-41.406-44.258-61.103c-32.759-32.773-67.686-52.324-93.457-52.324 c-9.418,0-16.406,2.624-21.658,6.136L9.937,192.753c-26.248,27.201,3.542,81.343,42.343,120.142 c32.738,32.738,67.667,52.289,93.419,52.289c13.563,0,22.081-5.506,26.943-10.192l109.896-109.863 c-0.998,3.653-1.478,6.683-1.478,9.243c0,20.097,16.359,36.459,36.475,36.459c20.115,0,36.494-16.362,36.494-36.459 C354.029,250.907,354.029,240.375,333.156,201.627z"/>`,
	stroke: `<rect x="5" y="5" width="14" height="14" rx="2"/>`,
	edit: `<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>`,
	chevron: `<path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/>`,
	transition: `<path d="M12 3v18"/><path d="M5 12H2l3-3 3 3H5"/><path d="M19 12h3l-3 3-3-3h3"/>`,
	effect: `<circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M1 12h4M19 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>`,
	trash: `<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>`,
	scissors: `<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>`,
	undo: `<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>`,
	redo: `<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>`,
	trimStart: `<path d="M5 4v16"/><rect x="9" y="7" width="11" height="10" rx="1.5"/>`,
	trimEnd: `<path d="M19 4v16"/><rect x="4" y="7" width="11" height="10" rx="1.5"/>`,
	play: `<polygon points="7 4 20 12 7 20 7 4" fill="currentColor"/>`,
	pause: `<rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/>`,
	chevronUp: `<path d="m6 15 6-6 6 6"/>`,
	chevronDown: `<path d="m6 9 6 6 6-6"/>`,
	paste: `<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>`,
	more: `<circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/>`,
	close: `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`
};

export function iconButton(className: string, label: string, svg: string): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.className = className;
	button.setAttribute("aria-label", label);
	button.innerHTML = svg;
	return button;
}

/** @internal A style group with the control that moved written over it. The other controls show rounded or inherited values, so those only fill what the group lacks. */
export function withMoved<T extends object>(controls: T, group: unknown, moved?: keyof T): T {
	return { ...controls, ...(typeof group === "object" && group), ...(moved && { [moved]: controls[moved] }) };
}

/**
 * Abstract base class for toolbars providing shared lifecycle, popup management,
 * and UI helper methods.
 */
export abstract class BaseToolbar {
	protected container: HTMLDivElement | null = null;
	protected readonly edit: PluginEdit;
	protected selectedTrackIdx = -1;
	protected selectedClipIdx = -1;
	/** The clip shown, which its place no longer finds once it has moved */
	private shownClipId: string | null = null;
	protected clickOutsideHandler: ((e: MouseEvent) => void) | null = null;
	protected dragResult: ToolbarDragHandle | null = null;
	private deleteBtn: HTMLButtonElement | null = null;
	/** Plugins' sections, by the item that brings each */
	private readonly sectionMenus = new Map<object, { dropdown: HTMLElement; menu: HTMLElement }>();
	private stopCounting: Array<() => void> = [];
	private unsubPanelEdits: (() => void) | null = null;
	private pendingTextEdit: {
		clipId: string;
		type: string | undefined;
		text: string;
		apply: () => void;
		timer: ReturnType<typeof setTimeout>;
	} | null = null;

	constructor(protected readonly context: PluginContext) {
		this.edit = context.edit;
	}

	/**
	 * Append a trash button to the right end of the toolbar.
	 */
	protected appendDeleteButton(): void {
		if (!this.container) return;
		this.buildDeleteButton();
		this.ensureClipCountSubscription();
		this.refreshDeleteState();
	}

	private buildDeleteButton(): void {
		if (!this.container) return;

		this.container.querySelector(".ss-toolbar-delete-wrap")?.remove();

		const wrapper = document.createElement("div");
		wrapper.className = "ss-toolbar-delete-wrap";

		const divider = document.createElement("div");
		divider.className = "ss-toolbar-delete-divider";

		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "ss-toolbar-delete-btn";
		btn.dataset["action"] = "delete-clip";
		btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${TOOLBAR_ICONS.trash}</svg>`;

		btn.addEventListener("click", e => {
			e.stopPropagation();
			const deleting = this.deleting();
			if (!deleting) return;
			this.context.unstable_actions.run("clip.delete", deleting).catch(err => {
				console.warn("[shotstack-studio:base-toolbar] deleteClip failed", err);
			});
		});

		wrapper.appendChild(divider);
		wrapper.appendChild(btn);
		this.deleteBtn = btn;
		this.container.appendChild(wrapper);
	}

	/**
	 * Subscribe to clip-inventory events exactly once per toolbar instance.
	 */
	private ensureClipCountSubscription(): void {
		if (this.stopCounting.length) return;
		this.stopCounting = ([EditEvent.ClipAdded, EditEvent.ClipDeleted, EditEvent.ClipRestored] as const).map(name =>
			this.context.on(name, () => this.refreshDeleteState())
		);
	}

	private deleting(): { clipId: string } | null {
		const clipId = this.getSelectedClipId();
		return clipId ? { clipId } : null;
	}

	/**
	 * Sync the trash button's disabled state with whether the selected clip is
	 * actually deletable.
	 */
	protected refreshDeleteState(): void {
		if (!this.deleteBtn) return;
		const deleting = this.deleting();
		const reason = deleting ? this.context.unstable_actions.can("clip.delete", deleting) : "No clip is selected";
		this.deleteBtn.disabled = typeof reason === "string";
		this.deleteBtn.title = typeof reason === "string" ? reason : "Delete (Del)";
	}

	/** @internal Plugins' sections in order before the delete button, each a button whose menu the caller fills. Returns their menus. */
	setSections(sections: ReadonlyArray<Pick<AreaTool, "id" | "label" | "icon">>): HTMLElement[] {
		this.sectionMenus.forEach(({ dropdown }, item) => {
			if (sections.some(section => section === item)) return;
			dropdown.remove();
			this.sectionMenus.delete(item);
		});
		const parts = sections.map(section => this.sectionMenus.get(section) ?? this.createSection(section));
		let next = this.container?.querySelector(".ss-toolbar-delete-wrap") ?? null;
		[...parts].reverse().forEach(({ dropdown }) => {
			if (!dropdown.isConnected || dropdown.nextElementSibling !== next) this.container?.insertBefore(dropdown, next);
			next = dropdown;
		});
		return parts.map(({ menu }) => menu);
	}

	private createSection(section: Pick<AreaTool, "id" | "label" | "icon">): { dropdown: HTMLElement; menu: HTMLElement } {
		const dropdown = document.createElement("div");
		dropdown.className = "ss-toolbar-dropdown";
		const button = iconButton("ss-toolbar-btn", section.label, section.icon);
		button.dataset["section"] = section.id;
		button.dataset["tooltip"] = section.label;
		const menu = document.createElement("div");
		menu.className = "ss-toolbar-popup";
		button.addEventListener("click", event => {
			event.stopPropagation();
			this.togglePopup(menu);
		});
		dropdown.append(button, menu);
		const parts = { dropdown, menu };
		this.sectionMenus.set(section, parts);
		return parts;
	}

	/**
	 * Add a drag handle to the toolbar container and enable free-form dragging.
	 */
	protected enableDrag(): void {
		if (!this.container) return;

		this.dragResult = makeToolbarDraggable({
			container: this.container,
			handleClassName: "ss-toolbar-drag-handle ss-toolbar-drag-handle--dark",
			handleOrientation: "vertical",
			onReset: () => {
				// The stylesheet places it, on the edge a kit chose
				if (this.container) Object.assign(this.container.style, { left: "", top: "", transform: "" });
			}
		});
	}

	/**
	 * Mount the toolbar to a parent element.
	 * Subclasses must implement to build their specific HTML structure.
	 */
	abstract mount(parent: HTMLElement): void;

	/** @internal */
	getContainer(): HTMLElement | null {
		return this.container;
	}

	/** Resolve the stable clipId for the currently selected clip. */
	getSelectedClipId(): string | null {
		return this.context.unstable_getClipId(this.selectedTrackIdx, this.selectedClipIdx);
	}

	protected getSelectedClip(): ResolvedClip | null {
		return clipAt(this.context, this.selectedTrackIdx, this.selectedClipIdx);
	}

	/** The selected clip with its document values, such as "auto" timing */
	protected getSelectedDocumentClip(): Clip | null {
		const clipId = this.getSelectedClipId();
		return clipId ? this.context.edit.getClipById(clipId) : null;
	}

	/** The selected clip as the edit has it written, placeholders included */
	protected getWrittenClip(): Clip | null {
		const clipId = this.getSelectedClipId();
		return clipId ? this.context.unstable_getTemplateClip(clipId) : null;
	}

	/** A text property of the selected clip's asset as the edit has it written, which keeps its placeholders. Text typed in the bar and still waiting is newer. */
	protected getWrittenText(property: string): string {
		const pending = this.pendingTextEdit;
		if (pending && pending.clipId === this.getSelectedClipId()) return pending.text;
		const asset = this.getWrittenClip()?.asset;
		const text: unknown = asset && Reflect.get(asset, property);
		return typeof text === "string" ? text : "";
	}

	/** Changes the selected clip. The updates can hold whole groups of what it shows: what they leave alone keeps its placeholders. */
	protected async applyClipUpdate(updates: Record<string, unknown>): Promise<void> {
		if (this.selectedTrackIdx < 0 || this.selectedClipIdx < 0) return;
		try {
			await this.edit.updateClip(
				this.selectedTrackIdx,
				this.selectedClipIdx,
				keepPlaceholders(updates, this.getSelectedClip(), this.getWrittenClip())
			);
		} catch (error) {
			console.error("The clip wasn't changed:", error);
		}
	}

	/**
	 * Show the toolbar for a specific clip.
	 * Subclasses can override to add custom behavior.
	 */
	show(trackIndex: number, clipIndex: number): void {
		const shown = this.shownClipId;
		const focused = document.activeElement;
		this.moveTo(trackIndex, clipIndex);
		// The same clip in a new place, and a field being typed in keeps what it holds
		if (shown && shown === this.shownClipId && isEditable(focused) && this.container?.contains(focused)) return;
		this.syncState();
		this.refreshDeleteState();
		if (this.container) {
			this.container.classList.add("visible");
			this.container.style.display = ""; // Clear inline style, let CSS control
		}
	}

	/** @internal The clip shown has a new place. Its values are the same, so what is typed for it stays. */
	moveTo(trackIndex: number, clipIndex: number): void {
		this.selectedTrackIdx = trackIndex;
		this.selectedClipIdx = clipIndex;
		this.shownClipId = this.getSelectedClipId();
	}

	/**
	 * Hide the toolbar.
	 */
	hide(): void {
		if (this.container) {
			this.container.classList.remove("visible");
			this.container.style.display = ""; // Clear inline style, let CSS control
		}
		this.closeAllPopups();
		this.selectedTrackIdx = -1;
		this.selectedClipIdx = -1;
		this.shownClipId = null;
	}

	/** @internal Removes another tool's `data-tool` sections at any depth, then each top-level child left holding none of this tool's. */
	keepTool(tool: PropertiesTool): void {
		const own = `[data-tool="${tool}"]`;
		this.container?.querySelectorAll(`[data-tool]:not(${own})`).forEach(section => section.remove());
		[...(this.container?.children ?? [])].forEach(child => {
			if (!child.matches(own) && !child.querySelector(own)) child.remove();
		});
	}

	/**
	 * Dispose the toolbar and clean up resources.
	 * Subclasses should call super.dispose() and then null their own references.
	 */
	dispose(): void {
		this.flushTextEdit();
		this.dragResult?.dispose();
		this.dragResult = null;

		if (this.clickOutsideHandler) {
			document.removeEventListener("click", this.clickOutsideHandler);
			this.clickOutsideHandler = null;
		}

		this.stopCounting.forEach(stop => stop());
		this.stopCounting = [];
		this.deleteBtn = null;
		this.sectionMenus.clear();
		this.unsubPanelEdits?.();
		this.unsubPanelEdits = null;

		this.container?.remove();
		this.container = null;
	}

	/** @internal The properties panel, or a kit's card, lays every popup open as a section, so there is nothing to toggle. */
	protected get inPanel(): boolean {
		return Boolean(this.container?.closest(".ss-tool"));
	}

	/**
	 * @internal In the panel a popup's trigger, the button just before it, only labels its open section,
	 * so it leaves the Tab order and the accessibility tree; a locked one stays readable for its title's reason.
	 * The section becomes a group named by the trigger's aria-label, data-tooltip or title, never its text, which may be a value.
	 */
	protected syncSectionLabels(): void {
		const { inPanel } = this;
		const set = (el: Element, name: string, value: string | false): void => (value ? el.setAttribute(name, value) : el.removeAttribute(name));
		for (const popup of this.getPopupList()) {
			const label = popup?.previousElementSibling;
			if (popup && label instanceof HTMLButtonElement) {
				set(label, "tabindex", inPanel && "-1");
				set(label, "aria-hidden", inPanel && !label.disabled && "true");
				set(popup, "role", inPanel && "group");
				// A media trigger's title can carry a lock or blocker reason, so it names a section only when nothing else does
				set(popup, "aria-label", inPanel && (label.getAttribute("aria-label") || label.dataset["tooltip"] || label.title));
			}
		}
	}

	/**
	 * @internal The panel lays every section open, so they follow the clip as an undo, the canvas or the host changes it.
	 * On an undo or redo any bar drops text still waiting to apply, which would land after it as a new edit and clear the redo.
	 */
	protected followEditsInPanel(refresh: (historyStep: boolean) => void): void {
		this.unsubPanelEdits = this.context.on(EditEvent.EditChanged, ({ source }) => {
			const historyStep = /^(undo|redo):/.test(source);
			const dropped = historyStep && this.pendingTextEdit !== null;
			if (historyStep) this.cancelTextEdit();
			if (!(this.inPanel || dropped) || this.selectedTrackIdx < 0) return;
			// An undo or redo asks for its change, so it reaches even the field being typed in; any other edit, the bar's own echo included, leaves that field as typed
			const focused = document.activeElement;
			if (historyStep || !isEditable(focused) || !this.container?.contains(focused)) refresh(historyStep);
		});
	}

	/**
	 * @internal Typed text goes to the clip it was typed for once typing pauses, whatever is selected by then. It goes at once
	 * when the bar is disposed or leaves the canvas, so the last characters survive a host tearing down mid-word.
	 */
	protected debounceTextEdit(text: string, apply: (clipId: string) => void, delayMs: number): void {
		this.takeOverTextEdit();
		const clipId = this.getSelectedClipId();
		if (!clipId) return;
		const type = this.getSelectedClip()?.asset.type;
		this.pendingTextEdit = { clipId, type, text, apply: () => apply(clipId), timer: setTimeout(() => this.flushTextEdit(), delayMs) };
	}

	/** @internal Makes way for what the field holds: text still waiting for the clip shown is dropped, and another clip's lands. */
	protected takeOverTextEdit(): void {
		if (this.pendingTextEdit?.clipId === this.getSelectedClipId()) this.cancelTextEdit();
		else this.flushTextEdit();
	}

	/** @internal Applies typed text still waiting */
	flushTextEdit(): void {
		const pending = this.pendingTextEdit;
		this.cancelTextEdit();
		// A deleted clip has no use for its text, and generating leaves another type of clip, which doesn't take it
		const clip = pending && this.context.unstable_getResolvedClip(pending.clipId);
		if (clip && clip.asset.type === pending.type) pending.apply();
	}

	/** @internal Runs an action. A field has no place to say why it refused, so the console does. Returns false when it refused, but not for a transaction hook's later veto, which nothing reports. `settled` runs once the action is over, whatever came of it. */
	protected send(action: string, payload: unknown, settled?: () => void): boolean {
		const { unstable_actions: actions } = this.context;
		const report = (error: unknown): void => console.error("[toolbar]", error);
		const reason = actions.can(action, payload);
		if (reason === undefined) {
			actions
				.attempt(action, payload)
				.catch(report)
				.then(() => settled?.());
		} else {
			report(new Error(reason));
			settled?.();
		}
		return reason === undefined;
	}

	/** @internal Drops typed text still waiting, as an undo or redo does: applied after one, it would clear the redo. */
	protected cancelTextEdit(): void {
		if (this.pendingTextEdit) clearTimeout(this.pendingTextEdit.timer);
		this.pendingTextEdit = null;
	}

	/** @internal In the panel the trigger showing a list's value is hidden from a screen reader, so the list tells it which item is current. */
	protected markCurrent(item: Element, current: boolean): void {
		if (current && this.inPanel) item.setAttribute("aria-current", "true");
		else item.removeAttribute("aria-current");
	}

	/**
	 * Check if a popup is currently visible (handles both CSS class and inline style patterns).
	 */
	protected isPopupOpen(popup: HTMLElement | null): boolean {
		if (!popup) return false;
		return popup.classList.contains("visible") || popup.style.display === "block";
	}

	/**
	 * Toggle a popup's visibility, closing all others first.
	 * Uses CSS class-based visibility. Optional callback fires when popup opens.
	 */
	protected togglePopup(popup: HTMLElement | null, onOpen?: () => void): void {
		if (this.inPanel) return;
		const isOpen = this.isPopupOpen(popup);

		this.closeAllPopups();

		if (!isOpen && popup) {
			popup.classList.add("visible");
			popup.style.display = ""; // eslint-disable-line no-param-reassign -- Clear inline style, let CSS control
			onOpen?.();
		}
	}

	/**
	 * Close all popups.
	 * Uses CSS class-based visibility.
	 */
	protected closeAllPopups(): void {
		if (this.inPanel) return;
		for (const popup of [...this.getPopupList(), ...Array.from(this.sectionMenus.values(), ({ menu }) => menu)]) {
			if (popup) {
				popup.classList.remove("visible");
				popup.style.display = ""; // Clear inline style, let CSS control
			}
		}
	}

	/**
	 * Set up a document click handler to close popups when clicking outside.
	 */
	protected setupOutsideClickHandler(): void {
		this.clickOutsideHandler = (e: MouseEvent) => {
			const target = e.target as HTMLElement | null;
			if (!target) return;
			if (this.container?.contains(target)) return;
			if (target.tagName === "CANVAS") return;
			this.closeAllPopups();
		};
		document.addEventListener("click", this.clickOutsideHandler);
	}

	/**
	 * Create a slider input handler with value display update.
	 */
	protected createSliderHandler(
		slider: HTMLInputElement | null,
		valueDisplay: HTMLSpanElement | null,
		callback: (value: number) => void,
		formatter: (value: number) => string = String
	): void {
		slider?.addEventListener("input", e => {
			const val = parseFloat((e.target as HTMLInputElement).value);
			if (valueDisplay) {
				Object.assign(valueDisplay, { textContent: formatter(val) });
			}
			callback(val);
		});
	}

	/**
	 * Set active state on a button element.
	 */
	protected setButtonActive(btn: HTMLElement | null, active: boolean): void {
		btn?.classList.toggle("active", active);
	}

	/**
	 * Sync UI state with current clip configuration.
	 * Subclasses must implement.
	 */
	protected abstract syncState(): void;

	/**
	 * Get the list of popup elements for popup management.
	 * Subclasses must implement.
	 */
	protected abstract getPopupList(): (HTMLElement | null)[];
}
