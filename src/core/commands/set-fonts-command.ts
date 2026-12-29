import { type CommandContext, type CommandResult, CommandSuccess, type EditCommand } from "./types";

type Fonts = ReadonlyArray<{ src: string }> | undefined;

export class SetFontsCommand implements EditCommand {
	readonly name = "setFonts";
	private previous: Fonts;

	constructor(private readonly fonts: Fonts) {}

	execute(context?: CommandContext): CommandResult {
		const document = context?.getDocument();
		if (!document) throw new Error("SetFontsCommand requires a document");
		this.previous = document.replaceFonts(this.fonts);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		context?.getDocument()?.replaceFonts(this.previous);
		return CommandSuccess();
	}
}
