import type { Player } from "@canvas/players/player";
import { EditEvent } from "@core/events/edit-events";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { mediaSrc } from "@core/timing/resolver";
import type { Seconds } from "@core/timing/types";

import { MoveClipCommand } from "./move-clip-command";
import { ResizeClipCommand } from "./resize-clip-command";
import { trimLumaSteps } from "./trim-luma-steps";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface StartTrimTarget {
	trackIndex: number;
	clipIndex: number;
	/** Asset trim to set, omitted for assets without an in-point */
	trim?: number;
}

/**
 * Compound command that moves the start of clips and their lumas with their ends fixed, setting each in-point, as one undo step.
 * Each step's undo selects the clip it moved, so an undo ends by selecting `selectedId`, when given.
 */
export class TrimClipStartCommand implements EditCommand {
	readonly name = "trimClipStart";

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
		try {
			for (const [i, player] of players.entries()) {
				for (const step of trimLumaSteps(context, player, this.newStart, this.newLength)) await this.run(context, step);
				const from = this.indicesOf(context, player);
				await this.run(context, new MoveClipCommand(from.trackIndex, from.clipIndex, from.trackIndex, this.newStart));
				const at = this.indicesOf(context, player);
				const unmeasured =
					player.getTimingIntent().length === "auto" && mediaSrc(player.clipConfiguration.asset) !== undefined && !context.hasKnownLength(player);
				await this.run(context, new ResizeClipCommand(at.trackIndex, at.clipIndex, unmeasured ? "auto" : this.newLength, this.targets[i].trim));
			}
		} catch (executeError) {
			try {
				await this.undo(context);
			} catch (undoError) {
				throw new Error(
					`TrimClipStartCommand: execute failed (${errorMessage(executeError)}) and rollback also failed (${errorMessage(undoError)}). State may be corrupted.`
				);
			}
			throw executeError;
		}

		return this.steps.length > 0 ? CommandSuccess() : CommandNoop("No clip changed");
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("TrimClipStartCommand.undo: context is required");

		for (const step of [...this.steps].reverse()) await step.undo?.(context);
		this.selectClip(context);
		return CommandSuccess();
	}

	private selectClip(context: CommandContext): void {
		const found = this.selectedId ? context.getDocument()?.getClipById(this.selectedId) : null;
		const player = this.selectedId ? context.getPlayerByClipId(this.selectedId) : null;
		if (!found || !player) return;

		context.setSelectedClip(player);
		context.emitEvent(EditEvent.ClipSelected, {
			clip: stripInternalProperties(found.clip),
			trackIndex: found.trackIndex,
			clipIndex: found.clipIndex
		});
	}

	private async run(context: CommandContext, step: EditCommand): Promise<void> {
		const result = await step.execute(context);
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
