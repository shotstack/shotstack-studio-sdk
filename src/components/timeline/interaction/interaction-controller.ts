import { CreateTrackAndMoveClipCommand } from "@core/commands/create-track-and-move-clip-command";
import { DetachLumaCommand } from "@core/commands/detach-luma-command";
import { MoveAndAttachLumaCommand } from "@core/commands/move-and-attach-luma-command";
import { MoveClipCommand } from "@core/commands/move-clip-command";
import { MoveClipWithPushCommand } from "@core/commands/move-clip-with-push-command";
import { ResizeClipCommand } from "@core/commands/resize-clip-command";
import { type StartTrimTarget, TrimClipStartCommand } from "@core/commands/trim-clip-start-command";
import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { inferAssetTypeFromUrl } from "@core/shared/asset-utils";
import { type Seconds, sec } from "@core/timing/types";
import type { ClipState } from "@timeline/timeline.types";
import { getTrackHeight } from "@timeline/timeline.types";

import { TRANSPORT_SLOT } from "../area-rows";
import type { TrackListComponent } from "../components/track/track-list";
import { TimelineStateManager } from "../timeline-state";

import {
	type DragBehavior,
	type DropAction,
	type SnapPoint,
	buildSnapPoints,
	buildTrackYPositions,
	determineDragBehavior,
	determineDropAction,
	distance,
	edgeScrollStep,
	exceedsDragThreshold,
	findContentClipAtPosition,
	findNearestSnapPoint,
	getDragTargetAtY,
	getTrackYPosition,
	isTouchPointer,
	resolveClipCollision,
	timeToViewX,
	viewXToTime
} from "./interaction-calculations";
import {
	type FeedbackConfig,
	type FeedbackElements,
	clearAllFeedback,
	clearLumaFeedback,
	createDragGhost,
	createFeedbackElements,
	disposeFeedbackElements,
	getTracksOffsetInFeedbackLayer,
	hideDragTimeTooltip,
	hideDropZone,
	hideLumaConnectionLine,
	hideSnapLine,
	restoreClipElementStyles,
	showDragTimeTooltip,
	showDropZone,
	showSnapLine,
	updateLumaTargetHighlight
} from "./interaction-feedback";
import {
	type ClipRef,
	type CollisionResult,
	type DragTarget,
	type DraggingState,
	type InteractionState,
	type PendingState,
	type ResizingState,
	IDLE_STATE,
	createDraggingState,
	createPendingState,
	createResizingState,
	updateDragState
} from "./interaction-state";

interface TimelineInteractionConfig {
	dragThreshold?: number;
	snapThreshold?: number;
	resizeZone?: number;
	onRequestRender?: () => void;
}

/** Resolved config type - numeric properties required, callback optional */
type ResolvedConfig = Required<Omit<TimelineInteractionConfig, "onRequestRender">> & Pick<TimelineInteractionConfig, "onRequestRender">;

/** Configuration defaults */
const DEFAULT_CONFIG: ResolvedConfig = {
	dragThreshold: 3,
	snapThreshold: 10,
	resizeZone: 12
};

/** A touch held this long without moving lifts the clip under it */
const LIFT_HOLD_MS = 450;
/** Movement past this before the hold completes is a pan or a drag, not a lift */
const LIFT_SLOP_PX = 8;
/** The stage's double-tap window, so a double tap feels the same on both */
const DOUBLE_TAP_MS = 500;

/** A mask on these has nothing to show on */
const UNMASKABLE = new Set(["audio", "text-to-speech"]);
/** A pick is one thing to do next, so a new selection or any edit makes it stale */
const PICK_ENDERS = [EditEvent.ClipSelected, EditEvent.SelectionCleared, EditEvent.EditChanged] as const;
/** The areas an action bar sits in, whoever drew it */
const BAR_PLACES = `.ss-timeline-bottom, ${TRANSPORT_SLOT}`;
/** The click a tap makes follows its lift within this */
const CLICK_AFTER_LIFT_MS = 500;

const swallow = (e: Event): void => {
	e.stopPropagation();
	e.preventDefault();
};
const clipRefOf = (el: HTMLElement): ClipRef => ({ trackIndex: Number(el.dataset["trackIndex"]), clipIndex: Number(el.dataset["clipIndex"]) });

// ─── Lifecycle Interface ───────────────────────────────────────────────────

/**
 * Lifecycle interface for timeline interaction controllers.
 */
export interface TimelineInteractionRegistration {
	mount(): void;
	update(deltaTime: number): void;
	draw(): void;
	dispose(): void;
}

// ─── Controller ────────────────────────────────────────────────────────────

export type MaskPicker = Pick<InteractionController, "getMaskRefusal" | "pickMask">;

/** Controller for timeline interactions (drag, resize, selection) */
export class InteractionController implements TimelineInteractionRegistration {
	private state: InteractionState = IDLE_STATE;
	private activePointerId = -1;
	private activePointerType = "";
	private readonly config: ResolvedConfig;
	private snapPoints: SnapPoint[] = [];

	// DOM feedback elements (stateless management)
	private feedbackElements: FeedbackElements;

	// Bound handlers for cleanup
	private readonly handlePointerDown: (e: PointerEvent) => void;
	private readonly handlePointerMove: (e: PointerEvent) => void;
	private readonly handlePointerUp: (e: PointerEvent) => void;
	private readonly handlePointerCancel: (e: PointerEvent) => void;
	private readonly handleTouchTap: (e: PointerEvent) => void;
	private readonly handleLiftedTouchMove: (e: TouchEvent) => void;

	private liftTimer: ReturnType<typeof setTimeout> | null = null;
	/** The touch's latest event while a lift is pending, where the lifted clip picks up */
	private liftEvent: PointerEvent | null = null;
	/** The held clip's id, so a lift never picks up a clip removed or reordered during the hold */
	private liftClipId: string | null = null;
	/** Where the lifted clip's touch pressed, y in the tracks' content so rows scrolled under it count as a move; set only while a lifted clip is held */
	private liftPoint: { x: number; y: number } | null = null;
	/** Where a touch pressed a trim handle, until it moves past the slop */
	private trimFrom: { x: number; y: number } | null = null;
	private lastTap: { clipId: string; at: number } | null = null;
	/** The pointer pressed on the tracks. A plugin's view stops the press but not the lift, which is then no tap on the tracks. */
	private pressedId: number | null = null;

	private edgeMove: PointerEvent | null = null;
	private edgeStep = 0;
	private edgeFrame: number | null = null;
	/** A clip picked up near an edge scrolls only once it leaves that band or crosses the edge, so a drag along the top or bottom row stays on it */
	private edgeArmed = false;

	private maskPick: { clipId: string; press?: { x: number; y: number } } | null = null;

