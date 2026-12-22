import { tryParseClipJson, tryParseTracksJson } from "@core/clipboard/clip-json";
import { readSvgFromClipboardItems, looksLikeSvg } from "@core/clipboard/svg-clipboard";
import { readSystemClipboardText } from "@core/clipboard/system-clipboard";
import type { Edit } from "@core/edit-session";
import type { Seconds } from "@core/timing/types";

/** Runs a paste, logging a failure rather than throwing; true when it went through. */
async function attempt(label: string, paste: () => Promise<unknown>): Promise<boolean> {
	try {
		await paste();
		return true;
	} catch (err) {
		console.warn(`[shotstack-studio:controls] ${label} paste failed`, err);
		return false;
	}
}

/** Resolves true when something was pasted. An edit disposed meanwhile takes nothing. */
export async function pasteFromClipboard(edit: Edit, isStopped: () => boolean): Promise<boolean> {
	const { signal } = edit.life;
	const isCancelled = (): boolean => signal.aborted || isStopped();
	// Reading the clipboard can wait on the system Paste prompt while playback runs on
	const start = edit.playbackTime as Seconds;
	const svgFromMime = await readSvgFromClipboardItems();
	if (isCancelled()) return false;
	if (svgFromMime) return attempt("SVG", () => edit.addSvgClip(svgFromMime, { start }));

	const text = await readSystemClipboardText();
	if (isCancelled()) return false;
	if (text) {
		const clip = tryParseClipJson(text);
		if (clip) return attempt("clip JSON", () => edit.addClipFromJson(clip, { start }));

		const tracks = tryParseTracksJson(text);
		if (tracks) return attempt("tracks JSON", () => edit.addTracksFromJson(tracks, { start }));

		if (looksLikeSvg(text)) return attempt("SVG", () => edit.addSvgClip(text, { start }));
	}

	if (!edit.hasCopiedClip()) return false;
	return attempt("copied clip", () => edit.pasteClip(start));
}
