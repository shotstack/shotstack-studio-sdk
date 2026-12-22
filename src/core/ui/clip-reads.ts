import type { PluginContext } from "@core/plugins";
import type { ResolvedClip } from "@schemas";

/** The clip in a place, or null where none sits */
export function clipAt(
	{ unstable_getClipId: getClipId, unstable_getResolvedClip: getClip }: PluginContext,
	trackIndex: number,
	clipIndex: number
): ResolvedClip | null {
	const clipId = getClipId(trackIndex, clipIndex);
	return clipId ? getClip(clipId) : null;
}

/** The clip selected last and its place. The selection can outlive its clip, which gives null. */
export function selectedClip({ edit, unstable_state: state }: PluginContext): { clipId: string; trackIndex: number; clipIndex: number } | null {
	const clipId = state.get().selection.at(-1);
	const place = clipId && edit.getClipPositionById(clipId);
	return place ? { clipId, ...place } : null;
}
