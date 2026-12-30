import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export class SetOutputFpsCommand implements EditCommand {
	readonly name = "setOutputFps";
	private putBack?: () => void;

	constructor(private fps: number) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputFpsCommand requires context");
		this.putBack = context.keepOutput();
		context.setOutputFps(this.fps);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetOutputFpsCommand requires context");
		if (!this.putBack) return CommandNoop("No previous output stored");
		this.putBack();
		return CommandSuccess();
	}

	dispose(): void {
		this.putBack = undefined;
	}
}
