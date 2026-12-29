import type { Player } from "@canvas/players/player";
import type { Seconds } from "@core/timing/types";

import { MoveClipCommand } from "./move-clip-command";
import { ResizeClipCommand } from "./resize-clip-command";
import { trimLumaSteps } from "./trim-luma-steps";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop, withoutSelects } from "./types";

export interface StartTrimTarget {
	trackIndex: number;
	clipIndex: number;
	/** Asset trim to set, omitted for assets without an in-point */
	trim?: number;
}

/**
 * Compound command that moves the start of clips and their lumas with their ends fixed, setting each in-point, as one undo step.
 * It selects `selectedId` when given, or else each clip as it moves.
 */
export class TrimClipStartCommand implements EditCommand {
	readonly name = "trimClipStart";
	readonly stepped = true;

	private steps: EditCommand[] = [];
	private clipIds: (string | null)[] = [];

	constructor(
		private readonly targets: StartTrimTarget[],
		private readonly newStart: Seconds,
		private readonly newLength: Seconds,
		private readonly selectedId?: string
	) {}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("TrimClipStartCommand.execute: context is required");

		// Players are stable while moves reorder clip indices
		const players = this.targets.map(({ trackIndex, clipIndex }, i) => {
			const clipId = this.clipIds[i];
			return clipId ? context.getPlayerByClipId(clipId) : context.getClipAt(trackIndex, clipIndex);
		});
		if (!players.every((player): player is Player => player !== null)) return CommandNoop("Clips not found");
		this.clipIds = players.map(player => player.clipId);

		this.dispose();
		for (const [i, player] of players.entries()) {
			for (const step of trimLumaSteps(context, player, this.newStart, this.newLength)) await this.run(context, step);
			const from = this.indicesOf(context, player);
			await this.run(context, new MoveClipCommand(from.trackIndex, from.clipIndex, from.trackIndex, this.newStart));
			const at = this.indicesOf(context, player);
			await this.run(context, new ResizeClipCommand(at.trackIndex, at.clipIndex, this.newLength, this.targets[i].trim));
		}

		if (this.steps.length === 0) return CommandNoop("No clip changed");
		this.selectClip(context);
		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("TrimClipStartCommand.undo: context is required");

		for (const step of [...this.steps].reverse()) await context.withoutPreviews(() => step.undo?.(this.contextOfSteps(context)));
		this.selectClip(context);
		return CommandSuccess();
	}

	private contextOfSteps(context: CommandContext): CommandContext {
		return this.selectedId ? withoutSelects(context) : context;
	}

	private selectClip(context: CommandContext): void {
		const player = this.selectedId ? context.getPlayerByClipId(this.selectedId) : null;
		if (player) context.setSelectedClip(player);
	}

	private async run(context: CommandContext, step: EditCommand): Promise<void> {
		const result = await context.withoutPreviews(() => step.execute(this.contextOfSteps(context)));
		if (result.status === "success") this.steps.push(step);
	}

	private indicesOf(context: CommandContext, player: Player): { trackIndex: number; clipIndex: number } {
		const indices = context.findClipIndices(player);
		if (!indices) throw new Error("TrimClipStartCommand: clip not found");
		return indices;
	}

	dispose(): void {
		for (const step of this.steps) step.dispose?.();
		this.steps = [];
	}
}
