import type { Track } from "@schemas";

import { AddTrackCommand } from "./add-track-command";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

/**
 * Atomic compound command that adds multiple tracks to the document.
 */
export class AddTracksCommand implements EditCommand {
	readonly name = "addTracks";
	readonly stepped = true;

	private readonly subCommands: AddTrackCommand[];
	private executedCount = 0;

	constructor(insertionIndex: number, tracks: Track[]) {
		// Reverse iteration so first source track ends up at insertionIndex.
		this.subCommands = [];
		for (let i = tracks.length - 1; i >= 0; i -= 1) {
			this.subCommands.push(new AddTrackCommand(insertionIndex, tracks[i]));
		}
	}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("AddTracksCommand.execute: context is required");

		for (const cmd of this.subCommands) cmd.execute(context);
		this.executedCount = this.subCommands.length;
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("AddTracksCommand.undo: context is required");
		if (this.executedCount === 0) return CommandNoop("Command was not executed");

		// Undo in reverse order — last-inserted track is removed first.
		for (let i = this.executedCount - 1; i >= 0; i -= 1) {
			this.subCommands[i].undo(context);
		}

		return CommandSuccess();
	}

	dispose(): void {
		for (const cmd of this.subCommands) cmd.dispose?.();
	}
}
