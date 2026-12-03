import { tryParseClipJson, tryParseTracksJson } from "@core/clipboard/clip-json";
import { readSvgFromClipboardItems, looksLikeSvg } from "@core/clipboard/svg-clipboard";
import { readSystemClipboardText } from "@core/clipboard/system-clipboard";
import type { Edit } from "@core/edit-session";
import type { Seconds } from "@core/timing/types";

async function tryAddSvgClip(edit: Edit, svg: string): Promise<void> {
	try {
		await edit.addSvgClip(svg);
	} catch (err) {
		console.warn("[shotstack-studio:controls] SVG paste failed", err);
	}
}

export async function pasteFromClipboard(edit: Edit, isCancelled: () => boolean): Promise<void> {
	const svgFromMime = await readSvgFromClipboardItems();
	if (isCancelled()) return;
	if (svgFromMime) {
		await tryAddSvgClip(edit, svgFromMime);
		return;
	}

	const text = await readSystemClipboardText();
	if (isCancelled()) return;
	if (text) {
		const clip = tryParseClipJson(text);
		if (clip) {
			try {
				await edit.addClipFromJson(clip, { start: edit.playbackTime as Seconds });
			} catch (err) {
				console.warn("[shotstack-studio:controls] clip JSON paste failed", err);
			}
			return;
		}

		const tracks = tryParseTracksJson(text);
		if (tracks) {
			try {
				await edit.addTracksFromJson(tracks, { start: edit.playbackTime as Seconds });
			} catch (err) {
				console.warn("[shotstack-studio:controls] tracks JSON paste failed", err);
			}
			return;
		}

		if (looksLikeSvg(text)) {
			await tryAddSvgClip(edit, text);
			return;
		}
	}

	edit.pasteClip();
}
