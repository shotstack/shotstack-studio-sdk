import { remintPastedClipIdentity } from "@core/clipboard/remint-pasted-alias";
import { AddTrackCommand } from "@core/commands/add-track-command";
import { documentAliasNames, pruneMissingDuckReferences } from "@core/commands/alias-reference-utils";
import type { CommandResult } from "@core/commands/types";
import type { Edit } from "@core/edit-session";
import type { Seconds } from "@core/timing/types";
import { ClipSchema, type Clip, type ResolvedClip, type Track } from "@schemas";
import { resolvePastePlacement } from "@timeline/interaction/interaction-calculations";

/**
 * Insert a clip at `preferredTrackIdx`, falling back to a new top track if the
 * clip's time range would overlap an existing clip on the preferred track.
 * @internal
 */
export async function insertClipWithOverlapPolicy(edit: Edit, preferredTrackIdx: number, clip: Clip, newId?: string): Promise<CommandResult> {
	const added = newId === undefined ? clip : { ...clip, id: newId };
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
		edit.parse(ClipSchema, clip);
		return edit.executeEditCommand(new AddTrackCommand(action.insertionIndex, { clips: [added] } as Track), newId);
	}

	// A clip's old track can be gone, and an edit without tracks would get empty ones up to it
	return edit.addClipAs(newId, tracks.length > 0 ? action.trackIndex : 0, added);
}

/**
 * Insert a copy of `source` as a new clip starting at `start`, on `preferredTrackIdx` or a new top track when it would overlap there.
 * @internal
 */
export function pasteClipAt(edit: Edit, preferredTrackIdx: number, source: ResolvedClip, start: Seconds, newId?: string): Promise<CommandResult> {
	const pasted = structuredClone(source);
	pasted.start = start;

	remintPastedClipIdentity(pasted as { id?: string; alias?: string });
	pruneMissingDuckReferences(pasted, documentAliasNames(edit.getDocument()));

	return insertClipWithOverlapPolicy(edit, preferredTrackIdx, pasted, newId);
}
