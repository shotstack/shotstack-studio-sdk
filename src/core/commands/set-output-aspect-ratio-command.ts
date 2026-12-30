import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export class SetOutputAspectRatioCommand implements EditCommand {
	readonly name = "setOutputAspectRatio";
	private putBack?: () => void;

	constructor(private aspectRatio: string) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputAspectRatioCommand requires context");
		this.putBack = context.keepOutput();
		context.setOutputAspectRatio(this.aspectRatio);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputAspectRatioCommand requires context");
		if (!this.putBack) return CommandNoop("No previous output stored");
		this.putBack();
		return CommandSuccess();
	}

	dispose(): void {
		this.putBack = undefined;
	}
}
