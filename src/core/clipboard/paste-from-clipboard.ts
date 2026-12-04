import { tryParseClipJson, tryParseTracksJson } from "@core/clipboard/clip-json";
import { readSvgFromClipboardItems, looksLikeSvg } from "@core/clipboard/svg-clipboard";
import { readSystemClipboardText } from "@core/clipboard/system-clipboard";
import type { Edit } from "@core/edit-session";
import type { Seconds } from "@core/timing/types";

async function tryAddSvgClip(edit: Edit, svg: string, start: Seconds): Promise<void> {
	try {
		await edit.addSvgClip(svg, { start });
	} catch (err) {
		console.warn("[shotstack-studio:controls] SVG paste failed", err);
	}
}

export async function pasteFromClipboard(edit: Edit, isCancelled: () => boolean): Promise<void> {
	// Reading the clipboard can wait on the system Paste prompt while playback runs on
	const start = edit.playbackTime as Seconds;
	const svgFromMime = await readSvgFromClipboardItems();
	if (isCancelled()) return;
	if (svgFromMime) {
		await tryAddSvgClip(edit, svgFromMime, start);
		return;
	}

	const text = await readSystemClipboardText();
	if (isCancelled()) return;
	if (text) {
		const clip = tryParseClipJson(text);
		if (clip) {
			try {
				await edit.addClipFromJson(clip, { start });
			} catch (err) {
				console.warn("[shotstack-studio:controls] clip JSON paste failed", err);
			}
			return;
		}

		const tracks = tryParseTracksJson(text);
		if (tracks) {
			try {
				await edit.addTracksFromJson(tracks, { start });
			} catch (err) {
				console.warn("[shotstack-studio:controls] tracks JSON paste failed", err);
			}
			return;
		}

		if (looksLikeSvg(text)) {
			await tryAddSvgClip(edit, text, start);
			return;
		}
	}

	edit.pasteClip(start);
}
