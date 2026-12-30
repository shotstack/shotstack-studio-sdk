import { type Seconds, sec } from "@core/timing/types";

import { MoveClipCommand } from "./move-clip-command";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop, withoutSelects } from "./types";

// Never below zero, so rounding dust around it can't leave a negative start or a negative zero
const microseconds = (seconds: number): Seconds => sec(Math.max(0, Math.round(seconds * 1e6) / 1e6));

/**
 * Compound command that runs `move`, which moves the clip with `clipId`, then takes each luma matte in `matteIds` onto the same track by
 * the same distance, as one undo step. A matte whose start is held keeps it. `selectedId`, the clip the user had selected, ends up selected.
 */
export class MoveClipWithMatteCommand implements EditCommand {
	readonly name = "moveClipWithMatte";
	readonly stepped = true;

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
		// A drag can be previewing one of them elsewhere
		const offsets = context.withoutPreviews(() => mattes.map(matte => (matte ?? clip).getStart() - clip.getStart()));

		this.dispose();
		const moved = await this.run(context, () => this.move);
		if (moved.status !== "success") return moved;

		// Positions shift as each move reorders its track, so every step finds its clip by id
		for (const [i, matteId] of this.matteIds.entries()) {
			const matteMoved = await this.run(context, () => {
				const at = document.getClipById(this.clipId);
				const matteAt = document.getClipById(matteId);
				if (!at || !matteAt) throw new Error("clip not found after its move");
				const to = Number(at.clip.start);
				// The timeline pairs a matte with its clip by exact timing, so equal starts stay equal
				const start = offsets[i] === 0 ? sec(to) : microseconds(to + offsets[i]);
				const isHeld = context.getEditSession().isStartHeld(matteId);
				return new MoveClipCommand(matteAt.trackIndex, matteAt.clipIndex, at.trackIndex, isHeld ? undefined : start);
			});
			if (matteMoved.status !== "success") {
				await this.undo(context);
				return matteMoved;
			}
		}
		this.selectClip(context);
		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("MoveClipWithMatteCommand.undo: context is required");

		for (const step of [...this.steps].reverse()) await context.withoutPreviews(() => step.undo?.(withoutSelects(context)));
		this.selectClip(context);
		return CommandSuccess();
	}

	private async run(context: CommandContext, plan: () => EditCommand): Promise<CommandResult> {
		const { step, running } = context.withoutPreviews(() => {
			const planned = plan();
			return { step: planned, running: planned.execute(withoutSelects(context)) };
		});
		const result = await running;
		if (result.status === "success") this.steps.push(step);
		return result;
	}

	private selectClip(context: CommandContext): void {
		const player = context.getPlayerByClipId(this.selectedId);
		if (player) context.setSelectedClip(player);
	}

	dispose(): void {
		for (const step of this.steps) step.dispose?.();
		this.steps = [];
	}
}
