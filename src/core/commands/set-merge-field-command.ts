import { type MergeFieldBinding, holdsBinding } from "@core/edit-document";
import { EditEvent } from "@core/events/edit-events";
import type { MergeField } from "@core/merge/types";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import type { Clip } from "@schemas";

import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess } from "./types";

const isGroup = (value: unknown): boolean => typeof value === "object" && value !== null;

/**
 * Command to apply or remove a merge field on a clip property.
 *
 * Supports both asset-level paths (e.g. "asset.font.color") and
 * clip-level paths (e.g. "opacity", "scale").
 */
export class SetMergeFieldCommand implements EditCommand {
	readonly name = "setMergeField";

	private storedNewValue: string;
	private storedPreviousBinding: MergeFieldBinding | undefined;
	/** What the clip held where the placeholder went: at the property, or at the first group above it the clip lacked */
	private replaced?: { path: string; value: unknown };
	private removedField: MergeField | undefined;
	private addedField = false;

	constructor(
		private clipId: string,
		private propertyPath: string,
		private fieldName: string | null,
		private previousFieldName: string | null,
		newValue: string
	) {
		this.storedNewValue = newValue;
	}

	/**
	 * Write a value to the document clip at this command's property path.
	 * When storing what the document held (raw=true), the value is written as-is.
	 * When storing a resolved value (raw=false), it is coerced to match
	 * the existing property's type (e.g. string "5" → number 5).
	 */
	private updateDocumentClip(context: CommandContext, value: unknown, raw: boolean): void {
		const document = context.getDocument();
		if (!document) return;
		const lookup = document.getClipById(this.clipId);
		if (!lookup) return;
		const clip = lookup.clip as Record<string, unknown>;
		if (raw) {
			setNestedValue(clip, this.propertyPath, value);
		} else {
			const trimmed = typeof value === "string" ? value.trim() : "";
			const num = trimmed.length > 0 ? Number(value) : NaN;
			setNestedValue(clip, this.propertyPath, Number.isFinite(num) ? num : value);
		}
	}

	private holding(clip: Clip): { path: string; value: unknown } {
		const keys = this.propertyPath.split(".");
		const paths = keys.map((_, at) => keys.slice(0, at + 1).join("."));
		const path = paths.find(group => !isGroup(getNestedValue(clip, group))) ?? this.propertyPath;
		return { path, value: structuredClone(getNestedValue(clip, path)) };
	}

	private putBack(clip: Clip, { path, value }: { path: string; value: unknown }): void {
		setNestedValue(clip, path, structuredClone(value));
		if (value !== undefined) return;
		const at = path.lastIndexOf(".");
		Reflect.deleteProperty(at < 0 ? clip : (getNestedValue(clip, path.slice(0, at)) as object), path.slice(at + 1));
	}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("SetMergeFieldCommand.execute: context is required");

		const mergeFields = context.getMergeFields();

		// Save previous binding for undo (from document - source of truth)
		this.storedPreviousBinding = context.getClipBinding(this.clipId, this.propertyPath);
		const found = context.getDocument()?.getClipById(this.clipId);
		this.replaced = found ? this.holding(found.clip) : undefined;

		// 1. Update bindings (document = source of truth)
		if (this.fieldName) {
			const binding: MergeFieldBinding = {
				placeholder: mergeFields.createTemplate(this.fieldName),
				resolvedValue: this.storedNewValue
			};
			context.setClipBinding(this.clipId, this.propertyPath, binding);
		} else {
			// Removing merge field
			context.removeClipBinding(this.clipId, this.propertyPath);
		}

		// 2. Register/update merge field
		if (this.fieldName) {
			this.addedField = !mergeFields.get(this.fieldName);
			mergeFields.register({ name: this.fieldName, defaultValue: this.storedNewValue });
		} else if (this.previousFieldName && !this.isBound(context, this.previousFieldName)) {
			this.removedField = mergeFields.get(this.previousFieldName);
			mergeFields.remove(this.previousFieldName);
		}

		// 3. Update document with placeholder (not resolved value)
		// This matches how templates are loaded - placeholders stored in document, resolved at runtime
		if (this.fieldName) {
			const placeholder = mergeFields.createTemplate(this.fieldName);
			this.updateDocumentClip(context, placeholder, true);
		} else {
			// No merge field - store resolved value with type coercion
			this.updateDocumentClip(context, this.storedNewValue, false);
		}

		// 4. Resolve → Reconciler handles player updates (reloadAsset, reconfigure, draw)
		context.resolve();

		// 5. Emit canonical merge field event
		context.emitEvent(EditEvent.MergeFieldChanged, { fields: mergeFields.getAll() });

		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("SetMergeFieldCommand.undo: context is required");

		const mergeFields = context.getMergeFields();

		// 1. Restore previous binding (document = source of truth)
		if (this.storedPreviousBinding) {
			context.setClipBinding(this.clipId, this.propertyPath, this.storedPreviousBinding);
		} else {
			context.removeClipBinding(this.clipId, this.propertyPath);
		}

		// 2. Re-register previous field
		if (this.addedField && this.fieldName) mergeFields.remove(this.fieldName);
		if (this.removedField) {
			mergeFields.register(this.removedField);
		}

		// 3. Restore document with previous value
		// The placeholder goes back where the property still followed its field, whose value can have changed since
		const binding = this.storedPreviousBinding;
		if (binding && holdsBinding(this.replaced?.value, binding)) {
			this.updateDocumentClip(context, binding.placeholder, true);
		} else if (this.replaced) {
			const found = context.getDocument()?.getClipById(this.clipId);
			if (found) this.putBack(found.clip, this.replaced);
		}

		// 4. Resolve → Reconciler handles player updates
		context.resolve();

		// 5. Emit canonical merge field event
		context.emitEvent(EditEvent.MergeFieldChanged, { fields: mergeFields.getAll() });

		return CommandSuccess();
	}

	private isBound(context: CommandContext, fieldName: string): boolean {
		const document = context.getDocument();
		return document ? context.getMergeFields().bindingsOf(document, fieldName).length > 0 : false;
	}

	dispose(): void {
		this.storedPreviousBinding = undefined;
	}
}
