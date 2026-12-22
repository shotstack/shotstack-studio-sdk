import { type MergeFieldBinding, holdsBinding } from "@core/edit-document";
import { EditEvent } from "@core/events/edit-events";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { getNestedValue } from "@core/shared/utils";
import type { Clip, ResolvedClip } from "@schemas";

import { type EditCommand, type CommandContext, type CommandResult, CommandSuccess, CommandNoop } from "./types";

type ClipType = ResolvedClip;

export interface SetUpdatedClipOptions {
	trackIndex?: number;
	clipIndex?: number;
	/** Keep exported placeholders and live resolution attached across property renames. */
	bindingPathMoves?: Readonly<Record<string, string>>;
	/** Bindings the update writes, by property path; null clears one */
	bindings?: Readonly<Record<string, MergeFieldBinding | null>>;
}

/**
 * Command to update a clip's full configuration.
 */
export class SetUpdatedClipCommand implements EditCommand {
	readonly name = "setUpdatedClip";

	private clipId: string | null = null;
	private storedInitialConfig: ClipType | null = null;
	private storedFinalConfig: ClipType | null = null;
	/** What an undo and a redo write: placeholders, as a merge field's value can have changed by then */
	private initialTemplate: Clip | null = null;
	private finalTemplate: Clip | null = null;
	private storedInitialBindings: Map<string, MergeFieldBinding> = new Map();
	private previousDocClip: Clip | null = null;
	private trackIndex: number;
	private clipIndex: number;
	private bindingPathMoves: Readonly<Record<string, string>>;
	private bindings: Readonly<Record<string, MergeFieldBinding | null>>;

	constructor(
		private initialClipConfig: ClipType | null,
		private finalClipConfig: ClipType | null,
		options?: SetUpdatedClipOptions
	) {
		this.trackIndex = options?.trackIndex ?? -1;
		this.clipIndex = options?.clipIndex ?? -1;
		this.bindingPathMoves = options?.bindingPathMoves ?? {};
		this.bindings = options?.bindings ?? {};
	}

	async execute(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("SetUpdatedClipCommand.execute: context is required");

		const doc = context.getDocument();
		if (!doc) throw new Error("SetUpdatedClipCommand.execute: document is required");

		// Get player to determine indices if not provided
		const player = context.getClipAt(this.trackIndex, this.clipIndex);
		if (!player) {
			return CommandNoop(`Invalid clip at ${this.trackIndex}/${this.clipIndex}`);
		}

		// Store for undo (only on first execute - don't overwrite on redo)
		this.clipId = player.clipId;
		if (!this.storedInitialConfig) {
			this.storedInitialConfig = this.initialClipConfig ? structuredClone(this.initialClipConfig) : structuredClone(player.clipConfiguration);
		}
		if (!this.storedFinalConfig) {
			this.storedFinalConfig = this.finalClipConfig ? structuredClone(this.finalClipConfig) : structuredClone(player.clipConfiguration);
		}
		if (this.clipId) this.initialTemplate ??= doc.getTemplateClip(this.clipId);

		// Capture document clip BEFORE mutation (source of truth for SDK events)
		const docClip = context.getDocumentClip(
			this.trackIndex >= 0 ? this.trackIndex : player.layer - 1,
			this.clipIndex >= 0 ? this.clipIndex : (context.getTracks()[player.layer - 1]?.indexOf(player) ?? -1)
		);
		this.previousDocClip = docClip ? structuredClone(docClip) : null;

		// Save bindings before modification (for undo) - read from document (source of truth)
		const docBindings = this.clipId ? context.getClipBindings(this.clipId) : undefined;
		this.storedInitialBindings = docBindings ? new Map(docBindings) : new Map();
		const movedBindings = new Map<string, MergeFieldBinding>();
		for (const [from, to] of Object.entries(this.bindingPathMoves)) {
			const binding = docBindings?.get(from);
			if (binding) movedBindings.set(to, binding);
		}

		// Use provided indices or calculate from player
		const trackIndex = this.trackIndex >= 0 ? this.trackIndex : player.layer - 1;
		const clipIndex = this.clipIndex >= 0 ? this.clipIndex : (context.getTracks()[trackIndex]?.indexOf(player) ?? -1);

		// Replace all clip properties with the final configuration.
		const configToApply = this.finalTemplate ?? this.storedFinalConfig ?? this.finalClipConfig;
		if (configToApply) {
			doc.replaceClipProperties(trackIndex, clipIndex, configToApply as unknown as Partial<Clip>);
		}

		// Reconciler handles player updates
		context.resolve();

		// Detect broken bindings - the document holds neither the merge field's placeholder nor its value
		const written = context.getDocumentClip(trackIndex, clipIndex);
		for (const [path, binding] of this.storedInitialBindings) {
			if (!holdsBinding(getNestedValue(written, path), binding) && this.clipId) context.removeClipBinding(this.clipId, path);
		}
		if (this.clipId) {
			for (const from of Object.keys(this.bindingPathMoves)) context.removeClipBinding(this.clipId, from);
			for (const [to, binding] of movedBindings) context.setClipBinding(this.clipId, to, binding);
			for (const [path, binding] of Object.entries(this.bindings)) {
				if (binding) context.setClipBinding(this.clipId, path, binding);
				else context.removeClipBinding(this.clipId, path);
			}
			this.finalTemplate ??= doc.getTemplateClip(this.clipId);
		}

		// Check if asset src changed (fallback to constructor params for redo case)
		const initialConfig = this.storedInitialConfig ?? this.initialClipConfig;
		const finalConfig = this.storedFinalConfig ?? this.finalClipConfig;
		const previousAsset = initialConfig?.asset as { src?: string } | undefined;
		const currentAsset = finalConfig?.asset as { src?: string } | undefined;

		if (previousAsset?.src !== currentAsset?.src) {
			// Asset changed - if clip has "auto" length, re-resolve it
			const currentPlayer = context.getClipAt(trackIndex, clipIndex);
			if (currentPlayer) {
				const intent = currentPlayer.getTimingIntent();
				if (intent.length === "auto") {
					await context.resolveClipAutoLength(currentPlayer);
				}
			}
		}

		// Get document clip AFTER mutation (source of truth for SDK events)
		const currentDocClip = context.getDocumentClip(trackIndex, clipIndex);
		if (!this.previousDocClip || !currentDocClip)
			throw new Error(`SetUpdatedClipCommand: document clip not found after mutation at ${trackIndex}/${clipIndex}`);

		context.emitEvent(EditEvent.ClipUpdated, {
			previous: { clip: stripInternalProperties(this.previousDocClip), trackIndex, clipIndex },
			current: { clip: stripInternalProperties(currentDocClip), trackIndex, clipIndex }
		});

		return CommandSuccess();
	}

