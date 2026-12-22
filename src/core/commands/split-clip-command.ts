import type { EditDocument, MergeFieldBinding } from "@core/edit-document";
import { type SplitInput, planSplit } from "@core/editing/split-plan";
import { EditEvent } from "@core/events/edit-events";
import { isPendingAiAsset } from "@core/shared/ai-asset-utils";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { generateUuid, getNestedValue } from "@core/shared/utils";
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
	const original = document.templateOf(document.getClipById(id)!.clip);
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
			// The bindings go first: writing a clip records what its fields show
			document.setClipBindingsForClip(part.id, keptBindings(part, part.first));
			document.replaceClipProperties(trackIndex, clipIndex, part.first);
			document.setClipBindingsForClip(part.secondId, keptBindings(part, part.second));
			context.documentAddClip(trackIndex, part.second, clipIndex + 1);
		}
		if (this.parts.length > 1) context.getEditSession().setLumaContentRelationship(this.lumaSecondId, this.secondId);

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
			document.clearClipBindings(part.secondId);
			return at;
		});
		for (const part of this.parts) {
			const at = locate(document, part.id);
			document.setClipBindingsForClip(part.id, part.bindings);
			document.replaceClipProperties(at.trackIndex, at.clipIndex, part.original);
		}
		if (this.parts.length > 1) context.getEditSession().clearLumaContentRelationship(this.lumaSecondId);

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
