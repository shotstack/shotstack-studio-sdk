import { EditEvent } from "@core/events/edit-events";
import { type Seconds } from "@core/timing/types";

import { AddTrackCommand } from "./add-track-command";
import { MoveClipCommand } from "./move-clip-command";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

/**
 * Compound command that creates a new track and moves a clip to it atomically.
 */
export class CreateTrackAndMoveClipCommand implements EditCommand {
	readonly name = "createTrackAndMoveClip";
	readonly stepped = true;

	private addTrackCommand: AddTrackCommand;
	private moveClipCommand: MoveClipCommand;
	private wasExecuted = false;

	constructor(
		private readonly insertionIndex: number,
		private readonly fromTrackIndex: number,
		private readonly fromClipIndex: number,
		private readonly newStart: Seconds
	) {
		// Create the track at the insertion index
		this.addTrackCommand = new AddTrackCommand(insertionIndex);

		// Pre-calculate adjusted source track index
		// After adding a track at insertionIndex, all tracks at or above that index shift down
		const adjustedFromTrackIndex = fromTrackIndex >= insertionIndex ? fromTrackIndex + 1 : fromTrackIndex;

		// Move the clip to the newly created track
		// The new track will be at insertionIndex after insertion
		this.moveClipCommand = new MoveClipCommand(adjustedFromTrackIndex, fromClipIndex, insertionIndex, newStart);
	}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("CreateTrackAndMoveClipCommand.execute: context is required");

		this.addTrackCommand.execute(context);
		this.moveClipCommand.execute(context);
		this.wasExecuted = true;
		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("CreateTrackAndMoveClipCommand.undo: context is required");
		if (!this.wasExecuted) return CommandNoop("Command was not executed");

		// Undo in reverse order
		await this.moveClipCommand.undo(context);
		this.addTrackCommand.undo(context);

		context.emitEvent(EditEvent.TrackRemoved, {
			trackIndex: this.insertionIndex
		});

		return CommandSuccess();
	}

	dispose(): void {
		this.addTrackCommand.dispose?.();
		this.moveClipCommand.dispose?.();
	}
}