	constructor(
		private readonly edit: Edit,
		private readonly stateManager: TimelineStateManager,
		private readonly trackList: TrackListComponent,
		private readonly tracksContainer: HTMLElement,
		feedbackLayer: HTMLElement,
		config?: Partial<TimelineInteractionConfig>
	) {
		this.feedbackElements = createFeedbackElements(feedbackLayer);
		this.config = { ...DEFAULT_CONFIG, ...config };

		// Bind handlers (event setup deferred to mount())
		this.handlePointerDown = this.onPointerDown.bind(this);
		this.handlePointerMove = this.onPointerMove.bind(this);
		this.handlePointerUp = this.onPointerUp.bind(this);
		this.handlePointerCancel = this.onPointerCancel.bind(this);
		this.handleTouchTap = this.onTouchTap.bind(this);
		this.handleLiftedTouchMove = e => {
			if (this.liftPoint && e.cancelable) e.preventDefault();
		};
	}

	// ═══════════════════════════════════════════════════════════════════════════
	// LIFECYCLE (TimelineInteractionRegistration)
	// ═══════════════════════════════════════════════════════════════════════════

	public mount(): void {
		this.tracksContainer.addEventListener("pointerdown", this.handlePointerDown);
		this.tracksContainer.addEventListener("pointerup", this.handleTouchTap);
		document.addEventListener("pointermove", this.handlePointerMove);
		document.addEventListener("pointerup", this.handlePointerUp);
		document.addEventListener("pointercancel", this.handlePointerCancel);
		// Browsers fix which listeners can cancel a touch when it starts, so this one is in place before any lift
		this.tracksContainer.addEventListener("touchmove", this.handleLiftedTouchMove, { passive: false });
	}

	public update(_deltaTime: number): void {
		// Lazy caching approach works well for DOM-based timeline.
		// Future optimization: Could rebuild snap points here instead of on-demand.
	}

	public draw(): void {
		// No frame-synced rendering needed for DOM-based timeline.
	}

	private onPointerDown(e: PointerEvent): void {
		this.pressedId = e.pointerId;
		if (e.button !== 0) return;
		// A second finger ends a touch interaction (a pinch or a stray touch) and starts nothing; a palm leaves a pen drag alone
		if (this.state.type !== "idle" && e.pointerType === "touch" && e.pointerId !== this.activePointerId) {
			if (this.activePointerType === "touch") this.cancelInteraction();
			return;
		}
		if (this.state.type !== "idle") this.cancelInteraction();

		const target = e.target as HTMLElement;

		// Find clip element
		const clipEl = target.closest(".ss-clip") as HTMLElement;
		if (!clipEl) {
			// A touch deselects on tap (onTouchTap), so a pan across empty track keeps the selection
			if (isTouchPointer(e)) return;

			// Click on empty space - clear selection
			this.stateManager.clearSelection();
			return;
		}

		const trackIndex = parseInt(clipEl.dataset["trackIndex"] || "0", 10);
		const clipIndex = parseInt(clipEl.dataset["clipIndex"] || "0", 10);

		// Only the selected clip has touch-action: none; a touch anywhere else is the browser's to scroll unless a still hold lifts it
		if (isTouchPointer(e) && !clipEl.classList.contains("selected")) {
			if (e.pointerType === "touch") this.startPending(e, { trackIndex, clipIndex }, true);
			return;
		}

		// Check if clicking on resize handle
		if (target.classList.contains("ss-clip-resize-handle")) {
			const edge = target.classList.contains("left") ? "left" : "right";
			this.startResize(e, { trackIndex, clipIndex }, edge);
			return;
		}

		// Start potential drag
		this.startPending(e, { trackIndex, clipIndex });
	}

	private startPending(e: PointerEvent, clipRef: ClipRef, liftOnly = false): void {
		const clip = this.stateManager.getClipAt(clipRef.trackIndex, clipRef.clipIndex);
		if (!clip) return;

		// No pointer capture yet: capturing retargets the eventual click event to
		// the tracks container, which would break click handlers on clip children
		// (e.g. the mask badge). Capture happens if this becomes a real drag.
		this.activePointerId = e.pointerId;
		this.activePointerType = e.pointerType;
		const pending = createPendingState({ x: e.clientX, y: e.clientY }, clipRef, clip.config.start, liftOnly);
		this.state = pending;

		if (e.pointerType === "touch") {
			this.liftEvent = e;
			this.liftClipId = clip.id;
			this.liftTimer = setTimeout(() => this.lift(pending), LIFT_HOLD_MS);
		}
	}

	private lift(pending: PendingState): void {
		const e = this.liftEvent;
		this.liftTimer = null;
		if (this.state !== pending || !e) return;
		if (this.stateManager.getClipAt(pending.clipRef.trackIndex, pending.clipRef.clipIndex)?.id !== this.liftClipId) {
			this.setIdle();
			return;
		}

		if (pending.liftOnly) {
			this.stateManager.selectClip(pending.clipRef.trackIndex, pending.clipRef.clipIndex, false);
			this.config.onRequestRender?.();
		}
		// touch-action is fixed when a touch starts, so only cancelling its touchmoves stops the browser scrolling a lifted clip
		this.liftPoint = { x: pending.startPoint.x, y: pending.startPoint.y + this.tracksContainer.scrollTop };
		this.transitionToDragging(e, pending);
	}

	private startResize(e: PointerEvent, clipRef: ClipRef, edge: "left" | "right"): void {
		const clip = this.stateManager.getClipAt(clipRef.trackIndex, clipRef.clipIndex);
		if (!clip) return;

		// Cache clip element to avoid querySelector on every mouse move
		const clipElement = this.tracksContainer.querySelector(
			`[data-track-index="${clipRef.trackIndex}"][data-clip-index="${clipRef.clipIndex}"]`
		) as HTMLElement | null;
		if (!clipElement) return;

		// A handle is grabbed a few px inside the edge; keeping that offset moves the edge by the pointer's displacement
		const edgeTime = edge === "left" ? clip.config.start : clip.config.start + clip.config.length;

		this.beginPointerInteraction(e);
		this.state = createResizingState(clipRef, clipElement, edge, clip.config.start, clip.config.length, sec(this.pointerTime(e) - edgeTime));
		this.trimFrom = e.pointerType === "touch" ? { x: e.clientX, y: e.clientY } : null;

		this.buildSnapPointsForClip(clipRef);

		e.preventDefault();
	}

	/** Track the pointer driving this interaction and capture it so its pointerup cannot be lost */
	private beginPointerInteraction(e: PointerEvent): void {
		this.activePointerId = e.pointerId;
		this.activePointerType = e.pointerType;
		try {
			this.tracksContainer.setPointerCapture(e.pointerId);
		} catch {
			// pointer already released
		}
	}

	private onPointerMove(e: PointerEvent): void {
		if (this.state.type === "idle" || e.pointerId !== this.activePointerId) return;

		// Primary button no longer held: the pointerup was lost (native menu, app switch) - cancel
		// eslint-disable-next-line no-bitwise -- PointerEvent.buttons is a bitmask
		if ((e.buttons & 1) === 0) {
			this.cancelInteraction();
			return;
		}

		switch (this.state.type) {
			case "pending":
				this.handlePendingMove(e, this.state);
				break;
			case "dragging":
				this.handleDragMove(e, this.state);
				break;
			case "resizing":
				if (this.trimFrom && distance(e.clientX - this.trimFrom.x, e.clientY - this.trimFrom.y) <= LIFT_SLOP_PX) break;
				this.trimFrom = null;
				this.handleResizeMove(e, this.state);
				break;
			default:
				break;
		}
	}

