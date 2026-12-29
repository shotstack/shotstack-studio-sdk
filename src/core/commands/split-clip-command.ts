import type { Player } from "@canvas/players/player";
import type { EditDocument, MergeFieldBinding } from "@core/edit-document";
import { type SplitInput, isInsideClip, planSplit } from "@core/editing/split-plan";
import { EditEvent } from "@core/events/edit-events";
import { isPendingAiAsset } from "@core/shared/ai-asset-utils";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { generateUuid, getNestedValue } from "@core/shared/utils";
import { type Seconds, sec } from "@core/timing/types";
import type { Clip } from "@schemas";

import { isAliasReferenced } from "./alias-reference-utils";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export const TIMING_PATHS = ["start", "length", "asset.trim"];

/** The clip's lumas that a cut goes through, and those that play after it. One that ends within a frame of the cut isn't cut. */
function lumasAtCut(context: CommandContext, clip: Player, cut: Seconds): { cutThrough: Player[]; after: Player[] } {
	const lumas = context.getEditSession().getLumasForClip(clip);
	const cutThrough = lumas.filter(luma => isInsideClip(luma.getStart(), luma.getLength(), cut, 1 / context.getOutputFps()));
	const after = lumas.filter(luma => !cutThrough.includes(luma) && luma.getStart() + luma.getLength() / 2 > cut);
	return { cutThrough, after };
}

/**
 * Everything `planSplit` needs to split the clip with `clipId` at `cut`, or null when there is no such clip.
 */
export function readSplitInput(context: CommandContext, clipId: string, cut: Seconds): SplitInput | null {
	const document = context.getDocument();
	const found = document?.getClipById(clipId);
	const player = context.getPlayerByClipId(clipId);
	if (!document || !found || !player) return null;

	const lumas = lumasAtCut(context, player, cut).cutThrough.flatMap(luma => {
		const lumaClip = luma.clipId ? document.getClipById(luma.clipId)?.clip : undefined;
		return lumaClip
			? {
					clip: structuredClone(lumaClip),
					resolved: luma.clipConfiguration,
					unmeasured: lumaClip.length === "auto" && !context.hasKnownLength(luma),
					startTrim: (t: Seconds) => luma.getStartTrim(t)?.trim ?? null
				}
			: [];
	});
	const clips = [found.clip, ...lumas.map(luma => luma.clip)];
	const isBound = ({ id }: { id?: string }): boolean => id !== undefined && TIMING_PATHS.some(path => context.getClipBinding(id, path));

	return {
		clip: structuredClone(found.clip),
		resolved: player.clipConfiguration,
		cut,
		frame: sec(1 / context.getOutputFps()),
		isReferenced: clips.some(({ alias }) => alias !== undefined && isAliasReferenced(document, alias)),
		isGenerating: context.getEditSession().getClipGenerationState(clipId) !== undefined || isPendingAiAsset(player.clipConfiguration.asset),
		isTimingBound: clips.some(isBound),
		startTrim: t => player.getStartTrim(t)?.trim ?? null,
		lumas
	};
}

type Bindings = Map<string, MergeFieldBinding>;

interface SplitPart {
	id: string;
	secondId: string;
	original: Clip;
	first: Clip;
	second: Clip;
	bindings: Bindings;
}

// A binding follows a half only where the split left its value alone; toJSON would otherwise write a stale placeholder back
const keptBindings = ({ bindings, original }: SplitPart, half: Clip): Bindings =>
	new Map([...bindings].filter(([path]) => getNestedValue(half, path) === getNestedValue(original, path)));

function splitPart(document: EditDocument, id: string, changes: Partial<Clip>, second: Clip, secondId: string): SplitPart {
	const original = structuredClone(document.getClipById(id)!.clip);
	const first = Object.fromEntries(Object.entries({ ...original, ...changes }).filter(([, value]) => value !== undefined)) as Clip;
	return { id, secondId, original, first, second: { ...second, id: secondId }, bindings: new Map(document.getClipBindings(id)) };
}

function locate(document: EditDocument, clipId: string): { trackIndex: number; clipIndex: number } {
	const found = document.getClipById(clipId);
	if (!found) throw new Error(`SplitClipCommand: clip ${clipId} not found`);
	return { trackIndex: found.trackIndex, clipIndex: found.clipIndex };
}

