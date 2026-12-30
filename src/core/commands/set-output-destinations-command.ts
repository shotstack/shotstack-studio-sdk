import type { Destination } from "@schemas";

import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export class SetOutputDestinationsCommand implements EditCommand {
	readonly name = "setOutputDestinations";
	private putBack?: () => void;

	constructor(private destinations: Destination[]) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputDestinationsCommand requires context");
		this.putBack = context.keepOutput();
		context.setOutputDestinations(this.destinations);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputDestinationsCommand requires context");
		if (!this.putBack) return CommandNoop("No previous output stored");
		this.putBack();
		return CommandSuccess();
	}

	dispose(): void {
		this.putBack = undefined;
	}
}
