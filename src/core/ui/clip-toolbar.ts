import type { TimingUpdateParams } from "@core/commands/update-clip-timing-command";
import { lockReason } from "@core/edit-actions";
import { EditEvent } from "@core/events/edit-events";
import { type Milliseconds, type Seconds, sec, toMs, toSec } from "@core/timing/types";
import { injectShotstackStyles } from "@styles/inject";

import { BaseToolbar, MODE_TOGGLE } from "./base-toolbar";
import { TimingControl } from "./composites/TimingControl";
import { TransformFields } from "./composites/TransformFields";

const toSeconds = <T extends string>(value: Milliseconds | T | undefined): Seconds | T | undefined =>
	typeof value === "number" ? toSec(value) : value;

/**
 * Toolbar for clip-level properties (timing, position, scale, rotation).
 * Shows compact timing controls for start and length with:
 * - Click-to-cycle mode badges
 * - Scrubbable time values (drag to adjust)
 * - Keyboard increment/decrement (arrow keys)
 */
export class ClipToolbar extends BaseToolbar {
	// Timing controls
	private startControl: TimingControl | null = null;
	private lengthControl: TimingControl | null = null;
	private transformFields: TransformFields | null = null;
	private editChangedListener: ((event: { source: string }) => void) | null = null;

	override mount(parent: HTMLElement): void {
		injectShotstackStyles();

		this.container = document.createElement("div");
		this.container.className = "ss-clip-toolbar";

		this.container.innerHTML = `
			${MODE_TOGGLE}
			<div class="ss-toolbar-mode-divider"></div>

			<div class="ss-clip-toolbar-section" data-tool="timing" data-start-mount></div>
			<div class="ss-clip-toolbar-section" data-tool="timing" data-length-mount></div>
			<div class="ss-clip-toolbar-section ss-clip-toolbar-transform" data-tool="position" data-transform-mount></div>
		`;

		parent.insertBefore(this.container, parent.firstChild);

		this.mountComponents();
		this.setupOutsideClickHandler();
		this.setupEventListeners();
		this.enableDrag();
		this.appendDeleteButton();
	}

	private setupEventListeners(): void {
		this.editChangedListener = ({ source }) => {
			if (this.selectedTrackIdx >= 0 && this.selectedClipIdx >= 0) {
				this.syncState();
				// The panel keeps a field focused through its Undo and Redo, and text left in it would land after them as a new edit
				if (this.inPanel && /^(undo|redo):/.test(source)) this.transformFields?.dropTyped();
			}
		};
		this.edit.events.on(EditEvent.EditChanged, this.editChangedListener);
	}

	private mountComponents(): void {
		// Mount start timing control
		const startMount = this.container?.querySelector("[data-start-mount]");
		if (startMount) {
			this.startControl = new TimingControl("start");
			// Only the changed field is sent: the other control can hold a stand-in (an alias reference reads as zero).
			this.startControl.onChange(() => this.applyTimingUpdate({ start: toSeconds(this.startControl?.getStartValue()) }));
			this.startControl.mount(startMount as HTMLElement);
		}

		// Mount length timing control
		const lengthMount = this.container?.querySelector("[data-length-mount]");
		if (lengthMount) {
			this.lengthControl = new TimingControl("length");
			this.lengthControl.onChange(() => this.applyTimingUpdate({ length: toSeconds(this.lengthControl?.getLengthValue()) }));
			this.lengthControl.mount(lengthMount as HTMLElement);
		}

		const transformMount = this.container?.querySelector("[data-transform-mount]");
		if (transformMount) {
			this.transformFields = new TransformFields(this.edit, this.context);
			this.transformFields.mount(transformMount as HTMLElement);
		}
	}

	private applyTimingUpdate(params: TimingUpdateParams): void {
		const clipId = this.getSelectedClipId();
		if (!clipId) return;
		// The control shows what was asked for, and a plugin can refuse it or drop it, at once or after a wait
		this.send("clip.timing", { clipId, ...params }, () => {
			if (this.getSelectedClipId() !== clipId) return;
			if ("start" in params) this.startControl?.putBack(this.timing("start"));
			else this.lengthControl?.putBack(this.timing("length"));
		});
	}

	/** The selected clip's own value. One bound to a merge field is a placeholder in the document, so the resolved clip has its number. */
	private timing(path: "start" | "length"): number | "auto" | "end" {
		const clipId = this.getSelectedClipId();
		const bound = clipId !== null && this.context.unstable_mergeFields.forProperty(clipId, path) !== null;
		const clip = (bound && this.context.unstable_getResolvedClip(clipId)) || this.getSelectedDocumentClip();
		const value = clip?.[path] as number | "auto" | "end";
		return typeof value === "number" ? toMs(sec(value)) : value;
	}

	protected override syncState(): void {
		if (!this.getSelectedDocumentClip()) return;
		const clipId = this.getSelectedClipId();
		this.startControl?.setFromClip(this.timing("start"));
		this.lengthControl?.setFromClip(this.timing("length"));

		this.startControl?.setLocked(clipId ? lockReason(this.context.unstable_actions, clipId, "start") : null);
		this.lengthControl?.setLocked(clipId ? lockReason(this.context.unstable_actions, clipId, "length") : null);

		if (clipId) this.transformFields?.show(clipId);
	}

	protected override getPopupList(): (HTMLElement | null)[] {
		return [];
	}

	override dispose(): void {
		if (this.editChangedListener) {
			this.edit.events.off(EditEvent.EditChanged, this.editChangedListener);
			this.editChangedListener = null;
		}

		this.startControl?.dispose();
		this.lengthControl?.dispose();
		this.transformFields?.dispose();

		super.dispose();

		this.startControl = null;
		this.lengthControl = null;
		this.transformFields = null;
	}
}
