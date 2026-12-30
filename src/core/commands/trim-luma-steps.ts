import type { Player } from "@canvas/players/player";
import { retimeLuma } from "@core/editing/timing";
import type { Seconds } from "@core/timing/types";

import { ResizeClipCommand } from "./resize-clip-command";
import type { CommandContext, EditCommand } from "./types";
import { UpdateClipTimingCommand } from "./update-clip-timing-command";

/** The steps that take a clip's lumas through a trim. No step reorders the track, so they run before the clip's own. */
export function trimLumaSteps(context: CommandContext, clip: Player, newStart: Seconds, newLength: Seconds): EditCommand[] {
	const startShift = newStart - clip.getStart();
	const session = context.getEditSession();

	return session.getLumasForClip(clip).flatMap(luma => {
		const at = context.findClipIndices(luma);
		if (!at) return [];
		const { start, length } = retimeLuma(luma, clip, newStart, newLength, context.getOutputFps());
		const trim = startShift === 0 ? undefined : luma.getStartTrim(startShift)?.trim;
		return [
			...(start === undefined || (luma.clipId && session.isStartHeld(luma.clipId))
				? []
				: [new UpdateClipTimingCommand(at.trackIndex, at.clipIndex, { start })]),
			...(length === undefined ? [] : [new ResizeClipCommand(at.trackIndex, at.clipIndex, length, trim)])
		];
	});
}
