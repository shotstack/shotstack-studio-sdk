/**
 * SelectionManager - Manages clip selection and clipboard state.
 * Handles selection state, clipboard operations, and related events.
 */

import type { Player } from "@canvas/players/player";
import { clipToJsonString } from "@core/clipboard/clip-json";
import { pasteClipAt } from "@core/clipboard/paste-dispatcher";
import { writeSystemClipboardText } from "@core/clipboard/system-clipboard";
import type { CommandResult } from "@core/commands/types";
import { EditEvent } from "@core/events/edit-events";
import type { ResolvedClip, Clip } from "@core/schemas";
import { stripInternalProperties } from "@core/shared/clip-utils";
import type { Seconds } from "@core/timing/types";

import type { Edit } from "./edit-session";
import type { EditorState } from "./editor-state";
import { same } from "./transactions";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CopiedClip {
	trackIndex: number;
	clipConfiguration: ResolvedClip;
}

export interface SelectedClipInfo {
	trackIndex: number;
	clipIndex: number;
	player: Player;
}

// ─── SelectionManager ─────────────────────────────────────────────────────────

export class SelectionManager {
	/** The clip selected last leads: the toolbars and handles show it. */
	private selected: Player[] = [];
	private copiedClip: CopiedClip | null = null;
	/** Where the leading clip was as last told. A command that moves it tells of it itself. */
	private place: { trackIndex: number; clipIndex: number } | null = null;

	constructor(private readonly edit: Edit) {
		edit.getInternalEvents().on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => {
			this.place = { trackIndex, clipIndex };
		});
	}

	// ─── Selection ────────────────────────────────────────────────────────────

	/**
	 * Select a clip by track and clip index.
	 */
	selectClip(trackIndex: number, clipIndex: number): void {
		const player = this.edit.getPlayerClip(trackIndex, clipIndex);
		if (player) this.selectPlayers([player]);
	}

	selectPlayers(players: Player[]): void {
		const last = players[players.length - 1];
		const indices = last && this.findClipIndices(last);
		if (!indices) {
			this.clearSelection();
			return;
		}
		this.select(players);
		this.tell(indices);
	}

	private tell(indices: { trackIndex: number; clipIndex: number }): void {
		const clip = this.edit.getDocumentClip(indices.trackIndex, indices.clipIndex);
		if (clip) {
			this.edit.getInternalEvents().emit(EditEvent.ClipSelected, {
				clip: stripInternalProperties(clip),
				...indices
			});
		}
	}

	/**
	 * Keeps the selection on its clips through a change to the edit, which can move the one that leads, give it a new player or take it
	 * out. A refused change can have selected others, so it gives what was selected before it. A new player in the same place isn't
	 * told of: views find the clip by its id, and the toolbars close their popups when told.
	 */
	followEdit({ selection: clipIds, heldTool }: Pick<EditorState, "selection" | "heldTool"> = this.edit.editorState.get()): void {
		const told = this.getSelectedClip();
		if (!told && clipIds.length === 0) return;
		this.selected = clipIds.flatMap(clipId => this.edit.getPlayerByClipId(clipId) ?? []);
		const lead = this.getSelectedClip();
		const indices = lead && lead.clipId === clipIds[clipIds.length - 1] && this.findClipIndices(lead);
		if (!indices) {
			this.clearSelection();
			return;
		}
		const { editorState } = this.edit;
		editorState.set({ selection: this.selected.flatMap(({ clipId }) => clipId ?? []), heldTool: editorState.get().heldTool ?? heldTool });
		if (!same(indices, this.place)) this.tell(indices);
	}

	/**
	 * Select a player directly.
	 */
	selectPlayer(player: Player): void {
		const indices = this.findClipIndices(player);
		if (indices) {
			this.selectClip(indices.trackIndex, indices.clipIndex);
		}
	}

	/**
	 * Clear the current selection.
	 */
	clearSelection(): void {
		this.select([]);
		this.edit.getInternalEvents().emit(EditEvent.SelectionCleared);
	}

	/**
	 * Check if a specific clip is selected by indices.
	 */
	isClipSelected(trackIndex: number, clipIndex: number): boolean {
		const player = this.edit.getTracks()[trackIndex]?.[clipIndex];
		return Boolean(player) && this.selected.includes(player);
	}

	/**
	 * Get information about the selected clip.
	 */
	getSelectedClipInfo(): SelectedClipInfo | null {
		const player = this.getSelectedClip();
		if (!player) return null;

		const trackIndex = player.layer - 1;
		const tracks = this.edit.getTracks();
		const track = tracks[trackIndex];
		if (!track) return null; // Track was deleted

		const clipIndex = track.indexOf(player);
		return { trackIndex, clipIndex, player };
	}

	/**
	 * Get the selected player (for internal use).
	 */
	getSelectedClip(): Player | null {
		return this.selected[this.selected.length - 1] ?? null;
	}

	/**
	 * Selects the clip a command moved, or none. A clip that leads already keeps its held tool, and the one selected clip, moved within
	 * its place, isn't told of.
	 */
	setSelectedClip(clip: Player | null): void {
		const { selection, heldTool } = this.edit.editorState.get();
		// A later step of the command can have given the clip a new player
		const player = clip?.clipId ? this.edit.getPlayerByClipId(clip.clipId) : null;
		const leads = player !== null && player.clipId === selection[selection.length - 1];
		this.select(player ? [player] : [], leads ? heldTool : null);
		const indices = player && this.findClipIndices(player);
		if (indices && !(leads && selection.length === 1 && same(indices, this.place))) this.tell(indices);
	}

	/** A held tool ends with each select or clear, of the same clip too, and in this write so a hold made on hearing of it stands */
	private select(players: Player[], heldTool: string | null = null): void {
		this.selected = players;
		this.edit.editorState.set({ selection: players.flatMap(player => player.clipId ?? []), heldTool });
	}

	// ─── Clipboard ────────────────────────────────────────────────────────────

	/**
	 * Copy a clip to the clipboard.
	 */
	copyClip(trackIdx: number, clipIdx: number): void {
		const clip = this.edit.getResolvedClip(trackIdx, clipIdx);
		if (!clip) return;

		this.copiedClip = {
			trackIndex: trackIdx,
			clipConfiguration: structuredClone(clip)
		};
		this.edit.getInternalEvents().emit(EditEvent.ClipCopied, { trackIndex: trackIdx, clipIndex: clipIdx });
		writeSystemClipboardText(clipToJsonString(clip as unknown as Clip)).catch(() => undefined);
	}

	/**
	 * Paste the copied clip at `start`.
	 */
	pasteClip(start: Seconds): Promise<CommandResult | void> {
		if (!this.copiedClip) return Promise.resolve();

		return pasteClipAt(this.edit, this.copiedClip.trackIndex, this.copiedClip.clipConfiguration, start);
	}

	/**
	 * Check if there is a clip in the clipboard.
	 */
	hasCopiedClip(): boolean {
		return this.copiedClip !== null;
	}

	// ─── Helpers ──────────────────────────────────────────────────────────────

	/**
	 * Find the track and clip indices for a given player.
	 */
	findClipIndices(player: Player): { trackIndex: number; clipIndex: number } | null {
		const tracks = this.edit.getTracks();
		for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) {
			const clipIndex = tracks[trackIndex].indexOf(player);
			if (clipIndex !== -1) {
				return { trackIndex, clipIndex };
			}
		}
		return null;
	}
}
