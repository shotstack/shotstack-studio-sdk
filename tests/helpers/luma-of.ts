import type { Edit } from "@core/edit-session";

/** The id of the first luma that masks the clip */
const lumaOf = (edit: Edit, clipId: string): string | null => {
	const player = edit.getPlayerByClipId(clipId);
	return (player && edit.getLumasForClip(player)[0]?.clipId) ?? null;
};

export default lumaOf;