	private handlePendingMove(e: PointerEvent, state: PendingState): void {
		const dx = e.clientX - state.startPoint.x;
		const dy = e.clientY - state.startPoint.y;
		if (this.liftEvent) this.liftEvent = e;

		if (state.liftOnly) {
			// Past the slop the touch is a pan, which the browser already owns
			if (distance(dx, dy) > LIFT_SLOP_PX) this.setIdle();
			return;
		}

		// A finger wobbles on a tap, so it gets the same slop as a tap on an unselected clip before a drag starts
		if (e.pointerType === "touch" ? distance(dx, dy) > LIFT_SLOP_PX : exceedsDragThreshold(dx, dy, this.config.dragThreshold)) {
			this.transitionToDragging(e, state);
		}
	}

	private transitionToDragging(e: PointerEvent, state: PendingState): void {
		const { clipRef } = state;
		const clip = this.stateManager.getClipAt(clipRef.trackIndex, clipRef.clipIndex);
		if (!clip) {
			this.setIdle();
			return;
		}

		// Find the actual clip DOM element
		const clipElement = this.tracksContainer.querySelector(
			`[data-track-index="${clipRef.trackIndex}"][data-clip-index="${clipRef.clipIndex}"]`
		) as HTMLElement | null;
		if (!clipElement) {
			this.setIdle();
			return;
		}

		// Store original styles for restoration later
		const originalStyles = {
			position: clipElement.style.position,
			left: clipElement.style.left,
			top: clipElement.style.top,
			zIndex: clipElement.style.zIndex,
			pointerEvents: clipElement.style.pointerEvents
		};

		// Get clip element's current screen position
		const clipRect = clipElement.getBoundingClientRect();

		// Grab point at pointerdown; the threshold-crossing event is already displaced from it
		const dragOffsetX = state.startPoint.x - clipRect.left;
		const dragOffsetY = state.startPoint.y - clipRect.top;

		// Make clip element follow mouse with position: fixed
		clipElement.style.position = "fixed";
		clipElement.style.left = `${clipRect.left}px`;
		clipElement.style.top = `${clipRect.top}px`;
		clipElement.style.width = `${clipRect.width}px`;
		clipElement.style.height = `${clipRect.height}px`;
		clipElement.style.zIndex = "18";
		clipElement.style.pointerEvents = "none";
		// A finger held still shows nothing else to say the clip was lifted
		if (this.liftPoint) clipElement.classList.add("ss-clip--lifted");

		// Create ghost as drop preview (shows where clip will land)
		const pps = this.stateManager.getViewport().pixelsPerSecond;
		const track = this.stateManager.getTracks()[clipRef.trackIndex];
		const clipAssetType = clip.config.asset?.type || "unknown";
		const sourceTrackHeight = this.getHeights()[clipRef.trackIndex] ?? getTrackHeight(track?.primaryAssetType ?? clipAssetType);
		const ghost = createDragGhost(clip.config.length, clipAssetType, sourceTrackHeight, pps);
		this.feedbackElements.container.appendChild(ghost);

		this.beginPointerInteraction(e);
		const dragging = createDraggingState(state, clipElement, ghost, dragOffsetX, dragOffsetY, originalStyles, clip.config.length, e.altKey);
		this.state = dragging;

		this.buildSnapPointsForClip(clipRef);
		// Positions the clip, ghost and feedback for the threshold-crossing event
		this.handleDragMove(e, dragging);
	}

	private handleDragMove(e: PointerEvent, state: DraggingState): void {
		// 1. Setup
		const rect = this.tracksContainer.getBoundingClientRect();
		const scrollX = this.tracksContainer.scrollLeft;
		const { pixelsPerSecond: pps, origin } = this.stateManager.getViewport();
		const tracksOffset = getTracksOffsetInFeedbackLayer(this.feedbackElements.container, this.tracksContainer);
		const feedbackConfig: FeedbackConfig = { pixelsPerSecond: pps, scrollLeft: scrollX, origin, tracksOffset };

		// 2. Move clip element with mouse
		state.clipElement.style.left = `${e.clientX - state.dragOffsetX}px`; // eslint-disable-line no-param-reassign -- DOM manipulation
		state.clipElement.style.top = `${e.clientY - state.dragOffsetY}px`; // eslint-disable-line no-param-reassign -- DOM manipulation

		// 3. Calculate target position
		const mouseX = e.clientX - rect.left + scrollX;
		const mouseY = e.clientY - rect.top + this.tracksContainer.scrollTop;
		const clipX = mouseX - state.dragOffsetX;
		let clipTime: Seconds = viewXToTime(clipX, pps, origin);

		// 4. Determine drag target and apply snapping
		const dragTarget = this.getDragTargetAtYPosition(mouseY);
		const updatedState = updateDragState(state, { dragTarget, altKeyHeld: e.altKey });
		this.state = updatedState;
		clipTime = this.applySnapAndShowLine(clipTime, feedbackConfig);

		// 5. Determine behaviour
		const draggedClip = this.stateManager.getClipAt(state.clipRef.trackIndex, state.clipRef.clipIndex);
		const targetClip = dragTarget.type === "track" ? this.findContentClipAtPositionOnTrack(dragTarget.trackIndex, clipTime, state.clipRef) : null;
		const existingLumaRef =
			targetClip && dragTarget.type === "track" ? this.stateManager.findAttachedLuma(dragTarget.trackIndex, targetClip.clipIndex) : null;

		const behavior = determineDragBehavior({
			dragTarget,
			draggedAssetType: draggedClip?.config.asset?.type,
			altKeyHeld: e.altKey,
			targetClip,
			existingLumaRef,
			draggedClipRef: state.clipRef
		});

		// 6. Apply behaviour
		clipTime = this.applyDragBehavior(updatedState, behavior, clipTime, feedbackConfig);

		// 7. Update ghost position
		this.updateGhostPosition(updatedState, clipTime, feedbackConfig);
		this.scrollNearEdge(e, rect);
	}

	private scrollNearEdge(e: PointerEvent, rect: DOMRect): void {
		// The scroll area, as the target clamp sees it, so a horizontal scrollbar takes none of the bottom band
		const top = rect.top + this.tracksContainer.clientTop;
		const bottom = top + this.tracksContainer.clientHeight;
		const step = edgeScrollStep(e.clientY, top, bottom);
		this.edgeArmed ||= step === 0 || e.clientY < top || e.clientY > bottom;
		this.edgeMove = e;
		this.edgeStep = this.edgeArmed ? step : 0;
		if (this.edgeStep !== 0) this.edgeFrame ??= requestAnimationFrame(this.stepEdgeScroll);
	}

