import type { EditDocument } from "@core/edit-document";
import { type SplitInput, planSplit } from "@core/editing/split-plan";
import { EditEvent } from "@core/events/edit-events";
import { isPendingAiAsset } from "@core/shared/ai-asset-utils";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { generateUuid } from "@core/shared/utils";
import { type Seconds, sec } from "@core/timing/types";
import type { Clip } from "@schemas";

import { isAliasReferenced } from "./alias-reference-utils";
import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

export const TIMING_PATHS = ["start", "length", "asset.trim"];

/**
 * Everything `planSplit` needs to split the clip with `clipId` at `cut`, or null when there is no such clip.
 */
export function readSplitInput(context: CommandContext, clipId: string, cut: Seconds): SplitInput | null {
	const document = context.getDocument();
	const found = document?.getClipById(clipId);
	const player = context.getPlayerByClipId(clipId);
	if (!document || !found || !player) return null;

	const session = context.getEditSession();
	const lumaId = session.getLumaClipIdForContent(clipId);
	const lumaClip = lumaId ? document.getClipById(lumaId)?.clip : undefined;
	const lumaPlayer = lumaId ? context.getPlayerByClipId(lumaId) : null;
	const isBound = (id: string): boolean => TIMING_PATHS.some(path => context.getClipBinding(id, path));

	return {
		clip: document.templateOf(found.clip),
		resolved: player.clipConfiguration,
		cut,
		frame: sec(1 / context.getOutputFps()),
		isReferenced: [found.clip.alias, lumaClip?.alias].some(alias => alias !== undefined && isAliasReferenced(document, alias)),
		isGenerating: session.getClipGenerationState(clipId) !== undefined || isPendingAiAsset(player.clipConfiguration.asset),
		isTimingBound: isBound(clipId) || (lumaId !== null && isBound(lumaId)),
		startTrim: t => player.getStartTrim(t)?.trim ?? null,
		luma:
			lumaClip && lumaPlayer
				? { clip: document.templateOf(lumaClip), resolved: lumaPlayer.clipConfiguration, startTrim: t => lumaPlayer.getStartTrim(t)?.trim ?? null }
				: undefined
	};
}

interface SplitPart {
	id: string;
	secondId: string;
	original: Clip;
	first: Clip;
	second: Clip;
}

function splitPart(document: EditDocument, id: string, changes: Partial<Clip>, second: Clip, secondId: string): SplitPart {
	const original = document.templateOf(document.getClipById(id)!.clip);
	const first = Object.fromEntries(Object.entries({ ...original, ...changes }).filter(([, value]) => value !== undefined)) as Clip;
	return { id, secondId, original, first, second: { ...second, id: secondId } };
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
 * Splits a clip in two at a timeline time, along with its attached luma. The first half keeps the clip's id.
 */
export class SplitClipCommand implements EditCommand {
	readonly name = "splitClip";
	private readonly secondId = generateUuid();
	private readonly lumaSecondId = generateUuid();
	private parts: SplitPart[] | null = null;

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
			const lumaId = context.getEditSession().getLumaClipIdForContent(this.clipId);
			if (lumaId && plan.lumaFirst && plan.lumaSecond) {
				this.parts.push(splitPart(document, lumaId, plan.lumaFirst, plan.lumaSecond, this.lumaSecondId));
			}
		}

		const held = this.parts.map(({ id }) => document.getClipById(id)!.clip);
		for (const part of this.parts) {
			const { trackIndex, clipIndex } = locate(document, part.id);
			// The half binds the placeholders it's written with. A field it gave to the other half would come back with its value.
			document.clearClipBindings(part.id);
			document.replaceClipProperties(trackIndex, clipIndex, part.first);
			part.secondId = (context.documentAddClip(trackIndex, part.second, clipIndex + 1) as { id: string }).id;
		}
		const [half, matteHalf] = this.parts;
		if (matteHalf) context.getEditSession().setLumaContentRelationship(matteHalf.secondId, half.secondId);

		context.resolve();
		context.updateDuration();

		for (const [index, part] of this.parts.entries()) {
			emitUpdated(context, document, part.id, held[index], part.first);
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
			return at;
		});
		for (const part of this.parts) {
			const at = locate(document, part.id);
			document.replaceClipProperties(at.trackIndex, at.clipIndex, part.original);
		}
		if (this.parts[1]) context.getEditSession().clearLumaContentRelationship(this.parts[1].secondId);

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