	async undo(context?: CommandContext): Promise<CommandResult> {
		if (!context) throw new Error("SetUpdatedClipCommand.undo: context is required");

		// Use stored config if execute() was called, otherwise use constructor params
		// A committed transaction records its command without running it
		const configToRestore = this.storedInitialConfig ?? this.initialClipConfig;
		if (!configToRestore) return CommandNoop("No stored initial config");

		const doc = context.getDocument();
		if (!doc) throw new Error("SetUpdatedClipCommand.undo: document is required");

		// Get player by ID or indices
		const player = this.clipId ? context.getPlayerByClipId(this.clipId) : context.getClipAt(this.trackIndex, this.clipIndex);

		if (!player) return CommandNoop(`Clip not found for undo`);

		// Use provided indices or calculate from player
		const trackIndex = this.trackIndex >= 0 ? this.trackIndex : player.layer - 1;
		const clipIndex = this.clipIndex >= 0 ? this.clipIndex : (context.getTracks()[trackIndex]?.indexOf(player) ?? -1);

		// Capture document clip BEFORE undo mutation (source of truth for SDK events)
		const currentDocClip = structuredClone(context.getDocumentClip(trackIndex, clipIndex));

		// Replace all clip properties with the initial configuration.
		doc.replaceClipProperties(trackIndex, clipIndex, this.initialTemplate ?? (configToRestore as unknown as Partial<Clip>));

		// Reconciler handles player updates
		context.resolve();

		// Restore saved bindings (document = source of truth)
		if (this.clipId) {
			const docBindings = new Map(this.storedInitialBindings);
			if (docBindings.size > 0) {
				const document = context.getDocument();
				document?.setClipBindingsForClip(this.clipId, docBindings);
			} else {
				context.getDocument()?.clearClipBindings(this.clipId);
			}
		}

		// Check if asset src changed (reverse direction)
		// Use stored config if execute() was called, otherwise use constructor params
		const configApplied = this.storedFinalConfig ?? this.finalClipConfig;
		const previousAsset = configApplied?.asset as { src?: string } | undefined;
		const currentAsset = configToRestore?.asset as { src?: string } | undefined;

		if (previousAsset?.src !== currentAsset?.src) {
			// Asset changed - if clip has "auto" length, re-resolve it
			const currentPlayer = context.getClipAt(trackIndex, clipIndex);
			if (currentPlayer) {
				const intent = currentPlayer.getTimingIntent();
				if (intent.length === "auto") {
					await context.resolveClipAutoLength(currentPlayer);
				}
			}
		}

		// Get document clip AFTER undo mutation (restored state)
		const restoredDocClip = context.getDocumentClip(trackIndex, clipIndex);
		if (!currentDocClip || !restoredDocClip) {
			throw new Error(`SetUpdatedClipCommand: document clip not found after undo at ${trackIndex}/${clipIndex}`);
		}

		context.emitEvent(EditEvent.ClipUpdated, {
			previous: { clip: stripInternalProperties(currentDocClip), trackIndex, clipIndex },
			current: { clip: stripInternalProperties(restoredDocClip), trackIndex, clipIndex }
		});

		return CommandSuccess();
	}

	dispose(): void {
		this.clipId = null;
		this.storedInitialConfig = null;
		this.storedFinalConfig = null;
		this.initialTemplate = null;
		this.finalTemplate = null;
		this.storedInitialBindings.clear();
		this.previousDocClip = null;
	}
}
