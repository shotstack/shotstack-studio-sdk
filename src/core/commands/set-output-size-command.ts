import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export class SetOutputSizeCommand implements EditCommand {
	readonly name = "setOutputSize";
	private putBack?: () => void;

	constructor(
		private width: number,
		private height: number
	) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputSizeCommand requires context");
		this.putBack = context.keepOutput();
		context.setOutputSize(this.width, this.height);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputSizeCommand requires context");
		if (!this.putBack) return CommandNoop("No previous output stored");
		this.putBack();
		return CommandSuccess();
	}

	dispose(): void {
		this.putBack = undefined;
	}
}
