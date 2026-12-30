import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export class SetOutputResolutionCommand implements EditCommand {
	readonly name = "setOutputResolution";
	private putBack?: () => void;

	constructor(private resolution: string) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputResolutionCommand requires context");
		this.putBack = context.keepOutput();
		context.setOutputResolution(this.resolution);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputResolutionCommand requires context");
		if (!this.putBack) return CommandNoop("No previous output stored");
		this.putBack();
		return CommandSuccess();
	}

	dispose(): void {
		this.putBack = undefined;
	}
}
