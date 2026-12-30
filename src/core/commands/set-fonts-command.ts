import { type CommandContext, type CommandResult, CommandSuccess, type EditCommand } from "./types";

type Font = { src: string };
type Fonts = readonly Font[] | undefined;

const has = (fonts: Fonts, { src }: Font): boolean => !!fonts?.some(font => font.src === src);

export class SetFontsCommand implements EditCommand {
	readonly name = "setFonts";

	constructor(
		private from: Fonts,
		private to: Fonts
	) {}

	execute(context?: CommandContext): CommandResult {
		// A redo can find a font there already, which its undo then leaves
		[this.from, this.to] = this.swap(context, this.from, this.to);
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		this.swap(context, this.to, this.from);
		return CommandSuccess();
	}

	/** Fonts also come and go outside the history, so only those in one of the two lists change. Returns the whole list before and after. */
	private swap(context: CommandContext | undefined, from: Fonts, to: Fonts): [before: Fonts, after: Fonts] {
		const document = context?.getDocument();
		if (!document) throw new Error("SetFontsCommand requires a document");
		const before = document.getTimeline().fonts;
		const now = before ?? [];
		const fonts = [...(to ?? []).filter(font => has(now, font) || !has(from, font)), ...now.filter(font => !has(from, font) && !has(to, font))];
		const after = to || fonts.length > 0 ? fonts : undefined;
		document.replaceFonts(after);
		return [before, after];
	}
}
