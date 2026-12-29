import { TIME_EPSILON } from "@animations/keyframe-builder";
import type { Player } from "@canvas/players/player";
import { type Seconds, sec } from "@core/timing/types";

import { ResizeClipCommand } from "./resize-clip-command";
import type { CommandContext, EditCommand } from "./types";
import { UpdateClipTimingCommand } from "./update-clip-timing-command";

/**
 * The steps that take a clip's lumas through a trim. A luma over the whole clip is trimmed with it, one at the trimmed end keeps its
 * length and follows that end, and any other stays put. No step reorders the track, so they run before the clip's own.
 */
export function trimLumaSteps(context: CommandContext, clip: Player, newStart: Seconds, newLength: Seconds): EditCommand[] {
	const frame = 1 / context.getOutputFps() - TIME_EPSILON;
	const startShift = newStart - clip.getStart();
	const endShift = newStart + newLength - clip.getEnd();

	return context
		.getEditSession()
		.getLumasForClip(clip)
		.flatMap(luma => {
			const at = context.findClipIndices(luma);
			if (!at) return [];
			const atStart = Math.abs(luma.getStart() - clip.getStart()) < frame;
			const atEnd = Math.abs(luma.getEnd() - clip.getEnd()) < frame && context.hasKnownLength(clip) && context.hasKnownLength(luma);
			const move = (start: Seconds) => new UpdateClipTimingCommand(at.trackIndex, at.clipIndex, { start });

			const trimAuto = startShift !== 0 && luma.getTimingIntent().length === "auto" && !context.hasKnownLength(luma);
			if (atStart && (atEnd || trimAuto)) {
				const trim = startShift === 0 ? undefined : luma.getStartTrim(startShift)?.trim;
				const resize = new ResizeClipCommand(at.trackIndex, at.clipIndex, trimAuto ? "auto" : newLength, trim);
				return startShift === 0 ? [resize] : [move(newStart), resize];
			}
			if (atStart && startShift !== 0) return [move(newStart)];
			if (atEnd && endShift !== 0) return [move(sec(Math.max(0, Math.round((luma.getStart() + endShift) * 1e6) / 1e6)))];
			return [];
		});
}
