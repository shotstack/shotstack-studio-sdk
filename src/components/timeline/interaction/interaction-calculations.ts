import { type Seconds, sec } from "@core/timing/types";

import type { ClipState, TrackState } from "../timeline.types";
import { TIMELINE_PADDING } from "../timeline.types";

// ─── Types ─────────────────────────────────────────────────────────────────

export interface ClipRef {
	readonly trackIndex: number;
	readonly clipIndex: number;
}

export interface SnapPoint {
	readonly time: Seconds;
	readonly type: "clip-start" | "clip-end" | "playhead";
}

export interface CollisionResult {
	readonly newStartTime: Seconds;
	readonly pushOffset: Seconds;
}

export type DragTarget = { readonly type: "track"; readonly trackIndex: number } | { readonly type: "insert"; readonly insertionIndex: number };

// ─── Drag Behavior ─────────────────────────────────────────────────────────

export interface DetermineDragBehaviorInput {
	readonly dragTarget: DragTarget;
	readonly draggedAssetType: string | undefined;
	readonly altKeyHeld: boolean;
	readonly targetClip: ClipState | null;
	readonly existingLumaRef: ClipRef | null;
	readonly draggedClipRef: ClipRef;
}

export type DragBehavior =
	| { readonly type: "luma-attach"; readonly targetClip: ClipState }
	| { readonly type: "luma-blocked"; readonly reason: string }
	| { readonly type: "luma-overlay" }
	| { readonly type: "normal-collision" }
	| { readonly type: "track-insert" };

export function determineDragBehavior(input: DetermineDragBehaviorInput): DragBehavior {
	const { dragTarget, draggedAssetType, altKeyHeld, targetClip, existingLumaRef, draggedClipRef } = input;

	if (dragTarget.type === "insert") {
		return { type: "track-insert" };
	}

	const canAttachAsLuma = draggedAssetType === "luma" || draggedAssetType === "image" || draggedAssetType === "video";
	if (!canAttachAsLuma) {
		return { type: "normal-collision" };
	}

	if (!altKeyHeld || !targetClip) {
		return draggedAssetType === "luma" ? { type: "luma-overlay" } : { type: "normal-collision" };
	}

	const isDraggingSameLuma =
		existingLumaRef && existingLumaRef.clipIndex === draggedClipRef.clipIndex && existingLumaRef.trackIndex === draggedClipRef.trackIndex;

	if (existingLumaRef && !isDraggingSameLuma) {
		return { type: "luma-blocked", reason: "Target already has a different luma" };
	}

	return { type: "luma-attach", targetClip };
}

// ─── Coordinate Transforms ─────────────────────────────────────────────────

export function pixelsToSeconds(px: number, pixelsPerSecond: number): Seconds {
	return sec(pixelsPerSecond === 0 ? 0 : px / pixelsPerSecond);
}
export function secondsToPixels(seconds: Seconds, pixelsPerSecond: number): number {
	return seconds * pixelsPerSecond;
}

/** Convert a time value to a visual x-position (includes timeline padding offset) */
export function timeToViewX(seconds: Seconds, pixelsPerSecond: number, origin = TIMELINE_PADDING): number {
	return seconds * pixelsPerSecond + origin;
}

/** Convert a visual x-position back to a time value (removes timeline padding offset) */
export function viewXToTime(viewX: number, pixelsPerSecond: number, origin = TIMELINE_PADDING): Seconds {
	return sec(Math.max(0, (viewX - origin) / pixelsPerSecond));
}

// ─── Time Formatting ───────────────────────────────────────────────────────

