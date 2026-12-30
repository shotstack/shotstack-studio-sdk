import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess } from "./types";

export class SetTimelineBackgroundCommand implements EditCommand {
	readonly name = "setTimelineBackground";
	private previousColor?: string;

	constructor(private color: string) {}

	execute(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetTimelineBackgroundCommand requires context");
		this.previousColor = context.getDocument()?.getBackground();
		context.setTimelineBackground(this.color);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		if (!context) throw new Error("SetTimelineBackgroundCommand requires context");
		context.setTimelineBackground(this.previousColor);
		return CommandSuccess();
	}

	dispose(): void {
		this.previousColor = undefined;
	}
}