function emitUpdated(context: CommandContext, document: EditDocument, clipId: string, previous: Clip, current: Clip): void {
	const at = locate(document, clipId);
	context.emitEvent(EditEvent.ClipUpdated, {
		previous: { clip: stripInternalProperties(previous), ...at },
		current: { clip: stripInternalProperties(current), ...at }
	});
}

/**
 * Splits a clip in two at a timeline time, along with any luma the cut goes through. The first half keeps the clip's id.
 */
export class SplitClipCommand implements EditCommand {
	readonly name = "splitClip";
	private readonly secondId = generateUuid();
	private parts: SplitPart[] | null = null;
	/** The uncut lumas that mask the second half */
	private movedLumaIds: string[] = [];

	constructor(
		private readonly clipId: string,
		private readonly cut: Seconds
	) {}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("SplitClipCommand.execute: context is required");
		const document = context.getDocument();
		if (!document) throw new Error("SplitClipCommand: no document");

		if (!this.parts) {
			const input = readSplitInput(context, this.clipId, this.cut);
			if (!input) return CommandNoop(`No clip with id ${this.clipId}`);
			const plan = planSplit(input);
			if ("refused" in plan) return CommandNoop(plan.refused);

			this.parts = [splitPart(document, this.clipId, plan.first, plan.second, this.secondId)];
			for (const [i, { clip }] of (input.lumas ?? []).entries()) {
				this.parts.push(splitPart(document, (clip as { id: string }).id, plan.lumas[i].first, plan.lumas[i].second, generateUuid()));
			}
			const player = context.getPlayerByClipId(this.clipId);
			this.movedLumaIds = player ? lumasAtCut(context, player, this.cut).after.flatMap(luma => luma.clipId ?? []) : [];
		}

		for (const part of this.parts) {
			const { trackIndex, clipIndex } = locate(document, part.id);
			document.replaceClipProperties(trackIndex, clipIndex, part.first);
			document.setClipBindingsForClip(part.id, keptBindings(part, part.first));
			context.documentAddClip(trackIndex, part.second, clipIndex + 1);
			document.setClipBindingsForClip(part.secondId, keptBindings(part, part.second));
		}
		const session = context.getEditSession();
		for (const { secondId } of this.parts.slice(1)) session.setLumaContentRelationship(secondId, this.secondId);
		for (const lumaId of this.movedLumaIds) session.setLumaContentRelationship(lumaId, this.secondId);

		context.resolve();
		context.updateDuration();

		for (const part of this.parts) {
			emitUpdated(context, document, part.id, part.original, part.first);
			context.emitEvent(EditEvent.ClipAdded, locate(document, part.secondId));
		}
		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("SplitClipCommand.undo: context is required");
		if (!this.parts) return CommandNoop("Nothing to undo");
		const document = context.getDocument();
		if (!document) throw new Error("SplitClipCommand.undo: no document");

		const selected = context.getSelectedClip();
		if (selected && this.parts.some(part => part.secondId === selected.clipId)) {
			context.setSelectedClip(null);
			context.emitEvent(EditEvent.SelectionCleared);
		}

		const removed = [...this.parts].reverse().map(part => {
			const at = locate(document, part.secondId);
			context.clearClipError(at.trackIndex, at.clipIndex);
			document.removeClip(at.trackIndex, at.clipIndex);
			document.clearClipBindings(part.secondId);
			return at;
		});
		for (const part of this.parts) {
			const at = locate(document, part.id);
			document.replaceClipProperties(at.trackIndex, at.clipIndex, part.original);
			document.setClipBindingsForClip(part.id, part.bindings);
		}
		const session = context.getEditSession();
		for (const { secondId } of this.parts.slice(1)) session.clearLumaContentRelationship(secondId);
		for (const lumaId of this.movedLumaIds) session.setLumaContentRelationship(lumaId, this.clipId);

		context.resolve();
		context.updateDuration();

		for (const at of removed) context.emitEvent(EditEvent.ClipDeleted, at);
		for (const part of this.parts) emitUpdated(context, document, part.id, part.first, part.original);
		return CommandSuccess();
	}

	dispose(): void {
		this.parts = null;
	}
}
