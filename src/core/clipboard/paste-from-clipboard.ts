import { tryParseClipJson, tryParseTracksJson } from "@core/clipboard/clip-json";
import { readSvgFromClipboardItems, looksLikeSvg } from "@core/clipboard/svg-clipboard";
import { readSystemClipboardText } from "@core/clipboard/system-clipboard";
import { CommandNoop, type CommandResult } from "@core/commands/types";
import type { Edit } from "@core/edit-session";
import type { Seconds } from "@core/timing/types";

const FAILED = "Couldn't paste from the clipboard";

/** Runs a paste, logging what it throws */
async function attempt(label: string, paste: () => Promise<CommandResult | void>): Promise<CommandResult | void> {
	try {
		return await paste();
	} catch (err) {
		console.warn(`[shotstack-studio:controls] ${label} paste failed`, err);
		return CommandNoop(FAILED);
	}
}

/** Resolves with what came of the paste, a `noop` saying why there was none. One stopped, or whose edit is disposed as it reads, says nothing. */
export async function pasteFromClipboard(edit: Edit, isStopped: () => boolean): Promise<CommandResult | void> {
	const { signal } = edit.life;
	const resume = edit.resuming();
	const isCancelled = (): boolean => signal.aborted || isStopped();
	// Reading the clipboard can wait on the system Paste prompt while playback runs on
	const start = edit.playbackTime as Seconds;
	let denied = false;
	const read = async (from: () => Promise<string | null>): Promise<string | null> => {
		try {
			return await from();
		} catch (err) {
			console.warn("[shotstack-studio:controls] clipboard read failed", err);
			denied = true;
			return null;
		}
	};
	const svgFromMime = await read(readSvgFromClipboardItems);
	if (isCancelled()) return undefined;
	if (svgFromMime) return attempt("SVG", () => resume(() => edit.addSvgClip(svgFromMime, { start })));

	const text = await read(readSystemClipboardText);
	if (isCancelled()) return undefined;
	if (text) {
		const merge = edit.getDocument()?.getMergeFields();
		const clip = tryParseClipJson(text, merge);
		if (clip) return attempt("clip JSON", () => resume(() => edit.byAction("clip.add", { clip, start })));

		const tracks = tryParseTracksJson(text, merge);
		if (tracks) return attempt("tracks JSON", () => resume(() => edit.addTracksFromJson(tracks, { start })));

		if (looksLikeSvg(text)) return attempt("SVG", () => resume(() => edit.addSvgClip(text, { start })));
	}

	// A text read that worked says there is nothing to paste, whatever became of the first read
	if (!edit.hasCopiedClip()) return CommandNoop(denied && text === null ? FAILED : "Nothing to paste");
	return attempt("copied clip", () => resume(() => edit.pasteClip(start)));
}