	private readonly stepEdgeScroll = (): void => {
		this.edgeFrame = null;
		const { state, edgeMove, tracksContainer } = this;
		if (state.type !== "dragging" || !edgeMove) return;
		const before = tracksContainer.scrollTop;
		tracksContainer.scrollTop = before + this.edgeStep;
		// A still pointer sends no moves, so its last one is replayed to retarget the ghost at the rows scrolled under it
		if (tracksContainer.scrollTop !== before) this.handleDragMove(edgeMove, state);
	};

	// ─── Drag Behavior Helpers ─────────────────────────────────────────────────

	private applySnapAndShowLine(clipTime: Seconds, feedbackConfig: FeedbackConfig): Seconds {
		const snappedTime = this.applySnap(clipTime);
		if (snappedTime !== null) {
			this.feedbackElements.snapLine = showSnapLine(this.feedbackElements, snappedTime, feedbackConfig);
			return snappedTime;
		}
		hideSnapLine(this.feedbackElements.snapLine);
		return clipTime;
	}

	private applyDragBehavior(state: DraggingState, behavior: DragBehavior, clipTime: Seconds, feedbackConfig: FeedbackConfig): Seconds {
		switch (behavior.type) {
			case "track-insert":
				this.state = updateDragState(state, { collisionResult: { newStartTime: clipTime, pushOffset: sec(0) } });
				clearLumaFeedback(this.feedbackElements, state.clipElement);
				return clipTime;

			case "luma-overlay":
				clearLumaFeedback(this.feedbackElements, state.clipElement);
				this.state = updateDragState(state, { collisionResult: { newStartTime: clipTime, pushOffset: sec(0) } });
				return clipTime;

			case "luma-blocked":
				clearLumaFeedback(this.feedbackElements, state.clipElement);
				return this.applyCollisionAndUpdateState(state, clipTime);

			case "normal-collision":
				clearLumaFeedback(this.feedbackElements, state.clipElement);
				return this.applyCollisionAndUpdateState(state, clipTime);

			case "luma-attach":
				return this.applyLumaAttachmentFeedback(state, behavior.targetClip, feedbackConfig);

			default: {
				const exhaustiveCheck: never = behavior;
				throw new Error(`Unhandled drag behavior: ${(exhaustiveCheck as DragBehavior).type}`);
			}
		}
	}

	private applyCollisionAndUpdateState(state: DraggingState, clipTime: Seconds): Seconds {
		if (state.dragTarget.type !== "track") return clipTime;

		const collisionResult = this.resolveClipCollisionOnTrack(state.dragTarget.trackIndex, clipTime, state.draggedClipLength, state.clipRef);
		this.state = updateDragState(state, { collisionResult });
		return collisionResult.newStartTime;
	}

	private applyLumaAttachmentFeedback(state: DraggingState, targetClip: ClipState, feedbackConfig: FeedbackConfig): Seconds {
		if (state.dragTarget.type !== "track") return sec(targetClip.config.start);

		const tracks = this.stateManager.getTracks();
		const targetTrack = tracks[state.dragTarget.trackIndex];
		if (!targetTrack) return sec(targetClip.config.start);

		const targetTrackY = this.getTrackYPosition(state.dragTarget.trackIndex);
		const heights = this.getHeights();
		const targetTrackHeight = heights[state.dragTarget.trackIndex] ?? getTrackHeight(targetTrack.primaryAssetType);

		const lumaResult = updateLumaTargetHighlight(
			this.tracksContainer,
			this.feedbackElements,
			state.clipElement,
			targetClip,
			state.dragTarget.trackIndex,
			targetTrackY,
			targetTrackHeight,
			feedbackConfig.tracksOffset,
			feedbackConfig.pixelsPerSecond,
			feedbackConfig.origin
		);

		this.feedbackElements.lumaTargetClipElement = lumaResult.targetClipElement;
		this.feedbackElements.lumaConnectionLine = lumaResult.connectionLine;

		const newTime = sec(targetClip.config.start);
		this.state = updateDragState(state, { collisionResult: { newStartTime: newTime, pushOffset: sec(0) } });
		return newTime;
	}

	private updateGhostPosition(state: DraggingState, clipTime: Seconds, feedbackConfig: FeedbackConfig): void {
		const { ghost } = state;
		if (state.dragTarget.type === "track") {
			ghost.style.display = "block"; // eslint-disable-line no-param-reassign -- DOM manipulation
			const tracks = this.stateManager.getTracks();
			const targetTrack = tracks[state.dragTarget.trackIndex];
			if (!targetTrack) return;

			const targetTrackY = this.getTrackYPosition(state.dragTarget.trackIndex) + 4;
			const ghostHeights = this.getHeights();
			const targetHeight = (ghostHeights[state.dragTarget.trackIndex] ?? getTrackHeight(targetTrack.primaryAssetType)) - 8;

			// The feedback layer doesn't scroll with the tracks
			const ghostX = timeToViewX(clipTime, feedbackConfig.pixelsPerSecond, feedbackConfig.origin) - feedbackConfig.scrollLeft;
			ghost.style.left = `${ghostX}px`; // eslint-disable-line no-param-reassign -- DOM manipulation
			ghost.style.top = `${targetTrackY + feedbackConfig.tracksOffset}px`; // eslint-disable-line no-param-reassign -- DOM manipulation
			ghost.style.height = `${targetHeight}px`; // eslint-disable-line no-param-reassign -- DOM manipulation

			this.feedbackElements.dragTimeTooltip = showDragTimeTooltip(
				this.feedbackElements,
				clipTime,
				ghostX,
				targetTrackY + feedbackConfig.tracksOffset
			);
			hideDropZone(this.feedbackElements.dropZone);
		} else {
			ghost.style.display = "none"; // eslint-disable-line no-param-reassign -- DOM manipulation
			const dropZoneY = this.getTrackYPosition(state.dragTarget.insertionIndex);
			this.feedbackElements.dropZone = showDropZone(this.feedbackElements, dropZoneY, feedbackConfig.tracksOffset);
		}
	}

	// ─── Resize Handling ───────────────────────────────────────────────────────

