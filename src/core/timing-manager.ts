/**
 * TimingManager - Handles async timing resolution and propagation.
 */

import { type Player, PlayerType } from "@canvas/players/player";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import { toLoadUrl } from "@core/shared/utils";
import { autoLength, calculateTimelineEnd, mediaSrc, probeMediaDuration, resolveAutoStart, resolveEndLength } from "@core/timing/resolver";
import { type Seconds, isAliasReference } from "@core/timing/types";
import type { Asset } from "@schemas";

import type { Edit } from "./edit-session";

/** The file whose length a clip's is, where it's "auto" */
const autoSrc = (clip: Player): string | undefined => (clip.getTimingIntent().length === "auto" ? mediaSrc(clip.clipConfiguration.asset) : undefined);

// ─── TimingManager ────────────────────────────────────────────────────────────

export class TimingManager {
	/** Measured media durations by src, so every resolve gives an "auto" length its media's duration */
	readonly mediaDurations = new Map<string, number>();

	/** The probes under way by src and deadline, so that all who ask at once and wait as long share one */
	private readonly probes = new Map<string, Promise<number | null | "timeout">>();

	/** Set while load creates its players, since load resolves once they have all loaded */
	loading = false;

	/** The files that couldn't be read as the edit loaded, by the clips whose length they are, and how long each plays until the next clip */
	private unread = new Map<string, { src: string; lasts?: number }>();

	private readonly offPlayerLoaded: () => void;

	constructor(private readonly edit: Edit) {
		this.offPlayerLoaded = edit.getInternalEvents().on(InternalEvent.PlayerLoaded, ({ player }) => this.recordSourceDuration(player));
	}

	dispose(): void {
		this.offPlayerLoaded();
	}

	/** Record the duration a loaded player reports, so "auto" lengths on its src take it without a probe. */
	private recordSourceDuration(player: Player): void {
		const src = mediaSrc(player.clipConfiguration.asset);
		const duration = player.getSourceDuration();
		if (src !== undefined && duration !== null && Number.isFinite(duration)) this.recordDuration(src, duration);
	}

	/** Keeps which "auto" lengths of a loaded edit are still a stand-in */
	noteUnread(): void {
		this.unread.clear();
		this.edit.getTracks().forEach(track => {
			let next: number | undefined;
			const fromLast = [...track].sort((a, b) => b.getStart() - a.getStart());
			fromLast.forEach(clip => {
				const src = autoSrc(clip);
				const isUnread = src !== undefined && !this.mediaDurations.has(src);
				const lasts = isUnread && next !== undefined ? next - clip.getStart() : undefined;
				if (isUnread) this.unread.set(clip.clipId!, { src, lasts });
				if (clip.playerType === PlayerType.Luma) return;
				// An "auto" start goes by the stand-in for the length before it
				next = next !== undefined && clip.getTimingIntent().start === "auto" ? next - (lasts ?? clip.getLength()) : clip.getStart();
			});
		});
	}

	/** How long an "auto" clip that the edit came with was saved to play, while its file can't be read */
	savedLength(clipId: string): number | undefined {
		const { src, lasts } = this.unread.get(clipId) ?? {};
		const clip = this.edit.getDocument()?.getClipById(clipId)?.clip;
		if (!src || this.mediaDurations.has(src) || clip?.length !== "auto") return undefined;
		return this.edit.resolveMergeFields(mediaSrc(clip.asset) ?? "") === src ? lasts : undefined;
	}

	private recordDuration(src: string, duration: number): void {
		if (this.mediaDurations.has(src)) return;
		this.mediaDurations.set(src, duration);
		if (this.loading) return;

		const followers = this.edit
			.getTracks()
			.flat()
			.filter(clip => autoSrc(clip) === src);
		if (followers.length === 0) return;
		// The length is known by then, so its asker isn't told
		try {
			// The edit was saved with this length, so it's no change
			if (followers.some(({ clipId }) => this.unread.get(clipId!)?.src === src)) this.edit.forgetMoved(src);
			this.edit.resolve();
			this.edit.fitLate();
			this.edit.getInternalEvents().emit(EditEvent.TimelineUpdated, { current: this.edit.getEdit() });
		} catch (error) {
			console.warn("A listener failed on a file's length:", error);
		}
	}

