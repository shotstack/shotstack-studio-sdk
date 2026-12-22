import type { Seconds } from "@core/timing/types";

import { ResizeClipCommand } from "./resize-clip-command";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Compound command that moves the end of clips with their starts fixed, as one undo step.
 */
export class TrimClipEndCommand implements EditCommand {
	readonly name = "trimClipEnd";
	readonly stepped = true;

	private steps: EditCommand[] = [];

	constructor(
		private readonly clipIds: string[],
		private readonly newLength: Seconds
	) {}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("TrimClipEndCommand.execute: context is required");
		const document = context.getDocument();
		if (!document) throw new Error("TrimClipEndCommand.execute: document is required");

		// A resize never reorders a track, so the positions hold while the steps run
		const found = this.clipIds.flatMap(clipId => document.getClipById(clipId) ?? []);
		if (found.length !== this.clipIds.length) return CommandNoop("Clips not found");

		this.dispose();
		try {
			for (const { trackIndex, clipIndex } of found) {
				await this.run(context, new ResizeClipCommand(trackIndex, clipIndex, this.newLength));
			}
		} catch (executeError) {
			try {
				await this.undo(context);
			} catch (undoError) {
				throw new Error(
					`TrimClipEndCommand: execute failed (${errorMessage(executeError)}) and rollback also failed (${errorMessage(undoError)}). State may be corrupted.`
				);
			}
			throw executeError;
		}

		return this.steps.length > 0 ? CommandSuccess() : CommandNoop("No clip changed");
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("TrimClipEndCommand.undo: context is required");

		for (const step of [...this.steps].reverse()) await context.withoutPreviews(() => step.undo?.(context));
		return CommandSuccess();
	}

	private async run(context: CommandContext, step: EditCommand): Promise<void> {
		const result = await context.withoutPreviews(() => step.execute(context));
		if (result.status === "success") this.steps.push(step);
	}

	dispose(): void {
		for (const step of this.steps) step.dispose?.();
		this.steps = [];
	}
}