	private handleResizeMove(e: PointerEvent, state: ResizingState): void {
		const rect = this.tracksContainer.getBoundingClientRect();
		const scrollX = this.tracksContainer.scrollLeft;
		const { pixelsPerSecond: pps, origin } = this.stateManager.getViewport();
		const tracksOffset = getTracksOffsetInFeedbackLayer(this.feedbackElements.container, this.tracksContainer);
		const feedbackConfig = { pixelsPerSecond: pps, scrollLeft: scrollX, origin, tracksOffset };

		let time = sec(this.pointerTime(e) - state.grabOffset);

		// Apply snapping
		const snappedTime = this.applySnap(time);
		if (snappedTime !== null) {
			time = snappedTime;
			this.feedbackElements.snapLine = showSnapLine(this.feedbackElements, time, feedbackConfig);
		} else {
			hideSnapLine(this.feedbackElements.snapLine);
		}

		// Calculate new dimensions based on edge
		const { edge, originalStart, originalLength, clipElement } = state;

		if (edge === "left") {
			// Resize from left edge (keep end fixed, change start and length)
			const { start: newStart } = this.resolveStartEdge(state.clipRef, originalStart, originalLength, time);
			const newLength = sec(originalStart + originalLength - newStart);

			clipElement.style.setProperty("--clip-start", String(newStart));
			clipElement.style.setProperty("--clip-length", String(newLength));
			this.feedbackElements.dragTimeTooltip = showDragTimeTooltip(this.feedbackElements, newStart, e.clientX - rect.left, e.clientY - rect.top);
		} else {
			// Resize from right edge
			const maxLength = this.getResizeMaxLength(state.clipRef, originalLength);
			const newLength = sec(Math.max(0.1, Math.min(time - originalStart, maxLength ?? Infinity)));

			clipElement.style.setProperty("--clip-length", String(newLength));
			this.feedbackElements.dragTimeTooltip = showDragTimeTooltip(
				this.feedbackElements,
				sec(originalStart + newLength),
				e.clientX - rect.left,
				e.clientY - rect.top
			);
		}
	}

	private onPointerUp(e: PointerEvent): void {
		if (e.pointerId === this.pressedId) this.pressedId = null;
		if (this.state.type === "idle" || e.pointerId !== this.activePointerId || e.button !== 0) return;

		switch (this.state.type) {
			case "pending":
				// Was just a click, selection already handled
				if (e.pointerType === "touch") this.countTap(this.state.clipRef, e.timeStamp);
				this.setIdle();
				break;
			case "dragging":
				// A lifted clip let go where it was lifted stays put; layout rounding would otherwise read as a small move
				if (this.liftPoint && distance(e.clientX - this.liftPoint.x, e.clientY + this.tracksContainer.scrollTop - this.liftPoint.y) <= LIFT_SLOP_PX)
					this.cancelInteraction();
				else this.completeDrag(e, this.state);
				break;
			case "resizing":
				// A touch that never left the slop tapped the selected clip's trim zone
				if (this.trimFrom) {
					this.countTap(this.state.clipRef, e.timeStamp);
					this.cancelInteraction();
				} else this.completeResize(e, this.state);
				break;
			default:
				break;
		}
	}

	/** Once the browser takes a touch as a pan it sends pointercancel, so a pointerup here is a tap */
	private onTouchTap(e: PointerEvent): void {
		if (e.pointerId !== this.pressedId) return;
		// A drag or resize of the selected clip also ends here, on the container that captured it
		// A pinch cancels its fingers' lifts
		if (!isTouchPointer(e) || e.defaultPrevented || this.state.type !== "idle" || (e.target as HTMLElement).closest(".ss-clip")) return;
		this.stateManager.clearSelection();
	}

	/** Only a tap reaches here: a drag, lift, pan or trim ends some other way */
	private countTap({ trackIndex, clipIndex }: ClipRef, at: number): void {
		const clipId = this.stateManager.getClipAt(trackIndex, clipIndex)?.id ?? null;
		const double = clipId !== null && this.lastTap?.clipId === clipId && at - this.lastTap.at <= DOUBLE_TAP_MS;
		this.lastTap = double || clipId === null ? null : { clipId, at };
		// A mouse-first touchscreen, or a host without matchMedia such as jsdom, has no properties panel, so the double tap would only flash a text bar's popup
		const player = double && window.matchMedia?.("(pointer: coarse)").matches ? this.edit.getPlayerClip(trackIndex, clipIndex) : null;
		if (player && clipId) this.edit.actions.gesture("doubleTap", { clipId });
	}

	private onPointerCancel(e: PointerEvent): void {
		if (e.pointerId === this.pressedId) this.pressedId = null;
		if (this.state.type === "idle" || e.pointerId !== this.activePointerId) return;
		this.cancelInteraction();
	}

	/** Abandon the current interaction without executing any command */
	public cancelInteraction(): void {
		if (this.state.type === "dragging") this.cancelDrag(this.state);
		else if (this.state.type === "resizing") this.cancelResize(this.state);
		this.setIdle();
	}

	private cancelDrag(state: DraggingState): void {
		restoreClipElementStyles(state.clipElement, state.originalStyles);
		state.ghost.remove();
		this.feedbackElements = clearAllFeedback(this.feedbackElements, state.clipElement);
	}

	private cancelResize(state: ResizingState): void {
		const { clipElement, originalStart, originalLength } = state;
		clipElement.style.setProperty("--clip-start", String(originalStart));
		clipElement.style.setProperty("--clip-length", String(originalLength));
		hideSnapLine(this.feedbackElements.snapLine);
		hideDragTimeTooltip(this.feedbackElements.dragTimeTooltip);
	}

	private setIdle(): void {
		if (this.liftPoint && this.state.type === "dragging") this.state.clipElement.classList.remove("ss-clip--lifted");
		this.state = IDLE_STATE;
		this.activePointerId = -1;
		this.activePointerType = "";
		if (this.liftTimer) clearTimeout(this.liftTimer);
		this.liftTimer = null;
		this.liftEvent = null;
		this.liftClipId = null;
		this.liftPoint = null;
		if (this.edgeFrame !== null) cancelAnimationFrame(this.edgeFrame);
		this.edgeFrame = null;
		this.edgeMove = null;
		this.edgeStep = 0;
		this.edgeArmed = false;
	}

	private completeDrag(_e: PointerEvent, state: DraggingState): void {
		const { clipRef, clipElement, ghost, originalStyles, dragTarget, collisionResult, altKeyHeld, startTime, originalTrack } = state;

		// 1. Restore clip element styles
		restoreClipElementStyles(clipElement, originalStyles);

		// 2. Determine action
		const draggedClip = this.stateManager.getClipAt(clipRef.trackIndex, clipRef.clipIndex);
		const targetClip =
			dragTarget.type === "track" ? this.findContentClipAtPositionOnTrack(dragTarget.trackIndex, collisionResult.newStartTime, clipRef) : null;
		const existingLumaRef =
			targetClip && dragTarget.type === "track" ? this.stateManager.findAttachedLuma(targetClip.trackIndex, targetClip.clipIndex) : null;

		const action = determineDropAction({
			dragTarget,
			draggedAssetType: draggedClip?.config.asset?.type,
			altKeyHeld,
			targetClip,
			existingLumaRef,
			draggedClipRef: clipRef,
			startTime,
			newTime: collisionResult.newStartTime,
			originalTrack,
			pushOffset: collisionResult.pushOffset
		});

		// 3. Execute action
		this.executeDropAction(state, action, targetClip, existingLumaRef);

		// 4. Cleanup
		ghost.remove();
		this.feedbackElements = clearAllFeedback(this.feedbackElements, clipElement);
		this.setIdle();
	}