	/** How long a file lasts in seconds, or undefined when it can't be read. "auto" lengths on it take what this finds. */
	async measure(src: string): Promise<number | undefined> {
		if (!this.mediaDurations.has(src)) {
			const duration = await this.probe(src);
			if (typeof duration === "number") this.recordDuration(src, duration);
		}
		return this.mediaDurations.get(src);
	}

	private probe(src: string, deadlineMs?: number): Promise<number | null | "timeout"> {
		const key = `${deadlineMs} ${src}`;
		const begun = this.probes.get(key);
		if (begun) return begun;
		const probe = probeMediaDuration(src, deadlineMs)
			.then(async duration => {
				if (typeof duration !== "number" || Number.isFinite(duration)) return duration;
				// A recording made in the browser doesn't say how long it is
				return (await this.edit.files.wave(src))?.length ?? null;
			})
			.finally(() => this.probes.delete(key));
		this.probes.set(key, probe);
		return probe;
	}

	// ─── Full Resolution ─────────────────────────────────────────────────────

	/** An "auto" length for `asset`, probing its media the first time its src is seen. */
	async measureAutoLength(asset: Asset, clipId?: string | null): Promise<Seconds> {
		const src = mediaSrc(asset);
		const player = clipId ? this.edit.getPlayerByClipId(clipId) : null;
		if (src !== undefined && !this.mediaDurations.has(src)) {
			const loadKey = asset.type === "video" && clipId ? `${clipId}:${toLoadUrl(src)}` : src;
			const loadFailed = player && this.edit.assetLoader.loadTracker.registry?.[loadKey]?.status === "failed";
			const duration = await this.probe(src, loadFailed ? 5000 : undefined);
			const indices = player && this.edit.findClipIndices(player);
			if (typeof duration === "number" && (!player || indices)) {
				// A host is told of the edit as it is kept, without what a drag shows
				this.edit.withoutPreviews(() => this.recordDuration(src, duration));
			}
			if (duration === "timeout" && !loadFailed && player && indices) {
				const error = `Media duration probe timed out for '${src}'.`;
				player.loadError = error;
				this.edit.getInternalEvents().emit(EditEvent.ClipLoadFailed, { ...indices, error, assetType: asset.type });
			}
		}
		return autoLength(asset, this.mediaDurations);
	}

	/**
	 * Resolve timing for all clips, syncing with the resolver's output.
	 */
	async resolveAllTiming(): Promise<void> {
		const tracks = this.edit.getTracks();
		const autoClips = tracks.flat().filter(player => player.getTimingIntent().length === "auto");
		for (let i = 0; i < autoClips.length; i += 4) {
			await Promise.all(autoClips.slice(i, i + 4).map(player => this.measureAutoLength(player.clipConfiguration.asset, player.clipId)));
			if (tracks !== this.edit.getTracks()) return;
		}

		const resolved = this.edit.getResolvedEdit();

		// Apply resolved timing from the resolver to Players
		for (let trackIdx = 0; trackIdx < tracks.length; trackIdx += 1) {
			const track = tracks[trackIdx];
			const resolvedTrack = resolved.timeline.tracks[trackIdx];

			for (let clipIdx = 0; clipIdx < track.length; clipIdx += 1) {
				const player = track[clipIdx];
				const resolvedClip = resolvedTrack?.clips[clipIdx];

				if (resolvedClip) {
					const intent = player.getTimingIntent();

					// Use resolved values from the resolver
					const resolvedStart = resolvedClip.start;
					const resolvedLength = intent.length === "auto" ? autoLength(player.clipConfiguration.asset, this.mediaDurations) : resolvedClip.length;

					player.setResolvedTiming({ start: resolvedStart, length: resolvedLength });
					resolvedClip.start = resolvedStart;
					resolvedClip.length = resolvedLength;
				}
			}
		}

		const timelineEnd = calculateTimelineEnd(tracks);

		// Resolve "end" clips now that we have the final timeline end
		// (accounts for any "auto" length changes from async resolution above)
		const endLengthClips = this.getEndLengthClips();
		for (const clip of endLengthClips) {
			const currentTiming = clip.getResolvedTiming();
			const endLength = resolveEndLength(currentTiming.start, timelineEnd);
			clip.setResolvedTiming({
				start: currentTiming.start,
				length: endLength
			});

			// Sync resolved edit cache for "end" clips
			const trackIdx = clip.layer - 1;
			const clipIdx = tracks[trackIdx]?.indexOf(clip) ?? -1;
			const endResolvedClip = resolved.timeline.tracks[trackIdx]?.clips[clipIdx];
			if (endResolvedClip) {
				endResolvedClip.start = currentTiming.start;
				endResolvedClip.length = endLength;
			}
		}

		// Reconfigure "end" clips to rebuild keyframes
		for (const clip of endLengthClips) {
			clip.reconfigureAfterRestore();
		}
	}

