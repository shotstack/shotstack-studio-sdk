import { type EditDocument, type MergeFieldBinding, holdsBinding } from "@core/edit-document";
import { EditEvent } from "@core/events/edit-events";
import { applyMergeFields } from "@core/merge/merge-fields";
import { typedMergeValue } from "@core/resolver";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import type { MergeField } from "@schemas";

import { type CommandContext, type CommandResult, CommandNoop, CommandSuccess, type EditCommand } from "./types";

/** Sets a merge field's value, adding the field when it's missing, or removes the field when the value is null: its clips keep the value they show */
export class SetMergeValueCommand implements EditCommand {
	readonly name = "setMergeValue";
	private previous: MergeField[] | undefined;
	private bindings: Array<[clipId: string, path: string, binding: MergeFieldBinding, before: unknown]> = [];
	private setsValue = false;

	constructor(
		private readonly fieldName: string,
		private readonly value: string | null
	) {}

	execute(context?: CommandContext): CommandResult {
		const document = context?.getDocument();
		if (!context || !document) throw new Error("SetMergeValueCommand.execute: context is required");
		const mergeFields = context.getMergeFields();
		const existing = mergeFields.get(this.fieldName);
		if (this.value === null && !existing) return CommandNoop(`No merge field "${this.fieldName}"`);

		this.previous = structuredClone(document.getMergeFields());
		this.bindings = [];
		this.setsValue = Boolean(existing) && this.value !== null;
		if (this.value === null) mergeFields.remove(this.fieldName);
		else mergeFields.register({ name: this.fieldName, defaultValue: this.value });

		if (existing) {
			for (const [clipId, path, binding] of mergeFields.bindingsOf(document, this.fieldName)) {
				const clip = document.getClipById(clipId)?.clip;
				const before = getNestedValue(clip, path);
				this.bindings.push([clipId, path, binding, before]);
				const held = holdsBinding(before, binding);
				if (this.value === null) {
					// Another field in the same text stays a placeholder
					const kept = applyMergeFields(binding.placeholder, [{ find: this.fieldName, replace: existing.defaultValue }]);
					document.removeClipBinding(clipId, path);
					if (held) setNestedValue(clip, path, mergeFields.isMergeFieldTemplate(kept) ? kept : typedMergeValue(kept, path.split(".").pop()));
				} else {
					// A clip edit keeps a property bound only while it shows the value its binding last resolved to.
					// One dragged off the field shows no such value, and only an undo to the placeholder binds it again.
					document.setClipBinding(clipId, path, { ...binding, resolvedValue: held ? mergeFields.resolve(binding.placeholder) : binding.placeholder });
					// The clip can hold the filled value, which resolving would leave as it is
					if (held) setNestedValue(clip, path, binding.placeholder);
				}
				if (clip) document.bindMergeFields(clipId, clip);
			}
			context.resolve();
		}
		this.announce(context, document);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		const document = context?.getDocument();
		if (!context || !document) throw new Error("SetMergeValueCommand.undo: context is required");
		context.getMergeFields().putBack(this.fieldName, this.previous);
		for (const [clipId, path, binding, before] of this.bindings) {
			document.setClipBinding(clipId, path, binding);
			// Nothing was written where the clip didn't hold it, and the keyframe its path leads through can be gone
			if (holdsBinding(before, binding)) setNestedValue(document.getClipById(clipId)?.clip, path, before);
		}
		if (this.setsValue || this.value === null) context.resolve();
		this.announce(context, document);
		return CommandSuccess();
	}

	/** A new value, or a removed field's clips, redraw the timeline. A field added or removed changes the list of fields. */
	private announce(context: CommandContext, document: EditDocument): void {
		// Copied only when read: this runs on every keystroke
		if (this.setsValue || this.bindings.length > 0)
			context.emitEvent(EditEvent.TimelineUpdated, {
				get current() {
					return document.toJSON();
				}
			});
		if (!this.setsValue) context.emitEvent(EditEvent.MergeFieldChanged, { fields: context.getMergeFields().getAll() });
	}
}
