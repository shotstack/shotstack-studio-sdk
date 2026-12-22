import { type CommandContext, type CommandResult, type EditCommand, CommandSuccess } from "./types";

/** Steps undone and redone as one history entry. */
export class CompositeCommand implements EditCommand {
	readonly name: string;
	readonly stepped = true;

	constructor(private readonly steps: readonly [EditCommand, ...EditCommand[]]) {
		this.name = steps[0].name;
	}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("CompositeCommand.execute: context is required");

		for (const step of this.steps) await context.withoutPreviews(() => step.execute(context));
		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("CompositeCommand.undo: context is required");

		for (const step of [...this.steps].reverse()) await context.withoutPreviews(() => step.undo?.(context));
		return CommandSuccess();
	}

	dispose(): void {
		for (const step of this.steps) step.dispose?.();
	}
}
