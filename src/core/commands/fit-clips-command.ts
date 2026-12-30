import { EditEvent } from "@core/events/edit-events";
import { deepMerge } from "@core/shared/utils";
import type { ClipUpdate } from "@core/transactions";
import type { Clip } from "@schemas";

import { type CommandContext, type CommandResult, CommandSuccess, type EditCommand } from "./types";

/** Writes what goes by where other clips play, and resolves once */
export class FitClipsCommand implements EditCommand {
	readonly name = "fitClips";
	private previous: Clip[] = [];

	constructor(private readonly updates: readonly ClipUpdate[]) {}

	execute(context?: CommandContext): CommandResult {
		const document = context?.getDocument();
		if (!document) throw new Error("FitClipsCommand requires context");
		this.previous = this.updates.map(({ id }) => document.getTemplateClip(id)!);
		return this.write(
			context,
			this.updates.map(({ updates }, i) => deepMerge(structuredClone(this.previous[i]), updates))
		);
	}

	undo(context?: CommandContext): CommandResult {
		return this.write(context, this.previous);
	}

	private write(context: CommandContext | undefined, clips: readonly Clip[]): CommandResult {
		const document = context?.getDocument();
		if (!document) throw new Error("FitClipsCommand requires context");
		this.updates.forEach(({ id }, i) => {
			const { trackIndex, clipIndex } = document.getClipById(id)!;
			document.replaceClipProperties(trackIndex, clipIndex, clips[i]);
		});
		context!.resolve();
		context!.emitEvent(EditEvent.TimelineUpdated, {
			get current() {
				return document.toJSON();
			}
		});
		return CommandSuccess();
	}
}