	// ─── Propagation ─────────────────────────────────────────────────────────

	/**
	 * Propagate timing changes through the track.
	 * Updates "auto" start clips and "end" length clips.
	 */
	propagateTimingChanges(trackIndex: number, startFromClipIndex: number): void {
		const tracks = this.edit.getTracks();
		const track = tracks[trackIndex];
		if (!track) return;

		// Include the clip itself (not just subsequent clips) so auto start on first clip resolves to 0
		for (let i = Math.max(0, startFromClipIndex); i < track.length; i += 1) {
			const clip = track[i];
			if (clip.getTimingIntent().start === "auto") {
				const newStart = resolveAutoStart(trackIndex, i, tracks);
				clip.setResolvedTiming({
					start: newStart,
					length: clip.getLength()
				});
				clip.reconfigureAfterRestore();
			}
		}

		// Propagate alias changes (clips referencing other clips via alias)
		this.propagateAliasChanges();

		const timelineEnd = calculateTimelineEnd(tracks);
		for (const clip of this.getEndLengthClips()) {
			const newLength = resolveEndLength(clip.getStart(), timelineEnd);
			const currentLength = clip.getLength();

			if (Math.abs(newLength - currentLength) > 0.001) {
				clip.setResolvedTiming({
					start: clip.getStart(),
					length: newLength
				});
				clip.reconfigureAfterRestore();
			}
		}

		this.edit.updateTotalDuration();

		// Notify SDK consumers of timeline changes
		this.edit.getInternalEvents().emit(EditEvent.TimelineUpdated, {
			current: this.edit.getEdit()
		});
	}

	/**
	 * Propagate alias changes when a clip's timing changes.
	 *
	 * Delegates to the resolver's output for alias values, then updates Players
	 * that have alias references.
	 */
	private propagateAliasChanges(): void {
		const tracks = this.edit.getTracks();
		const resolved = this.edit.getResolvedEdit();

		// Update Players with alias references using resolved values
		for (let trackIdx = 0; trackIdx < tracks.length; trackIdx += 1) {
			const track = tracks[trackIdx];
			const resolvedTrack = resolved.timeline.tracks[trackIdx];

			for (let clipIdx = 0; clipIdx < track.length; clipIdx += 1) {
				const player = track[clipIdx];
				const resolvedClip = resolvedTrack?.clips[clipIdx];
				const intent = player.getTimingIntent();

				// Only update if this clip has alias references
				const hasAliasStart = isAliasReference(intent.start);
				const hasAliasLength = isAliasReference(intent.length);

				if ((hasAliasStart || hasAliasLength) && resolvedClip) {
					const currentStart = player.getStart();
					const currentLength = player.getLength();

					// Check if values differ from resolver's output
					const startDiffers = Math.abs(resolvedClip.start - currentStart) > 0.001;
					const lengthDiffers = Math.abs(resolvedClip.length - currentLength) > 0.001;

					if (startDiffers || lengthDiffers) {
						player.setResolvedTiming({
							start: resolvedClip.start,
							length: resolvedClip.length
						});
						player.reconfigureAfterRestore();
					}
				}
			}
		}
	}

	// ─── Query Helpers ───────────────────────────────────────────────────────

	/**
	 * Get all clips with length: "end" intent.
	 */
	private getEndLengthClips(): Player[] {
		const tracks = this.edit.getTracks();
		const clips: Player[] = [];
		for (const track of tracks) {
			for (const clip of track) {
				if (clip.getTimingIntent().length === "end") {
					clips.push(clip);
				}
			}
		}
		return clips;
	}
}
