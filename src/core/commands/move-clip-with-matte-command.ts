import { EditEvent } from "@core/events/edit-events";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { type Seconds, sec } from "@core/timing/types";

import { MoveClipCommand } from "./move-clip-command";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
// Never below zero, so rounding dust around it can't leave a negative start or a negative zero
const microseconds = (seconds: number): Seconds => sec(Math.max(0, Math.round(seconds * 1e6) / 1e6));

/**
 * Compound command that runs `move`, which moves the clip with `clipId`, then takes each luma matte in `matteIds` onto the same track by
 * the same distance, as one undo step. `selectedId`, the clip the user had selected, ends up selected.
 */
export class MoveClipWithMatteCommand implements EditCommand {
	readonly name = "moveClipWithMatte";

	private steps: EditCommand[] = [];

	constructor(
		private readonly move: EditCommand,
		private readonly clipId: string,
		private readonly matteIds: string[],
		private readonly selectedId: string = clipId
	) {}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("MoveClipWithMatteCommand.execute: context is required");
		const document = context.getDocument();
		if (!document) throw new Error("MoveClipWithMatteCommand.execute: document is required");

		const clip = context.getPlayerByClipId(this.clipId);
		const mattes = this.matteIds.map(id => context.getPlayerByClipId(id));
		if (!clip || mattes.some(matte => !matte)) return CommandNoop("Clips not found");
		const from = clip.getStart();
		const offsets = mattes.map(matte => (matte?.getStart() ?? from) - from);

		this.dispose();
		try {
			const moved = await this.run(context, this.move);
			if (moved.status !== "success") return moved;

			// Positions shift as each move reorders its track, so every step finds its clip by id
			for (const [i, matteId] of this.matteIds.entries()) {
				const at = document.getClipById(this.clipId);
				const matteAt = document.getClipById(matteId);
				if (!at || !matteAt) throw new Error("clip not found after its move");
				const to = Number(at.clip.start);
				// The timeline pairs a matte with its clip by exact timing, so equal starts stay equal
				const start = offsets[i] === 0 ? sec(to) : microseconds(to + offsets[i]);
				const matteMoved = await this.run(context, new MoveClipCommand(matteAt.trackIndex, matteAt.clipIndex, at.trackIndex, start));
				if (matteMoved.status !== "success") {
					await this.undo(context);
					return matteMoved;
				}
			}
			if (this.matteIds.length > 0) this.selectClip(context);
		} catch (executeError) {
			try {
				await this.undo(context);
			} catch (undoError) {
				throw new Error(
					`MoveClipWithMatteCommand: execute failed (${errorMessage(executeError)}) and rollback also failed (${errorMessage(undoError)}). State may be corrupted.`
				);
			}
			throw executeError;
		}

		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("MoveClipWithMatteCommand.undo: context is required");

		for (const step of [...this.steps].reverse()) await step.undo?.(context);
		this.steps = [];
		this.selectClip(context);
		return CommandSuccess();
	}

	private async run(context: CommandContext, step: EditCommand): Promise<CommandResult> {
		const result = await step.execute(context);
		if (result.status === "success") this.steps.push(step);
		return result;
	}

	/** Each step selects the clip it moved, and the one that ran last isn't always the one the user selected */
	private selectClip(context: CommandContext): void {
		const found = context.getDocument()?.getClipById(this.selectedId);
		const player = context.getPlayerByClipId(this.selectedId);
		if (!found || !player) return;

		context.setSelectedClip(player);
		context.emitEvent(EditEvent.ClipSelected, {
			clip: stripInternalProperties(found.clip),
			trackIndex: found.trackIndex,
			clipIndex: found.clipIndex
		});
	}

	dispose(): void {
		for (const step of this.steps) step.dispose?.();
		this.steps = [];
	}
}
