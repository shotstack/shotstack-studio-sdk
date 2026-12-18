import type { Clip } from "@schemas";

import { type CommandContext, type CommandResult, CommandSuccess, type EditCommand } from "./types";

export interface LumaTiming {
	clipId: string;
	updates: Pick<Clip, "start" | "length">;
}

/** Gives each luma its content's timing, leaving merge bindings alone, and resolves once. */
export class PairLumasCommand implements EditCommand {
	readonly name = "pairLumas";
	private previous: LumaTiming[] = [];

	constructor(private readonly patches: readonly LumaTiming[]) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("PairLumasCommand requires context");
		this.previous = this.write(context, this.patches);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("PairLumasCommand requires context");
		this.write(context, [...this.previous].reverse());
		return CommandSuccess();
	}

	/** Returns what each patch replaced. */
	private write(context: CommandContext, patches: readonly LumaTiming[]): LumaTiming[] {
		const document = context.getDocument();
		const replaced = patches.flatMap(({ clipId, updates }) => {
			const found = document?.getClipById(clipId);
			if (!found) return [];
			const { start, length } = found.clip;
			const was = structuredClone({ start, length });
			context.documentUpdateClip(found.trackIndex, found.clipIndex, updates);
			return [{ clipId, updates: was }];
		});
		context.resolve();
		return replaced;
	}
}