	private executeDropAction(state: DraggingState, action: DropAction, targetClip: ClipState | null, existingLumaRef: ClipRef | null): void {
		switch (action.type) {
			case "transform-and-attach":
				if (existingLumaRef) {
					console.warn("Cannot attach luma: target clip already has a luma mask");
					this.executeNormalMove(state, { type: "simple-move" });
				} else {
					this.executeTransformAndAttach(state, action.targetClip);
				}
				break;

			case "reattach-luma":
				this.executeReattachLuma(state, action.targetClip);
				break;

			case "detach-luma":
				if (existingLumaRef && targetClip) {
					console.warn("Cannot attach luma: target clip already has a luma mask");
				}
				this.executeDetachLuma(state);
				this.executeNormalMove(state, { type: "simple-move" });
				break;

			case "insert-track":
			case "move-with-push":
			case "simple-move":
			case "no-change":
				this.executeNormalMove(state, action);
				break;

			default: {
				const exhaustiveCheck: never = action;
				throw new Error(`Unhandled action type: ${(exhaustiveCheck as DropAction).type}`);
			}
		}
	}

	private executeTransformAndAttach(state: DraggingState, targetClip: ClipState): void {
		const { clipRef, originalTrack, dragTarget } = state;
		if (dragTarget.type !== "track") return;

		const command = new MoveAndAttachLumaCommand(
			originalTrack, // fromTrackIndex
			clipRef.clipIndex, // fromClipIndex
			dragTarget.trackIndex, // toTrackIndex
			targetClip.trackIndex, // contentTrackIndex
			targetClip.clipIndex, // contentClipIndex
			sec(targetClip.config.start) // targetStart
		);

		this.edit.executeEditCommand(command);

		this.playLumaAttachAnimation();
		this.config.onRequestRender?.();
	}

	private executeReattachLuma(state: DraggingState, targetClip: ClipState): void {
		const { clipRef, startTime, originalTrack, dragTarget } = state;
		if (dragTarget.type !== "track") return;

		const newTime = targetClip.config.start;

		// Get Player references BEFORE move
		const lumaPlayer = this.edit.getPlayerClip(clipRef.trackIndex, clipRef.clipIndex);
		const contentPlayer = this.edit.getPlayerClip(targetClip.trackIndex, targetClip.clipIndex);

		if (newTime !== startTime || dragTarget.trackIndex !== originalTrack) {
			const command = new MoveClipCommand(originalTrack, clipRef.clipIndex, dragTarget.trackIndex, sec(newTime));
			this.edit.executeEditCommand(command);
		}

		// Re-establish luma→content relationship using stable clip IDs
		const lumaIndices = lumaPlayer ? this.edit.findClipIndices(lumaPlayer) : null;
		if (lumaIndices && lumaPlayer?.clipId && contentPlayer?.clipId) {
			// Update relationship
			this.edit.setLumaContentRelationship(lumaPlayer.clipId, contentPlayer.clipId);

			// Sync timing to match content
			lumaPlayer.setResolvedTiming({
				start: contentPlayer.getStart(),
				length: contentPlayer.getLength()
			});
			lumaPlayer.reconfigureAfterRestore();

			// Update document (bypassing command for this immediate sync)
			this.edit.getDocument()?.updateClip(lumaIndices.trackIndex, lumaIndices.clipIndex, {
				start: contentPlayer.getStart(),
				length: contentPlayer.getLength()
			});
		}
	}

	private executeDetachLuma(state: DraggingState): void {
		const { clipRef } = state;

		// Get the clip's asset to infer original type
		const clip = this.edit.getClip(clipRef.trackIndex, clipRef.clipIndex);
		if (!clip?.asset) return;

		const { src } = clip.asset as { src?: string };
		if (!src) return;

		// Infer original type from URL extension
		const originalType = inferAssetTypeFromUrl(src);

		const detachCmd = new DetachLumaCommand(clipRef.trackIndex, clipRef.clipIndex, originalType);
		this.edit.executeEditCommand(detachCmd);
	}

	private executeNormalMove(state: DraggingState, action: DropAction): void {
		const { clipRef, originalTrack, dragTarget, collisionResult, startTime } = state;
		const newTime = collisionResult.newStartTime;

		// Get attached luma Player BEFORE move
		const lumaPlayer = this.stateManager.getAttachedLumaPlayer(clipRef.trackIndex, clipRef.clipIndex);

		switch (action.type) {
			case "insert-track": {
				const command = new CreateTrackAndMoveClipCommand(action.insertionIndex, originalTrack, clipRef.clipIndex, sec(newTime));
				this.edit.executeEditCommand(command);
				this.moveLumaWithContent(lumaPlayer, action.insertionIndex, newTime);
				break;
			}
			case "move-with-push": {
				if (dragTarget.type !== "track") return;
				const command = new MoveClipWithPushCommand(originalTrack, clipRef.clipIndex, dragTarget.trackIndex, sec(newTime), sec(action.pushOffset));
				this.edit.executeEditCommand(command);
				this.moveLumaWithContent(lumaPlayer, dragTarget.trackIndex, newTime);
				break;
			}
			case "simple-move": {
				if (dragTarget.type !== "track") return;
				if (newTime !== startTime || dragTarget.trackIndex !== originalTrack) {
					const command = new MoveClipCommand(originalTrack, clipRef.clipIndex, dragTarget.trackIndex, sec(newTime));
					this.edit.executeEditCommand(command);
					this.moveLumaWithContent(lumaPlayer, dragTarget.trackIndex, newTime);
				}
				break;
			}
			case "no-change":
				// Nothing to do
				break;
			default:
				// Other action types handled elsewhere
				break;
		}
	}

	private playLumaAttachAnimation(): void {
		if (this.feedbackElements.lumaTargetClipElement) {
			const targetElement = this.feedbackElements.lumaTargetClipElement;
			targetElement.classList.remove("ss-clip-luma-target");
			targetElement.classList.add("ss-clip-luma-attached");
			setTimeout(() => targetElement.classList.remove("ss-clip-luma-attached"), 600);
			this.feedbackElements.lumaTargetClipElement = null;
		}
		hideLumaConnectionLine(this.feedbackElements.lumaConnectionLine);
	}

