import { ID, NEW_ID, takes } from "@core/action-input";
import type { Action } from "@core/actions";
import { AddTrackCommand } from "@core/commands/add-track-command";
import type { Additions, Edit } from "@core/edit-session";
import { freeAlias } from "@core/shared/source-clip-finder";
import type { Clip, RichCaptionAsset } from "@schemas";

import { schemaRefusal } from "./clip-changes";
import type { TextStyle } from "./look";
import { isHeard } from "./sound";

type Captioning = { clipId: string; look?: TextStyle; newId?: string };

/** @internal */
export function captionAction(edit: Edit): Action<Captioning> {
	const plan = ({ clipId, look, newId }: Captioning): Additions | string => {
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
		return (
			schemaRefusal(clip, edit.getDocument()?.getMergeFields()) ??
			edit.getNewIdRefusal(newId) ?? { updates, adds: [new AddTrackCommand(0, { clips: [{ ...clip, id: newId } as Clip] })] }
		);
	};

	return {
		description: "Adds captions of what is said in a video or a sound, on a new track on top.",
		input: takes(
			{
				clipId: ID,
				"look?": { type: "object", description: "As the style of clip.style; the size of the font is worked out for you" },
				"newId?": NEW_ID
			},
			{ clipId: "voice", look: { font: { color: "#ffff00" }, animation: { style: "karaoke" } }, newId: "captions" }
		),

		can: payload => {
			const planned = plan(payload);
			return typeof planned === "string" ? planned : undefined;
		},
		run: payload => edit.addWith(() => plan(payload))
	};
}
