import { remintPastedClipIdentity } from "@core/clipboard/remint-pasted-alias";
import { AddTrackCommand } from "@core/commands/add-track-command";
import { documentAliasNames, pruneMissingDuckReferences } from "@core/commands/alias-reference-utils";
import type { Edit } from "@core/edit-session";
import { safeParseClipTemplate } from "@core/merge/enum-merge-fields";
import type { Seconds } from "@core/timing/types";
import type { Clip, ResolvedClip, Track } from "@schemas";
import { resolvePastePlacement } from "@timeline/interaction/interaction-calculations";

/**
 * Insert a clip at `preferredTrackIdx`, falling back to a new top track if the
 * clip's time range would overlap an existing clip on the preferred track.
 * @internal
 */
export async function insertClipWithOverlapPolicy(edit: Edit, preferredTrackIdx: number, clip: Clip): Promise<void> {
	const desiredStart = typeof clip.start === "number" ? clip.start : 0;
	const desiredLength = typeof clip.length === "number" ? clip.length : 0;
	const tracks = edit.getTracks();
	const track = tracks[preferredTrackIdx];

	const action = resolvePastePlacement({
		preferredTrackIndex: preferredTrackIdx,
		preferredTrackClips: track?.map(p => ({ start: p.getStart(), length: p.getEnd() - p.getStart() })),
		desiredStart,
		desiredLength
	});

	if (action.type === "insert-track") {
		const validated = safeParseClipTemplate(clip, token => edit.resolveMergeFields(token));
		if (!validated.success) throw validated.error;
		await edit.executeEditCommand(new AddTrackCommand(action.insertionIndex, { clips: [clip] } as Track));
		return;
	}

	await edit.addClip(action.trackIndex, clip);
}

/**
 * Insert a copy of `source` as a new clip starting at `start`, on `preferredTrackIdx` or a new top track when it would overlap there.
 * @internal
 */
export function pasteClipAt(edit: Edit, preferredTrackIdx: number, source: ResolvedClip, start: Seconds): Promise<void> {
	const pasted = structuredClone(source);
	pasted.start = start;

	remintPastedClipIdentity(pasted as { id?: string; alias?: string });
	pruneMissingDuckReferences(pasted, documentAliasNames(edit.getDocument()));

	return insertClipWithOverlapPolicy(edit, preferredTrackIdx, pasted);
}
