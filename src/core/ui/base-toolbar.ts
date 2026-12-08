import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { canContinueFrom, continuationModel } from "@core/generation/continue-clip";
import type { ResolvedClip } from "@schemas";

import { makeToolbarDraggable, type ToolbarDragHandle } from "./toolbar-drag";

/** Default top offset for CSS-centered top toolbars */
const DEFAULT_TOP_OFFSET = "12px";

export const DELETE_DISABLED_REASON = "Can't delete the only clip on the timeline";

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
	continue: `<path d="M5 12h12"/><polyline points="13 6 19 12 13 18"/>`,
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
	more: `<circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/>`
};

/**
 * Abstract base class for toolbars providing shared lifecycle, popup management,
 * and UI helper methods.
 */
export abstract class BaseToolbar {
	protected container: HTMLDivElement | null = null;
	protected edit: Edit;
	protected selectedTrackIdx = -1;
	protected selectedClipIdx = -1;
	protected clickOutsideHandler: ((e: MouseEvent) => void) | null = null;
	protected dragResult: ToolbarDragHandle | null = null;
	private deleteBtn: HTMLButtonElement | null = null;
	private continueBtn: HTMLButtonElement | null = null;
	private clipCountListener: (() => void) | null = null;
	private continueListener: (() => void) | null = null;

	constructor(edit: Edit) {
		this.edit = edit;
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

	// Sits in the right-aligned delete group, before the divider.
	protected appendContinueButton(): void {
		if (!this.container) return;
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "ss-toolbar-continue-btn";
		btn.dataset["action"] = "continue-clip";
		btn.title = "Continue with a generated video";
		btn.setAttribute("aria-label", btn.title);
		btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${TOOLBAR_ICONS.continue}</svg>`;
		btn.addEventListener("click", e => {
			e.stopPropagation();
			const clipId = this.getSelectedClipId();
			if (!clipId) return;
			this.edit.continueFromClip(clipId).catch(err => {
				console.warn("[shotstack-studio:base-toolbar] continueFromClip failed", err);
			});
		});
		const group = this.container.querySelector(".ss-toolbar-delete-wrap");
		if (group) group.insertBefore(btn, group.firstChild);
		else this.container.appendChild(btn);
		this.continueBtn = btn;
		// A generation can land on the selected clip while the toolbar is open.
		if (!this.continueListener) {
			this.continueListener = () => this.refreshContinueState();
			this.edit.events.on(EditEvent.EditChanged, this.continueListener);
		}
		this.refreshContinueState();
	}

	protected refreshContinueState(): void {
		if (!this.continueBtn) return;
		const clip = this.selectedTrackIdx >= 0 ? this.edit.getResolvedClip(this.selectedTrackIdx, this.selectedClipIdx) : null;
		this.continueBtn.hidden = !(canContinueFrom(clip) && continuationModel(this.edit.getGenerationModels("video")));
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
			if (this.selectedTrackIdx < 0 || this.selectedClipIdx < 0) return;
			if (!this.edit.canDeleteClip(this.selectedTrackIdx, this.selectedClipIdx)) return;
			this.edit.deleteClip(this.selectedTrackIdx, this.selectedClipIdx).catch(err => {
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
		if (this.clipCountListener) return;
		this.clipCountListener = () => this.refreshDeleteState();
		this.edit.events.on(EditEvent.ClipAdded, this.clipCountListener);
		this.edit.events.on(EditEvent.ClipDeleted, this.clipCountListener);
		this.edit.events.on(EditEvent.ClipRestored, this.clipCountListener);
	}

	/**
	 * Sync the trash button's disabled state with whether the selected clip is
	 * actually deletable.
	 */
	protected refreshDeleteState(): void {
		if (!this.deleteBtn) return;
		const hasSelection = this.selectedTrackIdx >= 0 && this.selectedClipIdx >= 0;
		const deletable = hasSelection && this.edit.canDeleteClip(this.selectedTrackIdx, this.selectedClipIdx);
		this.deleteBtn.disabled = !deletable;
		this.deleteBtn.title = deletable ? "Delete (Del)" : DELETE_DISABLED_REASON;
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
				if (!this.container) return;
				// Restore CSS centering
				this.container.style.left = "50%";
				this.container.style.top = DEFAULT_TOP_OFFSET;
				this.container.style.transform = "translateX(-50%)";
			}
		});
	}

	/**
	 * Mount the toolbar to a parent element.
	 * Subclasses must implement to build their specific HTML structure.
	 */
	abstract mount(parent: HTMLElement): void;

	/** Resolve the stable clipId for the currently selected clip. */
	getSelectedClipId(): string | null {
		return this.edit.getClipId(this.selectedTrackIdx, this.selectedClipIdx);
	}

	/**
	 * Show the toolbar for a specific clip.
	 * Subclasses can override to add custom behavior.
	 */
	show(trackIndex: number, clipIndex: number): void {
		this.selectedTrackIdx = trackIndex;
		this.selectedClipIdx = clipIndex;
		this.syncState();
		this.refreshDeleteState();
		this.refreshContinueState();
		if (this.container) {
			this.container.classList.add("visible");
			this.container.style.display = ""; // Clear inline style, let CSS control
		}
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
	}

	/**
	 * Dispose the toolbar and clean up resources.
	 * Subclasses should call super.dispose() and then null their own references.
	 */
	dispose(): void {
		this.dragResult?.dispose();
		this.dragResult = null;

		if (this.clickOutsideHandler) {
			document.removeEventListener("click", this.clickOutsideHandler);
			this.clickOutsideHandler = null;
		}

		if (this.clipCountListener) {
			this.edit.events.off(EditEvent.ClipAdded, this.clipCountListener);
			this.edit.events.off(EditEvent.ClipDeleted, this.clipCountListener);
			this.edit.events.off(EditEvent.ClipRestored, this.clipCountListener);
			this.clipCountListener = null;
		}
		if (this.continueListener) {
			this.edit.events.off(EditEvent.EditChanged, this.continueListener);
			this.continueListener = null;
		}
		this.deleteBtn = null;
		this.continueBtn = null;

		this.container?.remove();
		this.container = null;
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
		for (const popup of this.getPopupList()) {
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
	 * Snapshot the selected clip for a history entry.
	 * Undo replays the snapshot into the document, so it holds document values —
	 * resolved ones would overwrite "auto"/"end" timing and merge field placeholders.
	 */
	protected captureClipState(): { clipId: string; clip: ResolvedClip } | null {
		const resolved = this.edit.getResolvedClip(this.selectedTrackIdx, this.selectedClipIdx);
		const clipId = this.edit.getClipId(this.selectedTrackIdx, this.selectedClipIdx);
		if (!resolved || !clipId) return null;
		const documentClip = this.edit.getDocumentClip(this.selectedTrackIdx, this.selectedClipIdx);
		const clip = documentClip ? ({ ...structuredClone(documentClip), id: resolved.id } as ResolvedClip) : structuredClone(resolved);
		return { clipId, clip };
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
