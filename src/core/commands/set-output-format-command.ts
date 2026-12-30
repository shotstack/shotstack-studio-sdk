import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export class SetOutputFormatCommand implements EditCommand {
	readonly name = "setOutputFormat";
	private putBack?: () => void;

	constructor(private format: string) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputFormatCommand requires context");
		this.putBack = context.keepOutput();
		context.setOutputFormat(this.format);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputFormatCommand requires context");
		if (!this.putBack) return CommandNoop("No previous output stored");
		this.putBack();
		return CommandSuccess();
	}

	dispose(): void {
		this.putBack = undefined;
	}
}