export function formatDragTime(seconds: Seconds): string {
	const mins = Math.floor(seconds / 60);
	const secs = Math.floor(seconds % 60);
	const tenths = Math.floor((seconds % 1) * 10);
	return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}.${tenths}`;
}

// ─── Track Y Position Calculations ─────────────────────────────────────────

export function buildTrackYPositions(tracks: readonly TrackState[], heights: number[]): number[] {
	const count = Math.min(tracks.length, heights.length);
	const positions: number[] = [];
	let y = 0;
	for (let i = 0; i < count; i += 1) {
		positions.push(y);
		y += heights[i];
	}
	positions.push(y); // sentinel: total height for "insert after last track"
	return positions;
}

export function getTrackYPosition(trackIndex: number, trackYPositions: readonly number[]): number {
	return trackYPositions[trackIndex] ?? 0;
}

// ─── Drag Target Detection ─────────────────────────────────────────────────

const INSERT_ZONE_SIZE = 12; // pixels at track edges for insert detection

export function getDragTargetAtY(y: number, tracks: readonly TrackState[], heights: number[]): DragTarget {
	// Top edge - insert above first track
	if (y < INSERT_ZONE_SIZE / 2) {
		return { type: "insert", insertionIndex: 0 };
	}

	const count = Math.min(tracks.length, heights.length);
	let currentY = 0;
	for (let i = 0; i < count; i += 1) {
		const height = heights[i];

		// Top edge insert zone (between this track and previous)
		if (i > 0 && y >= currentY - INSERT_ZONE_SIZE / 2 && y < currentY + INSERT_ZONE_SIZE / 2) {
			return { type: "insert", insertionIndex: i };
		}

		// Inside track (not in edge zones)
		if (y >= currentY + INSERT_ZONE_SIZE / 2 && y < currentY + height - INSERT_ZONE_SIZE / 2) {
			return { type: "track", trackIndex: i };
		}

		currentY += height;
	}

	// Bottom edge - insert after last track
	if (y >= currentY - INSERT_ZONE_SIZE / 2) {
		return { type: "insert", insertionIndex: tracks.length };
	}

	// Default to last track
	return { type: "track", trackIndex: Math.max(0, tracks.length - 1) };
}

// ─── Snap Point Logic ──────────────────────────────────────────────────────

export interface BuildSnapPointsInput {
	readonly tracks: readonly TrackState[];
	readonly playheadTime: Seconds;
	readonly excludeClip: ClipRef;
}

export function buildSnapPoints(input: BuildSnapPointsInput): SnapPoint[] {
	const { tracks, playheadTime, excludeClip } = input;
	const snapPoints: SnapPoint[] = [];

	// Add playhead position
	snapPoints.push({
		time: playheadTime,
		type: "playhead"
	});

	// Add clip edges from all tracks
	for (const track of tracks) {
		for (const clip of track.clips) {
			// Skip the clip being dragged/resized
			const isExcluded = clip.trackIndex === excludeClip.trackIndex && clip.clipIndex === excludeClip.clipIndex;
			if (!isExcluded) {
				snapPoints.push({
					time: sec(clip.config.start),
					type: "clip-start"
				});
				snapPoints.push({
					time: sec(clip.config.start + clip.config.length),
					type: "clip-end"
				});
			}
		}
	}

	return snapPoints;
}

export interface ApplySnapInput {
	readonly time: Seconds;
	readonly snapPoints: readonly SnapPoint[];
	readonly snapThresholdPx: number;
	readonly pixelsPerSecond: number;
}

export function findNearestSnapPoint(input: ApplySnapInput): Seconds | null {
	const { time, snapPoints, snapThresholdPx, pixelsPerSecond } = input;
	const thresholdSeconds = snapThresholdPx / pixelsPerSecond;

	for (const point of snapPoints) {
		if (Math.abs(time - point.time) <= thresholdSeconds) {
			return point.time;
		}
	}

	return null;
}

// ─── Collision Detection ───────────────────────────────────────────────────

/**
 * Calculate the overlap duration between two time ranges.
 * @param start1 Start time of first range
 * @param end1 End time of first range
 * @param start2 Start time of second range
 * @param end2 End time of second range
 * @returns The duration of overlap, or 0 if no overlap
 */
export function calculateOverlap(start1: number, end1: number, start2: number, end2: number): number {
	const overlapStart = Math.max(start1, start2);
	const overlapEnd = Math.min(end1, end2);
	return Math.max(0, overlapEnd - overlapStart);
}

export function getTrackClipsExcluding(track: TrackState, excludeClip: ClipRef): ClipState[] {
	return track.clips
		.filter(c => !(c.trackIndex === excludeClip.trackIndex && c.clipIndex === excludeClip.clipIndex))
		.sort((a, b) => a.config.start - b.config.start);
}

export function findOverlappingClip(
	clips: readonly ClipState[],
	desiredStart: number,
	clipLength: number
): { clip: ClipState; index: number } | null {
	const desiredEnd = desiredStart + clipLength;

	for (let i = 0; i < clips.length; i += 1) {
		const clip = clips[i];
		const clipStart = clip.config.start;
		const clipEnd = clipStart + clip.config.length;

		if (calculateOverlap(desiredStart, desiredEnd, clipStart, clipEnd) > 0) {
			return { clip, index: i };
		}
	}

	return null;
}

export function resolveOverlapSnap(
	targetClip: ClipState,
	targetIndex: number,
	desiredStart: number,
	clipLength: number,
	sortedClips: readonly ClipState[]
): CollisionResult {
	const targetStart = targetClip.config.start;
	const targetEnd = targetStart + targetClip.config.length;

	// Determine snap direction based on dragged clip center vs target clip center
	const draggedCenter = desiredStart + clipLength / 2;
	const targetCenter = targetStart + targetClip.config.length / 2;
	const snapRight = draggedCenter >= targetCenter;

	if (snapRight) {
		// Snap to RIGHT of target clip
		const newStartTime = sec(targetEnd);
		const newEndTime = newStartTime + clipLength;
		const nextClip = sortedClips[targetIndex + 1];

		if (nextClip && newEndTime > nextClip.config.start) {
			return { newStartTime, pushOffset: sec(newEndTime - nextClip.config.start) };
		}
		return { newStartTime, pushOffset: sec(0) };
	}

	// Snap to LEFT of target clip
	const prevClipEnd = targetIndex > 0 ? sortedClips[targetIndex - 1].config.start + sortedClips[targetIndex - 1].config.length : 0;
	const availableSpace = targetStart - prevClipEnd;

	if (availableSpace >= clipLength) {
		return { newStartTime: sec(targetStart - clipLength), pushOffset: sec(0) };
	}

	// No space on left - push target clip forward
	const newStartTime = sec(prevClipEnd);
	return { newStartTime, pushOffset: sec(newStartTime + clipLength - targetStart) };
}

export interface ResolveCollisionInput {
	readonly track: TrackState;
	readonly desiredStart: Seconds;
	readonly clipLength: Seconds;
	readonly excludeClip: ClipRef;
}

/** Default result when no collision detected */
const NO_COLLISION: CollisionResult = { newStartTime: sec(0), pushOffset: sec(0) };

export function resolveClipCollision(input: ResolveCollisionInput): CollisionResult {
	const { track, desiredStart, clipLength, excludeClip } = input;

	const clips = getTrackClipsExcluding(track, excludeClip);
	if (clips.length === 0) {
		return { ...NO_COLLISION, newStartTime: desiredStart };
	}

	const overlap = findOverlappingClip(clips, desiredStart, clipLength);
	if (overlap) {
		// Skip collision for luma assets - they should be overlayable
		if (overlap.clip.config.asset?.type === "luma") {
			return { newStartTime: desiredStart, pushOffset: sec(0) };
		}
		return resolveOverlapSnap(overlap.clip, overlap.index, desiredStart, clipLength, clips);
	}

	return { newStartTime: desiredStart, pushOffset: sec(0) };
}

// ─── Content Clip Detection ────────────────────────────────────────────────

export interface FindContentClipInput {
	readonly track: TrackState;
	readonly time: Seconds;
	readonly excludeClip?: ClipRef;
}

export function findContentClipAtPosition(input: FindContentClipInput): ClipState | null {
	const { track, time, excludeClip } = input;

	for (const clip of track.clips) {
		// Skip excluded clip (can't attach to self)
		const isExcluded = excludeClip && clip.trackIndex === excludeClip.trackIndex && clip.clipIndex === excludeClip.clipIndex;

		// Only consider non-luma content clips that aren't excluded
		if (!isExcluded && clip.config.asset?.type !== "luma") {
			const clipStart = clip.config.start;
			const clipEnd = clipStart + clip.config.length;

			// Check if time falls within this clip
			if (time >= clipStart && time < clipEnd) {
				return clip;
			}
		}
	}

	return null;
}

// ─── Distance Calculations ─────────────────────────────────────────────────

export function distance(dx: number, dy: number): number {
	return Math.sqrt(dx * dx + dy * dy);
}

export function exceedsDragThreshold(dx: number, dy: number, threshold: number): boolean {
	return distance(dx, dy) >= threshold;
}

// ─── Pointer Type ──────────────────────────────────────────────────────────

/** Touch and pen are subject to `touch-action`, so the browser can take their gestures as a pan */
export function isTouchPointer(e: MouseEvent): boolean {
	const { pointerType } = e as Partial<PointerEvent>;
	return pointerType === "touch" || pointerType === "pen";
}

// ─── Drop Action ────────────────────────────────────────────────────────────

export type DropAction =
	| { readonly type: "transform-and-attach"; readonly targetClip: ClipState }
	| { readonly type: "reattach-luma"; readonly targetClip: ClipState }
	| { readonly type: "detach-luma" }
	| { readonly type: "insert-track"; readonly insertionIndex: number }
	| { readonly type: "move-with-push"; readonly pushOffset: number }
	| { readonly type: "simple-move" }
	| { readonly type: "no-change" };

export interface DetermineDropActionInput {
	readonly dragTarget: DragTarget;
	readonly draggedAssetType: string | undefined;
	readonly altKeyHeld: boolean;
	readonly targetClip: ClipState | null;
	readonly existingLumaRef: ClipRef | null;
	readonly draggedClipRef: ClipRef;
	readonly startTime: number;
	readonly newTime: number;
	readonly originalTrack: number;
	readonly pushOffset: number;
}

function determineNormalMove(startTime: number, newTime: number, originalTrack: number, targetTrack: number, pushOffset: number): DropAction {
	if (pushOffset > 0) {
		return { type: "move-with-push", pushOffset };
	}
	if (newTime !== startTime || targetTrack !== originalTrack) {
		return { type: "simple-move" };
	}
	return { type: "no-change" };
}

export function determineDropAction(input: DetermineDropActionInput): DropAction {
	const { dragTarget, draggedAssetType, altKeyHeld, targetClip, existingLumaRef, draggedClipRef, startTime, newTime, originalTrack, pushOffset } =
		input;

	// Insert target - always create new track
	if (dragTarget.type === "insert") {
		return { type: "insert-track", insertionIndex: dragTarget.insertionIndex };
	}

	const attachMode = altKeyHeld && targetClip;

	// Image/video with Alt on target → transform to luma and attach
	if ((draggedAssetType === "image" || draggedAssetType === "video") && attachMode) {
		const targetHasLuma = existingLumaRef !== null;
		if (targetHasLuma) {
			// Fall through to normal move (warning handled separately in controller)
			return determineNormalMove(startTime, newTime, originalTrack, dragTarget.trackIndex, pushOffset);
		}
		return { type: "transform-and-attach", targetClip };
	}

	// Luma handling
	if (draggedAssetType === "luma") {
		if (attachMode) {
			const isDraggingSameLuma = existingLumaRef?.clipIndex === draggedClipRef.clipIndex && existingLumaRef?.trackIndex === draggedClipRef.trackIndex;

			if (existingLumaRef && !isDraggingSameLuma) {
				// Target has different luma - detach and move normally (warning handled in controller)
				return { type: "detach-luma" };
			}
			return { type: "reattach-luma", targetClip };
		}
		// No Alt or no target - detach luma and move normally
		return { type: "detach-luma" };
	}

	// Normal move for non-attachable assets
	return determineNormalMove(startTime, newTime, originalTrack, dragTarget.trackIndex, pushOffset);
}

// ─── Paste Placement ─────────────────────────────────────────────────────

/** Minimal time-range shape — accepts anything with start/length numbers. */
export interface ClipTimeRange {
	readonly start: number;
	readonly length: number;
}

export type PasteAction =
	{ readonly type: "place"; readonly trackIndex: number } | { readonly type: "insert-track"; readonly insertionIndex: number };

export interface ResolvePastePlacementInput {
	readonly preferredTrackIndex: number;
	readonly preferredTrackClips: readonly ClipTimeRange[] | undefined;
	readonly desiredStart: number;
	readonly desiredLength: number;
}

/**
 * Decide where a pasted clip should land.
 *
 * Policy: if the preferred track has any clip overlapping the desired time
 * range, return an `insert-track` action targeting the top of the timeline
 * (index 0). Otherwise place on the preferred track.
 *
 * Pure function — performs no mutations. The caller dispatches commands
 * based on the returned action, mirroring the `determineDropAction` pattern.
 */
export function resolvePastePlacement(input: ResolvePastePlacementInput): PasteAction {
	const { preferredTrackIndex, preferredTrackClips, desiredStart, desiredLength } = input;

	if (preferredTrackClips && preferredTrackClips.length > 0) {
		const desiredEnd = desiredStart + desiredLength;
		const overlaps = preferredTrackClips.some(c => calculateOverlap(desiredStart, desiredEnd, c.start, c.start + c.length) > 0);
		if (overlaps) return { type: "insert-track", insertionIndex: 0 };
	}

	return { type: "place", trackIndex: preferredTrackIndex };
}

// ─── Edge Scroll ───────────────────────────────────────────────────────────

/** A drag held this close to the tracks' top or bottom edge scrolls them */
const EDGE_SCROLL_BAND = 24;
/** Pixels a frame with the pointer at or past the edge */
const EDGE_SCROLL_MAX_STEP = 8;

/** Negative scrolls up */
export function edgeScrollStep(y: number, top: number, bottom: number): number {
	// A short scroller keeps half its height clear of the bands
	const band = Math.min(EDGE_SCROLL_BAND, (bottom - top) / 4);
	const up = top + band - y;
	const depth = Math.min(Math.max(up, y - (bottom - band)), band);
	if (depth <= 0) return 0;
	const step = Math.ceil((EDGE_SCROLL_MAX_STEP * depth) / band);
	return up > 0 ? -step : step;
}
