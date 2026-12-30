import type { Action } from "@core/actions";
import type { Edit } from "@core/edit-session";
import { freeAlias } from "@core/shared/source-clip-finder";
import type { ClipUpdate } from "@core/transactions";
import type { Clip, RichCaptionAsset, Track } from "@schemas";

import { schemaRefusal } from "./clip-changes";
import type { TextStyle } from "./look";
import { isHeard } from "./sound";

type Captioning = { clipId: string; look?: TextStyle; newId?: string };

/** @internal */
export function captionAction(edit: Edit): Action<Captioning> {
	const plan = ({ clipId, look, newId }: Captioning): { track: Track; updates: ClipUpdate[] } | string => {
		const kept = edit.getDocument()?.getTemplateClip(clipId);
		if (!kept) return "This clip isn't in the edit";
		if (!isHeard(kept)) return "Only what has sound can have captions";
		const alias = kept.alias ?? freeAlias(edit, clipId);
		const updates = kept.alias ? [] : [{ id: clipId, updates: { alias } }];
		const locked = updates.length ? edit.actions.can("clip.set", { clipId, path: "alias", value: alias }) : undefined;
		if (locked) return locked;

		const { width, height } = edit.getOutputSize();
		// Following by name takes a trim, a move and a late file length along
		const follows = `alias://${alias}` as const;
		const clip: Clip = {
			asset: {
				...look,
				type: "rich-caption",
				src: follows,
				font: { ...look?.font, size: Math.round(Math.min(width, height) / 16) },
				align: { horizontal: "center", vertical: "middle" }
			} as RichCaptionAsset,
			start: follows,
			length: follows,
			width: Math.round(width * 0.8),
			height: Math.round(height * 0.24),
			position: "bottom",
			offset: { x: 0, y: 0.05 }
		};
		return schemaRefusal(clip) ?? edit.getNewIdRefusal(newId) ?? { track: { clips: [{ ...clip, id: newId } as Clip] }, updates };
	};

	return {
		can: payload => {
			const planned = plan(payload);
			return typeof planned === "string" ? planned : undefined;
		},
		run: payload => edit.addTrackOnTop(() => plan(payload))
	};
}