	private completeResize(e: PointerEvent, state: ResizingState): void {
		const { clipRef, edge, originalStart, originalLength } = state;

		let time = sec(this.pointerTime(e) - state.grabOffset);

		// Apply snapping
		const snappedTime = this.applySnap(time);
		if (snappedTime !== null) {
			time = snappedTime;
		}

		// Get attached luma Player reference BEFORE changes (stable across index changes)
		const lumaPlayer = this.stateManager.getAttachedLumaPlayer(clipRef.trackIndex, clipRef.clipIndex);

		if (edge === "left") {
			// Resize from left edge (keep end fixed, change start and length)
			const { start: newStart, trim } = this.resolveStartEdge(clipRef, originalStart, originalLength, time);

			if (newStart !== originalStart) {
				const targets: StartTrimTarget[] = [{ ...clipRef, trim }];

				// Also trim attached luma clip
				const lumaIndices = lumaPlayer ? this.edit.findClipIndices(lumaPlayer) : null;
				if (lumaPlayer && lumaIndices) targets.push({ ...lumaIndices, trim: lumaPlayer.getStartTrim(newStart - originalStart)?.trim });

				this.edit.executeEditCommand(new TrimClipStartCommand(targets, newStart, sec(originalStart + originalLength - newStart)));
			}
		} else {
			// Resize from right edge (keep start fixed, change length)
			const maxLength = this.getResizeMaxLength(clipRef, originalLength);
			const newLength = Math.max(0.1, Math.min(time - originalStart, maxLength ?? Infinity));

			if (newLength !== originalLength) {
				const command = new ResizeClipCommand(clipRef.trackIndex, clipRef.clipIndex, sec(newLength));
				this.edit.executeEditCommand(command);

				// Also resize attached luma to match
				if (lumaPlayer) {
					const lumaIndices = this.edit.findClipIndices(lumaPlayer);
					if (lumaIndices) {
						const lumaResizeCommand = new ResizeClipCommand(lumaIndices.trackIndex, lumaIndices.clipIndex, sec(newLength));
						this.edit.executeEditCommand(lumaResizeCommand);
					}
				}
			}
		}

		// Cleanup
		hideSnapLine(this.feedbackElements.snapLine);
		hideDragTimeTooltip(this.feedbackElements.dragTimeTooltip);
		this.setIdle();
	}

	private moveLumaWithContent(lumaPlayer: ReturnType<TimelineStateManager["getAttachedLumaPlayer"]>, targetTrack: number, newTime: number): void {
		if (!lumaPlayer) return;
		const lumaIndices = this.edit.findClipIndices(lumaPlayer);
		if (!lumaIndices) return;
		const cmd = new MoveClipCommand(lumaIndices.trackIndex, lumaIndices.clipIndex, targetTrack, sec(newTime));
		this.edit.executeEditCommand(cmd);
	}

	/** Timeline time under the pointer */
	private pointerTime({ clientX }: { clientX: number }): Seconds {
		const rect = this.tracksContainer.getBoundingClientRect();
		const { pixelsPerSecond, origin } = this.stateManager.getViewport();
		return viewXToTime(clientX - rect.left + this.tracksContainer.scrollLeft, pixelsPerSecond, origin);
	}

	/** The track a clip dropped at a client point lands on, one past the last below them, and the time under it */
	public dropPoint(clientX: number, clientY: number): { trackIndex: number; start: Seconds } {
		const tops = buildTrackYPositions(this.stateManager.getTracks(), this.getHeights());
		const y = clientY - this.tracksContainer.getBoundingClientRect().top + this.tracksContainer.scrollTop;
		const below = tops.findIndex(top => top > y);
		return { trackIndex: below === -1 ? tops.length - 1 : below - 1, start: this.pointerTime({ clientX }) };
	}

	/**
	 * Start edge for a left resize, clamped to the minimum length and to the source before the asset's in-point,
	 * with the trim that cuts the footage to match. No trim when the asset has no in-point.
	 */
	private resolveStartEdge(clipRef: ClipRef, originalStart: number, originalLength: number, time: number): { start: Seconds; trim?: number } {
		const start = Math.max(0, Math.min(time, originalStart + originalLength - 0.1));
		const delta = start - originalStart;
		const startTrim = this.edit.getPlayerClip(clipRef.trackIndex, clipRef.clipIndex)?.getStartTrim(delta);
		if (!startTrim) return { start: sec(start) };

		// Rebuilding an unclamped start from its delta would add float error to a snapped time
		return { start: sec(startTrim.delta === delta ? start : originalStart + startTrim.delta), trim: startTrim.trim };
	}

	/**
	 * Longest length a resize may grow the clip to, or null when unbounded.
	 */
	private getResizeMaxLength(clipRef: ClipRef, originalLength: number): number | null {
		const maxLength = this.edit.getPlayerClip(clipRef.trackIndex, clipRef.clipIndex)?.getMaxLength() ?? null;
		return maxLength === null ? null : Math.max(maxLength, originalLength);
	}

	/** Resolve clip collision based on clip boundaries (delegates to pure function) */
	private resolveClipCollisionOnTrack(trackIndex: number, desiredStart: Seconds, clipLength: Seconds, excludeClip: ClipRef): CollisionResult {
		const track = this.stateManager.getTracks()[trackIndex];
		if (!track) {
			return { newStartTime: desiredStart, pushOffset: sec(0) };
		}

		return resolveClipCollision({
			track,
			desiredStart,
			clipLength,
			excludeClip
		});
	}

	/** Find a non-luma content clip at the given position on a track (delegates to pure function) */
	private findContentClipAtPositionOnTrack(trackIndex: number, time: Seconds, excludeClipRef?: ClipRef): ClipState | null {
		const track = this.stateManager.getTracks()[trackIndex];
		if (!track) return null;

		return findContentClipAtPosition({
			track,
			time,
			excludeClip: excludeClipRef
		});
	}

	private buildSnapPointsForClip(excludeClip: ClipRef): void {
		const playback = this.stateManager.getPlayback();
		const tracks = this.stateManager.getTracks();

		this.snapPoints = buildSnapPoints({
			tracks,
			playheadTime: playback.time,
			excludeClip
		});
	}

	private applySnap(time: Seconds): Seconds | null {
		if (!this.edit.editorState.get().snapping) return null;
		const pps = this.stateManager.getViewport().pixelsPerSecond;

		return findNearestSnapPoint({
			time,
			snapPoints: this.snapPoints,
			snapThresholdPx: this.config.snapThreshold,
			pixelsPerSecond: pps
		});
	}

	/** Get effective track heights from components (pull-based, always current) */
	private getHeights(): number[] {
		return this.trackList.getEffectiveHeights();
	}

	/** Get drag target at Y position (delegates to pure function) */
	private getDragTargetAtYPosition(y: number): DragTarget {
		const tracks = this.stateManager.getTracks();
		const { scrollTop, clientHeight } = this.tracksContainer;
		// A pointer pushed past an edge to scroll aims at the row coming into view, not one still hidden
		return getDragTargetAtY(Math.min(Math.max(y, scrollTop), scrollTop + clientHeight), tracks, this.getHeights());
	}

	private getTrackYPosition(trackIndex: number): number {
		const tracks = this.stateManager.getTracks();
		const positions = buildTrackYPositions(tracks, this.getHeights());
		return getTrackYPosition(trackIndex, positions);
	}

	// ========== Mask Pick ==========

	/** Why the clip can't mask one here, or undefined when it can */
	public getMaskRefusal(clipId: string): string | undefined {
		const at = this.edit.getClipPositionById(clipId);
		if (!at) return `No clip with id ${clipId}`;
		const type = this.stateManager.getClipAt(at.trackIndex, at.clipIndex)?.config.asset?.type;
		if (type !== "image" && type !== "video") return "Only an image or video can be a mask";
		return this.maskTargets(clipId).length > 0 ? undefined : "No clip here can take a mask";
	}

