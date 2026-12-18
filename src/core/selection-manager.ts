/**
 * SelectionManager - Manages clip selection and clipboard state.
 * Handles selection state, clipboard operations, and related events.
 */

import type { Player } from "@canvas/players/player";
import { clipToJsonString } from "@core/clipboard/clip-json";
import { pasteClipAt } from "@core/clipboard/paste-dispatcher";
import { writeSystemClipboardText } from "@core/clipboard/system-clipboard";
import { EditEvent } from "@core/events/edit-events";
import type { ResolvedClip, Clip } from "@core/schemas";
import { stripInternalProperties } from "@core/shared/clip-utils";
import type { Seconds } from "@core/timing/types";

import type { Edit } from "./edit-session";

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

	constructor(private readonly edit: Edit) {}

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
		const clip = this.edit.getDocumentClip(indices.trackIndex, indices.clipIndex);
		if (clip) {
			this.edit.getInternalEvents().emit(EditEvent.ClipSelected, {
				clip: stripInternalProperties(clip),
				...indices
			});
		}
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
	 * Check if a specific player is selected.
	 */
	isPlayerSelected(player: Player): boolean {
		if (this.edit.isInExportMode()) return false;
		return this.selected.includes(player);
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
	 * Set the selected player directly (for internal use by commands).
	 */
	setSelectedClip(clip: Player | null): void {
		this.select(clip ? [clip] : []);
	}

	private select(players: Player[]): void {
		this.selected = players;
		this.edit.editorState.set({ selection: players.flatMap(player => player.clipId ?? []) });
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
	pasteClip(start: Seconds): Promise<void> {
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
