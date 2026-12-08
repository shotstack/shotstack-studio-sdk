import type { TimingUpdateParams } from "@core/commands/update-clip-timing-command";
import { EditEvent } from "@core/events/edit-events";
import type { MergeField } from "@core/merge/types";
import { getNestedValue } from "@core/shared/utils";
import { ShotstackEdit } from "@core/shotstack-edit";
import { type Milliseconds, type Seconds, sec, toMs, toSec } from "@core/timing/types";
import { injectShotstackStyles } from "@styles/inject";

import { BaseToolbar, MODE_TOGGLE } from "./base-toolbar";
import { TimingControl } from "./composites/TimingControl";
import { TransformFields } from "./composites/TransformFields";
import { ARRAY_VALUE_DISABLED_REASON } from "./merge-field-label-manager";
import { MergeFieldLabel } from "./primitives/MergeFieldLabel";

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
	private mergeFieldChangedListener: (() => void) | null = null;

	// Merge field labels
	private startMergeLabel: MergeFieldLabel | null = null;
	private lengthMergeLabel: MergeFieldLabel | null = null;
	private scaleMergeLabel: MergeFieldLabel | null = null;

	override mount(parent: HTMLElement): void {
		injectShotstackStyles();

		this.container = document.createElement("div");
		this.container.className = "ss-clip-toolbar";

		this.container.innerHTML = `
			${MODE_TOGGLE}
			<div class="ss-toolbar-mode-divider"></div>

			<div class="ss-clip-toolbar-section" data-start-mount></div>
			<div class="ss-clip-toolbar-section" data-length-mount></div>
			<div class="ss-clip-toolbar-section ss-clip-toolbar-transform" data-transform-mount></div>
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

		this.mergeFieldChangedListener = () => {
			if (this.selectedTrackIdx >= 0 && this.selectedClipIdx >= 0) {
				this.syncState();
			}
		};
		this.edit.events.on(EditEvent.MergeFieldChanged, this.mergeFieldChangedListener);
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
			this.transformFields = new TransformFields(this.edit);
			this.transformFields.mount(transformMount as HTMLElement);
		}

		if (this.getShotstackEdit()) {
			this.startMergeLabel = this.mountMergeLabel(this.startControl?.getMergeMountPoint(), "start", "START");
			this.lengthMergeLabel = this.mountMergeLabel(this.lengthControl?.getMergeMountPoint(), "length", "LENGTH");
			this.scaleMergeLabel = this.mountMergeLabel(this.transformFields?.getMergeMountPoint("scale"), "scale", "SCALE");
		}
	}

	private mountMergeLabel(mount: HTMLElement | null | undefined, propertyPath: string, namePrefix: string): MergeFieldLabel | null {
		if (!mount) return null;

		const label = new MergeFieldLabel({ label: "", propertyPath, namePrefix });
		label.mount(mount);
		this.wireBindCallback(label, propertyPath);
		this.wireClearCallback(label, propertyPath);
		return label;
	}

	private applyTimingUpdate(params: TimingUpdateParams): void {
		if (this.selectedTrackIdx < 0 || this.selectedClipIdx < 0) return;

		this.edit.updateClipTiming(this.selectedTrackIdx, this.selectedClipIdx, params);
	}

	/** Get the edit as ShotstackEdit if it has merge field capabilities. */
	private getShotstackEdit(): ShotstackEdit | null {
		if (this.edit && "mergeFields" in this.edit) {
			return this.edit as ShotstackEdit;
		}
		return null;
	}

	private wireBindCallback(label: MergeFieldLabel, propertyPath: string): void {
		label.onBind((nameOrPrefix: string) => {
			const shotstackEdit = this.getShotstackEdit();
			if (!shotstackEdit) return;

			const clipId = this.getSelectedClipId();
			if (!clipId) return;

			const existingField = shotstackEdit.mergeFields.get(nameOrPrefix);

			let fieldName: string;
			let value: string;

			if (existingField) {
				if (!shotstackEdit.isValueCompatibleWithClipProperty(clipId, propertyPath, existingField.defaultValue)) {
					return;
				}
				fieldName = existingField.name;
				value = existingField.defaultValue;
			} else {
				fieldName = shotstackEdit.mergeFields.generateUniqueName(nameOrPrefix);
				const resolvedClip = this.edit.getResolvedClipById(clipId);
				const currentValue = resolvedClip ? getNestedValue(resolvedClip, propertyPath) : null;
				// A clip renders an unset scale at 1; binding it at 0 would hide the clip.
				value = String(currentValue ?? (propertyPath === "scale" ? 1 : 0));
			}

			shotstackEdit.applyMergeField(clipId, propertyPath, fieldName, value).then(() => {
				this.syncState();
			});
		});
	}

	private wireClearCallback(label: MergeFieldLabel, propertyPath: string): void {
		label.onClear(() => {
			const shotstackEdit = this.getShotstackEdit();
			if (!shotstackEdit) return;

			const clipId = this.getSelectedClipId();
			if (!clipId) return;

			const boundFieldName = shotstackEdit.getMergeFieldForProperty(clipId, propertyPath);
			const field = boundFieldName ? shotstackEdit.mergeFields.get(boundFieldName) : null;
			const restoreValue = field?.defaultValue ?? "";

			shotstackEdit.removeMergeField(clipId, propertyPath, restoreValue).then(() => {
				this.syncState();
			});
		});
	}

	private syncMergeLabel(
		label: MergeFieldLabel | null,
		allFields: MergeField[],
		propertyPath: string,
		clipId: string,
		fieldName: string | null,
		shotstackEdit: ShotstackEdit
	): void {
		if (!label) return;

		const compatibleNames = new Set<string>();
		for (const field of allFields) {
			if (shotstackEdit.isValueCompatibleWithClipProperty(clipId, propertyPath, field.defaultValue)) {
				compatibleNames.add(field.name);
			}
		}

		label.setFields(allFields, compatibleNames);
		label.setState(fieldName !== null, fieldName ?? undefined);
	}

	protected override syncState(): void {
		const docClip = this.edit.getDocumentClip(this.selectedTrackIdx, this.selectedClipIdx);
		if (!docClip) return;

		// Check merge field bound state first — we need to know whether to read
		// from the document clip (raw template) or the resolved clip (placeholder values applied).
		const clipId = this.getSelectedClipId();
		const shotstackEdit = this.getShotstackEdit();

		const startFieldName = clipId && shotstackEdit ? shotstackEdit.getMergeFieldForProperty(clipId, "start") : null;
		const lengthFieldName = clipId && shotstackEdit ? shotstackEdit.getMergeFieldForProperty(clipId, "length") : null;
		const scaleFieldName = clipId && shotstackEdit ? shotstackEdit.getMergeFieldForProperty(clipId, "scale") : null;

		// When a property is merge-field-bound, the document clip holds the placeholder
		// string (e.g. "{{start}}") which isn't a valid timing value. Use the resolved
		// clip instead — it has the merge field's default value applied.
		const resolvedClip = clipId ? this.edit.getResolvedClipById(clipId) : null;

		const startIntent = startFieldName && resolvedClip ? (resolvedClip.start as number | "auto") : (docClip.start as number | "auto");
		const lengthIntent =
			lengthFieldName && resolvedClip ? (resolvedClip.length as number | "auto" | "end") : (docClip.length as number | "auto" | "end");

		this.startControl?.setFromClip(typeof startIntent === "number" ? toMs(sec(startIntent)) : startIntent);
		this.lengthControl?.setFromClip(typeof lengthIntent === "number" ? toMs(sec(lengthIntent)) : lengthIntent);

		// Update merge field bound state on timing controls and labels
		if (clipId && shotstackEdit) {
			this.startControl?.setMergeFieldBound(startFieldName);
			this.lengthControl?.setMergeFieldBound(lengthFieldName);

			// Sync MergeFieldLabel states (field list, compatibility, bound state)
			const allFields = shotstackEdit.mergeFields.getAll();
			this.syncMergeLabel(this.startMergeLabel, allFields, "start", clipId, startFieldName, shotstackEdit);
			this.syncMergeLabel(this.lengthMergeLabel, allFields, "length", clipId, lengthFieldName, shotstackEdit);
			this.syncMergeLabel(this.scaleMergeLabel, allFields, "scale", clipId, scaleFieldName, shotstackEdit);
			this.scaleMergeLabel?.setEnabled(!Array.isArray(resolvedClip?.scale), ARRAY_VALUE_DISABLED_REASON);
		} else {
			this.startControl?.setMergeFieldBound(null);
			this.lengthControl?.setMergeFieldBound(null);

			this.startMergeLabel?.setState(false);
			this.lengthMergeLabel?.setState(false);
			this.scaleMergeLabel?.setState(false);
		}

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
		if (this.mergeFieldChangedListener) {
			this.edit.events.off(EditEvent.MergeFieldChanged, this.mergeFieldChangedListener);
			this.mergeFieldChangedListener = null;
		}

		this.startMergeLabel?.dispose();
		this.lengthMergeLabel?.dispose();
		this.scaleMergeLabel?.dispose();
		this.startControl?.dispose();
		this.lengthControl?.dispose();
		this.transformFields?.dispose();

		super.dispose();

		this.startMergeLabel = null;
		this.lengthMergeLabel = null;
		this.scaleMergeLabel = null;
		this.startControl = null;
		this.lengthControl = null;
		this.transformFields = null;
	}
}