	/** Highlights the clips this one can mask and attaches it to the next one tapped or clicked. Null ends a pick. The editor state's `maskPick` follows. */
	public pickMask(clipId: string | null): void {
		this.endMaskPick();
		if (clipId === null) return;
		// The pick takes the lift that would end a drag or a trim
		this.cancelInteraction();
		this.maskPick = { clipId };
		this.lastTap = null;
		this.maskTargets(clipId).forEach(el => el.classList.add("ss-clip-luma-target"));
		this.tracksContainer.toggleAttribute("data-picking", true);
		// Captured, so a press, lift or right-click on a clip never reaches its select, drag, lift or menu handlers
		this.tracksContainer.addEventListener("pointerdown", this.onPickPress, true);
		this.tracksContainer.addEventListener("pointerup", this.onPickLift, true);
		this.tracksContainer.addEventListener("contextmenu", swallow, true);
		document.addEventListener("pointerup", this.onLiftElsewhere, true);
		document.addEventListener("keydown", this.onPickKey, true);
		PICK_ENDERS.forEach(name => this.edit.events.on(name, this.endMaskPick));
		this.edit.editorState.set({ maskPick: clipId });
	}

	private readonly endMaskPick = (): void => {
		if (!this.maskPick) return;
		this.maskPick = null;
		this.tracksContainer.toggleAttribute("data-picking", false);
		this.tracksContainer.removeEventListener("pointerdown", this.onPickPress, true);
		this.tracksContainer.removeEventListener("pointerup", this.onPickLift, true);
		this.tracksContainer.removeEventListener("contextmenu", swallow, true);
		document.removeEventListener("pointerup", this.onLiftElsewhere, true);
		document.removeEventListener("keydown", this.onPickKey, true);
		PICK_ENDERS.forEach(name => this.edit.events.off(name, this.endMaskPick));
		this.tracksContainer.querySelectorAll(".ss-clip-luma-target").forEach(el => el.classList.remove("ss-clip-luma-target"));
		this.edit.editorState.set({ maskPick: null });
	};

	private readonly onPickPress = (e: PointerEvent): void => {
		e.stopPropagation();
		if (this.maskPick) this.maskPick.press = { x: e.clientX, y: e.clientY };
	};

	/** A lift where it was pressed is a tap or a click: a pan ends in pointercancel */
	private readonly onPickLift = (e: PointerEvent): void => {
		e.stopPropagation();
		// A pinch cancels its fingers' lifts
		if (!this.maskPick || e.defaultPrevented || e.button !== 0) return;
		// The click this lift makes would otherwise reach a badge or menu button under it
		const disarm = () => this.tracksContainer.removeEventListener("click", swallow, true);
		this.tracksContainer.addEventListener("click", swallow, { capture: true, once: true });
		document.addEventListener("pointerdown", disarm, { capture: true, once: true });
		setTimeout(disarm, CLICK_AFTER_LIFT_MS);

		// A swipe the browser doesn't pan still lifts
		const { press } = this.maskPick;
		if (!press || distance(e.clientX - press.x, e.clientY - press.y) > LIFT_SLOP_PX) return;
		const target = (e.target as HTMLElement).closest<HTMLElement>(".ss-clip-luma-target");
		const maskRef = this.edit.getClipPositionById(this.maskPick.clipId);
		this.endMaskPick();

		const ref = target && clipRefOf(target);
		const clip = ref && this.stateManager.getClipAt(ref.trackIndex, ref.clipIndex);
		if (!target || !clip || !maskRef) return;
		const { trackIndex, clipIndex, config } = clip;
		this.edit.executeEditCommand(
			new MoveAndAttachLumaCommand(maskRef.trackIndex, maskRef.clipIndex, trackIndex, trackIndex, clipIndex, sec(config.start))
		);
		this.feedbackElements.lumaTargetClipElement = target;
		this.playLumaAttachAnimation();
		this.config.onRequestRender?.();
	};

	/** The tracks decide their own lifts, and an action bar's buttons say themselves when one ends a pick */
	private readonly onLiftElsewhere = (e: PointerEvent): void => {
		const target = e.target as Element;
		if (!this.tracksContainer.contains(target) && !target.closest(BAR_PLACES)) this.endMaskPick();
	};

	private readonly onPickKey = (e: KeyboardEvent): void => {
		if (e.key === "Escape") this.endMaskPick();
	};

	/** The rendered clips this one could mask by the Alt-drop rules, less those a mask has nothing to show on */
	private maskTargets(clipId: string): HTMLElement[] {
		const maskRef = this.edit.getClipPositionById(clipId);
		const maskType = maskRef && this.stateManager.getClipAt(maskRef.trackIndex, maskRef.clipIndex)?.config.asset?.type;
		if (!maskRef || !maskType) return [];

		return [...this.tracksContainer.querySelectorAll<HTMLElement>(".ss-clip")].filter(el => {
			const { trackIndex, clipIndex } = clipRefOf(el);
			const clip = this.stateManager.getClipAt(trackIndex, clipIndex);
			if (!clip || UNMASKABLE.has(clip.config.asset?.type ?? "")) return false;
			// The tapped clip's start stands in for where a dragged mask would be dropped
			const targetClip = this.findContentClipAtPositionOnTrack(trackIndex, sec(clip.config.start), maskRef);
			const behavior = determineDragBehavior({
				dragTarget: { type: "track", trackIndex },
				draggedAssetType: maskType,
				altKeyHeld: true,
				targetClip,
				existingLumaRef: this.stateManager.findAttachedLuma(trackIndex, clipIndex),
				draggedClipRef: maskRef
			});
			return targetClip === clip && behavior.type === "luma-attach";
		});
	}

	// ========== Visual State Queries ==========

	public isDragging(trackIndex: number, clipIndex: number): boolean {
		if (this.state.type !== "dragging") return false;
		return this.state.clipRef.trackIndex === trackIndex && this.state.clipRef.clipIndex === clipIndex;
	}

	public isResizing(trackIndex: number, clipIndex: number): boolean {
		if (this.state.type !== "resizing") return false;
		return this.state.clipRef.trackIndex === trackIndex && this.state.clipRef.clipIndex === clipIndex;
	}

	public dispose(): void {
		this.endMaskPick();
		this.cancelInteraction();

		this.tracksContainer.removeEventListener("pointerdown", this.handlePointerDown);
		this.tracksContainer.removeEventListener("pointerup", this.handleTouchTap);
		document.removeEventListener("pointermove", this.handlePointerMove);
		document.removeEventListener("pointerup", this.handlePointerUp);
		document.removeEventListener("pointercancel", this.handlePointerCancel);
		this.tracksContainer.removeEventListener("touchmove", this.handleLiftedTouchMove);

		// Dispose all feedback elements (stateless, idempotent)
		disposeFeedbackElements(this.feedbackElements);
	}
}
