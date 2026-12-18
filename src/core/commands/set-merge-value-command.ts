import type { EditDocument, MergeFieldBinding } from "@core/edit-document";
import { EditEvent } from "@core/events/edit-events";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import type { MergeField } from "@schemas";

import { type CommandContext, type CommandResult, CommandNoop, CommandSuccess, type EditCommand } from "./types";

/** Sets a merge field's value, adding the field when it's missing, or removes the field when the value is null */
export class SetMergeValueCommand implements EditCommand {
	readonly name = "setMergeValue";
	private previous: MergeField[] | undefined;
	private bindings: Array<[clipId: string, path: string, binding: MergeFieldBinding, shown: boolean]> = [];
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

		if (this.setsValue) {
			// A clip edit keeps a property bound only while it shows the value its binding last resolved to
			for (const [clipId, path, binding] of mergeFields.bindingsOf(document, this.fieldName)) {
				const resolvedValue = mergeFields.resolve(binding.placeholder);
				const clip = document.getClipById(clipId)?.clip;
				// Text typed with a field holds the value it resolved to, where other clips hold the placeholder
				const shown = getNestedValue(clip, path) === binding.resolvedValue;
				this.bindings.push([clipId, path, binding, shown]);
				document.setClipBinding(clipId, path, { ...binding, resolvedValue });
				if (shown) setNestedValue(clip, path, resolvedValue);
			}
			context.resolve();
		}
		this.announce(context, document);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		const document = context?.getDocument();
		if (!context || !document) throw new Error("SetMergeValueCommand.undo: context is required");
		document.setMergeFields(this.previous);
		for (const [clipId, path, binding, shown] of this.bindings) {
			document.setClipBinding(clipId, path, binding);
			if (shown) setNestedValue(document.getClipById(clipId)?.clip, path, binding.resolvedValue);
		}
		if (this.setsValue) context.resolve();
		this.announce(context, document);
		return CommandSuccess();
	}

	/** A new value redraws the timeline. A field added or removed changes the list of fields. */
	private announce(context: CommandContext, document: EditDocument): void {
		// Copied only when read: this runs on every keystroke
		if (this.setsValue)
			context.emitEvent(EditEvent.TimelineUpdated, {
				get current() {
					return document.toJSON();
				}
			});
		else context.emitEvent(EditEvent.MergeFieldChanged, { fields: context.getMergeFields().getAll() });
	}
}
