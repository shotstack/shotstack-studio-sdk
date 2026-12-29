import type { CanvasGesture, Pair } from "@canvas/canvas-gestures";
import type { Player } from "@canvas/players/player";
import type { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import {
	calculateCornerScale,
	calculateEdgeResize,
	clampDimensions,
	roundDimensions,
	detectCornerZone,
	detectEdgeZone,
	INTERACTION_CONSTANTS,
	type OriginalDimensions
} from "@core/interaction/clip-interaction";
import {
	SELECTION_CONSTANTS,
	CORNER_NAMES,
	CURSOR_BASE_ANGLES,
	type CornerName,
	buildResizeCursor,
	buildRotationCursor,
	calculateHitArea
} from "@core/interaction/selection-overlay";
import {
	type ClipBounds,
	createClipBounds,
	createSnapContext,
	filterContainedClips,
	snap,
	snapRotation,
	DEFAULT_ROTATION_SNAP_THRESHOLD,
	visualToLogical
} from "@core/interaction/snap-system";
import { isKeyframedValue } from "@core/shared/clip-utils";
import { updateSvgViewBox, isSimpleRectSvg } from "@core/shared/svg-utils";
import { Pointer } from "@inputs/pointer";
import type { Size, Vector } from "@layouts/geometry";
import { absoluteToRelative } from "@layouts/position-builder";
import type { ResolvedClip, SvgAsset } from "@schemas";
import * as pixi from "pixi.js";

type ScaleDirection = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";
type EdgeDirection = "left" | "right" | "top" | "bottom";
type ClipChange = { offset?: Vector; width?: number; height?: number; transform?: ResolvedClip["transform"] };

/**
 * SelectionHandles renders selection UI (outline + resize handles) on selected players
 * and handles all drag/resize/rotate interactions.
 *
 * This class decouples interaction logic from Player, allowing Canvas to work as a pure renderer.
 */
// Side pills, in corner handle sizes
const EDGE_HANDLE_LENGTH = 2.5;
const EDGE_HANDLE_THICKNESS = 0.5;

// Dimension label style
const DIMENSION_FONT_SIZE = 11;
const DIMENSION_PADDING_X = 6;
const DIMENSION_PADDING_Y = 3;
const DIMENSION_GAP = 8; // px below the clip outline

// Focus glow style — matches timeline .ss-clip.focused orange
const FOCUS_COLOR = 0xffab00;
const FOCUS_OUTLINE_WIDTH = 2;

type SelectionLook = {
	colour: pixi.ColorSource;
	active: pixi.ColorSource;
	width: number;
	fill: pixi.ColorSource | null;
	border: pixi.ColorSource | null;
	size: number;
	radius: number;
};

const DEFAULT_LOOK: SelectionLook = {
	colour: SELECTION_CONSTANTS.DEFAULT_COLOR,
	active: SELECTION_CONSTANTS.ACTIVE_COLOR,
	width: SELECTION_CONSTANTS.OUTLINE_WIDTH,
	fill: null,
	border: null,
	size: SELECTION_CONSTANTS.SCALE_HANDLE_RADIUS * 2,
	radius: 1
};

/** The theme's `--ss-selection*` variables where the canvas sits in the page, each falling back to ours */
function readLook(canvas: unknown): SelectionLook {
	// Only a canvas in the document has the page's styles; anything else keeps ours
	const style = (canvas as Partial<Element> | undefined)?.isConnected ? getComputedStyle(canvas as Element) : null;
	const read = (suffix: string): string => style?.getPropertyValue(`--ss-selection${suffix}`).trim() ?? "";
	const colour = <T>(suffix: string, fallback: T): pixi.Color | T => {
		const value = read(suffix);
		try {
			return value ? new pixi.Color(value) : fallback;
		} catch {
			return fallback;
		}
	};
	const length = (suffix: string, fallback: number): number => {
		const px = /^(\d*\.?\d+)(px)?$/.exec(read(suffix));
		return px ? Number(px[1]) : fallback;
	};
	return {
		colour: colour("", DEFAULT_LOOK.colour),
		active: colour("-active", DEFAULT_LOOK.active),
		width: length("-width", DEFAULT_LOOK.width),
		fill: colour("-handle", null),
		border: colour("-handle-border", null),
		size: length("-handle-size", DEFAULT_LOOK.size),
		radius: length("-handle-radius", DEFAULT_LOOK.radius)
	};
}

export class SelectionHandles {
	private container: pixi.Container;
	private outline: pixi.Graphics;
	private handles: Map<CornerName, pixi.Graphics>;
	private edgeHandles: Map<EdgeDirection, pixi.Graphics>;
	private app: pixi.Application | null = null;
	// Read on each draw, so presses test against the handles on screen
	private look = DEFAULT_LOOK;

	// Dimension label shown during resize (lives in overlay parent, not rotated container)
	private dimensionContainer: pixi.Container;
	private dimensionBackground: pixi.Graphics;
	private dimensionLabel: pixi.Text;

	// Selection state
	private selectedPlayer: Player | null = null;
	private selectedClipId: string | null = null;

	// Focus glow state (visual-only, no interaction)
	private focusedPlayer: Player | null = null;
	private focusContainer: pixi.Container;
	private focusOutline: pixi.Graphics;

	// Interaction state
	private isHovering = false;
	private isDragging = false;
	private dragOffset: Vector = { x: 0, y: 0 };

	private scaleDirection: ScaleDirection | null = null;
	private edgeDragDirection: EdgeDirection | null = null;
	private edgeDragStart: Vector = { x: 0, y: 0 };
	private originalDimensions: { width: number; height: number; offsetX: number; offsetY: number } | null = null;

	private isRotating = false;
	private activePointerId: number | null = null;
	private rotationStart: number | null = null;
	private initialRotation = 0;

	private initialClipConfiguration: ResolvedClip | null = null;

	// Final drag state
	private finalDragState: ClipChange | null = null;

	// Whether the current touch sequence's first finger landed on the selected clip, handles included.
	private touchOnClip = false;
	// Where a touch gesture pressed, until it moves past the slop.
	private slopFrom: Vector | null = null;
	private pinch: { initial: ResolvedClip; size: OriginalDimensions; angle: number; moved: ClipChange | null } | null = null;

	// Bound event handlers for cleanup
	private onClipSelectedBound: (payload: { trackIndex: number; clipIndex: number }) => void;
	private onSelectionClearedBound: () => void;
	private onClipFocusedBound: (payload: { trackIndex: number; clipIndex: number }) => void;
	private onClipBlurredBound: () => void;
	private onGestureStartedBound: (gesture: CanvasGesture) => void;
	private onPointerDownBound: (event: pixi.FederatedPointerEvent) => void;
	private onTouchDownBound: (event: pixi.FederatedPointerEvent) => void;
	private onPointerMoveBound: (event: pixi.FederatedPointerEvent) => void;
	private onPointerUpBound: () => void;
	private onPointerCancelBound: (event: PointerEvent) => void;

	constructor(private edit: Edit) {
		this.container = new pixi.Container();
		this.container.zIndex = 18;
		this.container.sortableChildren = true;

		this.outline = new pixi.Graphics();
		this.handles = new Map();
		this.edgeHandles = new Map();

		// Focus glow container (below selection, no interaction)
		this.focusContainer = new pixi.Container();
		this.focusContainer.zIndex = 17;
		this.focusContainer.visible = false;
		this.focusOutline = new pixi.Graphics();
		this.focusContainer.addChild(this.focusOutline);

		// Dimension label (axis-aligned, not rotated with the clip)
		this.dimensionContainer = new pixi.Container();
		this.dimensionContainer.zIndex = 20;
		this.dimensionContainer.visible = false;
		this.dimensionBackground = new pixi.Graphics();
		this.dimensionLabel = new pixi.Text({
			text: "",
			style: {
				fontFamily: "system-ui, -apple-system, sans-serif",
				fontSize: DIMENSION_FONT_SIZE,
				fill: "#ffffff"
			}
		});
		this.dimensionContainer.addChild(this.dimensionBackground);
		this.dimensionContainer.addChild(this.dimensionLabel);

		// Bind event handlers
		this.onClipSelectedBound = this.onClipSelected.bind(this);
		this.onSelectionClearedBound = this.onSelectionCleared.bind(this);
		this.onClipFocusedBound = this.onClipFocused.bind(this);
		this.onClipBlurredBound = this.onClipBlurred.bind(this);
		this.onGestureStartedBound = this.onGestureStarted.bind(this);
		this.onPointerDownBound = this.onPointerDown.bind(this);
		this.onTouchDownBound = this.onTouchDown.bind(this);
		this.onPointerMoveBound = this.onPointerMove.bind(this);
		this.onPointerUpBound = this.onPointerUp.bind(this);
		this.onPointerCancelBound = this.onPointerCancel.bind(this);

		// Listen to selection events
		this.edit.events.on(EditEvent.ClipSelected, this.onClipSelectedBound);
		this.edit.events.on(EditEvent.SelectionCleared, this.onSelectionClearedBound);

		// Listen to focus events (internal)
		const internal = this.edit.getInternalEvents();
		internal.on(InternalEvent.ClipFocused, this.onClipFocusedBound);
		internal.on(InternalEvent.ClipBlurred, this.onClipBlurredBound);
		internal.on(InternalEvent.CanvasGestureStarted, this.onGestureStartedBound);
		internal.on(InternalEvent.CanvasRefitted, this.onRefitted);
	}

	mount(parent: pixi.Container, app: pixi.Application): void {
		this.app = app;

		// Create outline
		this.outline.eventMode = "static";
		this.container.addChild(this.outline);

		// Create corner handles
		const corners: CornerName[] = ["topLeft", "topRight", "bottomRight", "bottomLeft"];
		for (const corner of corners) {
			const handle = new pixi.Graphics();
			handle.zIndex = 19;
			handle.eventMode = "static";
			this.handles.set(corner, handle);
			this.container.addChild(handle);
		}

		// Create edge handles (for players that support edge resize)
		const edges: EdgeDirection[] = ["top", "bottom", "left", "right"];
		for (const edge of edges) {
			const handle = new pixi.Graphics();
			handle.zIndex = 19;
			handle.eventMode = "static";
			this.edgeHandles.set(edge, handle);
			this.container.addChild(handle);
		}

		parent.addChild(this.focusContainer);
		parent.addChild(this.container);
		parent.addChild(this.dimensionContainer);

		// Setup pointer events on the stage
		app.stage.on("pointerdown", this.onPointerDownBound);
		// Capture, so a touch zone reaching past the outline is claimed before the background or a clip under it.
		app.stage.on("pointerdowncapture", this.onTouchDownBound);
		app.stage.on("globalpointermove", this.onPointerMoveBound);
		app.stage.on("pointerup", this.onPointerUpBound);
		app.stage.on("pointerupoutside", this.onPointerUpBound);
		// Pixi maps no pointercancel, so a cancelled pointer would never reach pointerup.
		app.canvas.addEventListener("pointercancel", this.onPointerCancelBound);

		// A clip selected before these handles existed sent its event before they listened
		const selected = this.edit.getSelectedClipInfo();
		if (selected) this.onClipSelected(selected);
	}

	update(): void {
		// Sync position/scale with selected player each frame
		if (this.selectedPlayer) {
			this.syncToPlayer();
		}
		if (this.focusedPlayer) {
			this.syncFocusToPlayer();
		}
	}

	draw(): void {
		this.look = readLook(this.app?.canvas);
		if (!this.selectedPlayer || !this.selectedPlayer.isActive() || this.edit.isInExportMode()) {
			this.container.visible = false;
			this.focusContainer.visible = false;
			return;
		}

		this.container.visible = true;
		this.drawOutline();
		this.drawHandles();

		this.drawFocusGlow();
	}

	dispose(): void {
		this.edit.events.off(EditEvent.ClipSelected, this.onClipSelectedBound);
		this.edit.events.off(EditEvent.SelectionCleared, this.onSelectionClearedBound);

		const internal = this.edit.getInternalEvents();
		internal.off(InternalEvent.ClipFocused, this.onClipFocusedBound);
		internal.off(InternalEvent.ClipBlurred, this.onClipBlurredBound);
		internal.off(InternalEvent.CanvasGestureStarted, this.onGestureStartedBound);
		internal.off(InternalEvent.CanvasRefitted, this.onRefitted);

		if (this.app) {
			this.app.stage.off("pointerdown", this.onPointerDownBound);
			this.app.stage.off("pointerdowncapture", this.onTouchDownBound);
			this.app.stage.off("globalpointermove", this.onPointerMoveBound);
			this.app.stage.off("pointerup", this.onPointerUpBound);
			this.app.stage.off("pointerupoutside", this.onPointerUpBound);
			this.app.canvas.removeEventListener("pointercancel", this.onPointerCancelBound);
		}

		this.outline.destroy();
		for (const handle of this.handles.values()) {
			handle.destroy();
		}
		for (const handle of this.edgeHandles.values()) {
			handle.destroy();
		}
		this.container.destroy();
		this.focusOutline.destroy();
		this.focusContainer.destroy();
		this.dimensionLabel.destroy();
		this.dimensionBackground.destroy();
		this.dimensionContainer.destroy();
	}

	// ─── Selection Event Handlers ────────────────────────────────────────────────

	private getVisualPlayer(trackIndex: number, clipIndex: number): Player | null {
		const player = this.edit.getPlayerClip(trackIndex, clipIndex);
		const type = player?.clipConfiguration.asset.type;
		return type === "audio" || type === "text-to-speech" ? null : player;
	}

	private onClipSelected({ trackIndex, clipIndex }: { trackIndex: number; clipIndex: number }): void {
		const player = this.getVisualPlayer(trackIndex, clipIndex);
		if (!player) {
			this.onSelectionCleared();
			return;
		}

		// A pinch belongs to the clip it started on, so that clip goes back before the selection moves.
		if (player?.clipId !== this.selectedClipId) this.dropPinch();
		this.selectedPlayer = player;
		this.selectedClipId = player.clipId ?? null;
	}

	private onSelectionCleared(): void {
		this.dropPinch();
		this.selectedPlayer = null;
		this.selectedClipId = null;
		this.resetDragState();
	}

	// ─── Focus Event Handlers ───────────────────────────────────────────────────

	private onClipFocused({ trackIndex, clipIndex }: { trackIndex: number; clipIndex: number }): void {
		this.focusedPlayer = this.getVisualPlayer(trackIndex, clipIndex);
	}

	private onClipBlurred(): void {
		this.focusedPlayer = null;
		this.focusContainer.visible = false;
	}

	// ─── Focus Glow Rendering ───────────────────────────────────────────────────

	private syncFocusToPlayer(): void {
		if (!this.focusedPlayer) return;
		const playerContainer = this.focusedPlayer.getContainer();
		this.focusContainer.position.copyFrom(playerContainer.position);
		this.focusContainer.scale.copyFrom(playerContainer.scale);
		this.focusContainer.rotation = playerContainer.rotation;
		this.focusContainer.pivot.copyFrom(playerContainer.pivot);
	}

	private drawFocusGlow(): void {
		if (!this.focusedPlayer || !this.focusedPlayer.isActive() || this.edit.isInExportMode()) {
			this.focusContainer.visible = false;
			return;
		}

		this.focusContainer.visible = true;
		const size = this.focusedPlayer.getSize();
		const playerScale = this.focusedPlayer.getScale();
		const canvasZoom = this.edit.getCanvasZoom();
		const uiScale = playerScale * canvasZoom;

		this.focusOutline.clear();
		this.focusOutline.strokeStyle = { width: (FOCUS_OUTLINE_WIDTH * 2) / uiScale, color: FOCUS_COLOR, alpha: 0.45 };
		this.focusOutline.rect(0, 0, size.width, size.height);
		this.focusOutline.stroke();
	}

	// ─── Rendering ───────────────────────────────────────────────────────────────

	private syncToPlayer(): void {
		if (!this.selectedPlayer) return;

		const playerContainer = this.selectedPlayer.getContainer();

		// Match player's transform
		this.container.position.copyFrom(playerContainer.position);
		this.container.scale.copyFrom(playerContainer.scale);
		this.container.rotation = playerContainer.rotation;
		this.container.pivot.copyFrom(playerContainer.pivot);
	}

	private drawOutline(): void {
		if (!this.selectedPlayer) return;
		const size = this.selectedPlayer.getSize();
		const uiScale = this.getUIScale();
		const color = this.isHovering || this.isDragging ? this.look.active : this.look.colour;

		this.outline.clear();
		this.outline.rect(0, 0, size.width, size.height);
		this.outline.strokeStyle = { width: this.look.width / uiScale, color };
		this.outline.stroke();

		// Expand hit area to cover rotation zones outside corners
		const hitRect = calculateHitArea(size, uiScale);
		this.outline.hitArea = new pixi.Rectangle(hitRect.x, hitRect.y, hitRect.width, hitRect.height);
	}

	private drawHandles(): void {
		if (!this.selectedPlayer) return;
		const uiScale = this.getUIScale();
		const { fill, border } = this.look;
		const color = fill ?? (this.isHovering || this.isDragging ? this.look.active : this.look.colour);
		const handleSize = this.look.size / uiScale;

		const size = this.selectedPlayer.getSize();
		// Corner positions
		const positions: Record<CornerName, Vector> = {
			topLeft: { x: 0, y: 0 },
			topRight: { x: size.width, y: 0 },
			bottomRight: { x: size.width, y: size.height },
			bottomLeft: { x: 0, y: size.height }
		};
		const cornerRadius = this.look.radius / uiScale;

		for (const [corner, handle] of this.handles) {
			const pos = positions[corner];
			handle.fillStyle = { color };
			handle
				.clear()
				.roundRect(pos.x - handleSize / 2, pos.y - handleSize / 2, handleSize, handleSize, cornerRadius)
				.fill({ color });
			if (border) handle.stroke({ width: 1 / uiScale, color: border });

			// Set cursor
			handle.cursor = this.getCornerResizeCursor(corner);
		}

		// Draw edge handles for players that support edge resize
		this.drawEdgeHandles(size, uiScale, color);
	}

	private drawEdgeHandles(size: { width: number; height: number }, uiScale: number, color: pixi.ColorSource): void {
		const supportsEdge = this.selectedPlayer?.supportsEdgeResize() ?? false;
		const { border } = this.look;

		// Edge handle dimensions scaled for current zoom
		const barLength = (this.look.size * EDGE_HANDLE_LENGTH) / uiScale;
		const barThickness = (this.look.size * EDGE_HANDLE_THICKNESS) / uiScale;
		const borderRadius = barThickness / 2; // Pill-shaped rounded corners

		// Edge midpoint positions
		const edgePositions: Record<EdgeDirection, { x: number; y: number; isHorizontal: boolean }> = {
			top: { x: size.width / 2, y: 0, isHorizontal: true },
			bottom: { x: size.width / 2, y: size.height, isHorizontal: true },
			left: { x: 0, y: size.height / 2, isHorizontal: false },
			right: { x: size.width, y: size.height / 2, isHorizontal: false }
		};

		for (const [edge, handle] of this.edgeHandles) {
			handle.clear();

			// Hide edge handles if player doesn't support edge resize
			if (!supportsEdge) {
				handle.visible = false;
			} else {
				handle.visible = true;
				const pos = edgePositions[edge];
				const [width, height] = pos.isHorizontal ? [barLength, barThickness] : [barThickness, barLength];
				handle.roundRect(pos.x - width / 2, pos.y - height / 2, width, height, borderRadius).fill({ color });
				if (border) handle.stroke({ width: 1 / uiScale, color: border });

				// Set resize cursor
				const rotation = this.selectedPlayer?.getRotation() ?? 0;
				const baseAngle = CURSOR_BASE_ANGLES[edge] ?? 0;
				handle.cursor = buildResizeCursor(baseAngle + rotation);
			}
		}
	}

	private getUIScale(): number {
		if (!this.selectedPlayer) return 1;
		const playerScale = this.selectedPlayer.getScale();
		const canvasZoom = this.edit.getCanvasZoom();
		return playerScale * canvasZoom;
	}

	// ─── Pointer Event Handlers ──────────────────────────────────────────────────

	private onPointerDown(event: pixi.FederatedPointerEvent): void {
		// Pixi still calls the stage's own listeners after a capture claim when the stage is the target.
		if (event.propagationStopped) return;
		if (event.button !== Pointer.ButtonLeftClick) return;
		if (!this.selectedPlayer) return;

		// Check if click is on selected player
		const playerContainer = this.selectedPlayer.getContainer();
		const localPoint = event.getLocalPosition(playerContainer);
		const size = this.selectedPlayer.getSize();

		// Store initial state for undo
		this.initialClipConfiguration = structuredClone(this.selectedPlayer.clipConfiguration);

		// Check for rotation zone (outside corners)
		const rotationCorner = this.getRotationCorner(localPoint, size);
		if (rotationCorner) {
			this.startRotation(event, rotationCorner);
			return;
		}

		// Check corner handles
		for (const [corner, handle] of this.handles) {
			if (handle.getBounds().containsPoint(event.globalX, event.globalY)) {
				this.startCornerResize(event, corner);
				return;
			}
		}

		// Check for edge resize (zone extends outside clip bounds)
		if (this.selectedPlayer.supportsEdgeResize()) {
			const hitZone = SELECTION_CONSTANTS.EDGE_HIT_ZONE / this.getUIScale();
			const edge = detectEdgeZone(localPoint, size, hitZone);
			if (edge) {
				this.startEdgeResize(event, edge);
				return;
			}
		}

		// Check if inside player bounds for drag
		if (localPoint.x >= 0 && localPoint.x <= size.width && localPoint.y >= 0 && localPoint.y <= size.height) {
			// Started first, so a refit the click sets off ends this drag too
			this.startDrag(event);
			this.edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player: this.selectedPlayer });
			return;
		}

		if (event.target === this.outline || event.target === this.app?.stage) {
			this.edit.getInternalEvents().emit(InternalEvent.CanvasBackgroundClicked);
		}
	}

	private onTouchDown(event: pixi.FederatedPointerEvent): void {
		if (event.pointerType !== "touch") return;
		this.touchOnClip = false;
		// Only what draw() shows: a clip outside the playhead's time stays selected with no handles.
		if (!this.selectedPlayer?.isActive() || this.edit.isInExportMode()) return;

		const localPoint = event.getLocalPosition(this.selectedPlayer.getContainer());
		const size = this.selectedPlayer.getSize();
		const uiScale = this.getUIScale();
		const cap = SELECTION_CONSTANTS.TOUCH_ZONE_MAX_SHARE * Math.min(size.width, size.height);
		const handleRadius = Math.min(SELECTION_CONSTANTS.TOUCH_HANDLE_RADIUS / uiScale, cap);
		const corners = [
			{ x: 0, y: 0 },
			{ x: size.width, y: 0 },
			{ x: size.width, y: size.height },
			{ x: 0, y: size.height }
		];
		const inside = localPoint.x >= 0 && localPoint.x <= size.width && localPoint.y >= 0 && localPoint.y <= size.height;

		const corner = CORNER_NAMES.find((_, i) => Math.hypot(localPoint.x - corners[i].x, localPoint.y - corners[i].y) <= handleRadius);
		const edgeZone = Math.min(SELECTION_CONSTANTS.TOUCH_EDGE_HIT_ZONE / uiScale, cap);
		const edge = this.selectedPlayer.supportsEdgeResize() ? detectEdgeZone(localPoint, size, edgeZone) : null;
		// On a small clip the rotation band reaches the edge pills, and a finger aimed at a pill means resize.
		const rotationCorner =
			inside || corner || edge ? null : detectCornerZone(localPoint, corners, handleRadius, SELECTION_CONSTANTS.TOUCH_ROTATION_HIT_ZONE / uiScale);
		if (!rotationCorner && !corner && !edge && !inside) return;

		this.touchOnClip = true;
		event.stopPropagation();
		this.slopFrom = { x: event.globalX, y: event.globalY };
		this.initialClipConfiguration = structuredClone(this.selectedPlayer.clipConfiguration);
		if (rotationCorner) {
			this.startRotation(event, rotationCorner);
			return;
		}
		if (corner) this.startCornerResize(event, corner);
		else if (edge) this.startEdgeResize(event, edge);
		else this.startDrag(event);
		// Started first, so a refit the click sets off ends the gesture too; a still tap on a handle is a tap on the clip
		this.edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player: this.selectedPlayer });
	}

	private onPointerMove(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedPlayer) return;
		// A finger wobbles on a tap; past the slop the gesture runs from the press, so nothing is lost
		if (this.slopFrom && Math.hypot(event.globalX - this.slopFrom.x, event.globalY - this.slopFrom.y) <= SELECTION_CONSTANTS.TOUCH_SLOP) return;
		this.slopFrom = null;

		// Handle active drag operations
		if (this.scaleDirection) {
			this.handleCornerResize(event);
			return;
		}

		if (this.edgeDragDirection) {
			this.handleEdgeResize(event);
			return;
		}

		if (this.isRotating) {
			this.handleRotation(event);
			return;
		}

		if (this.isDragging) {
			this.handleDrag(event);
			return;
		}

		// Update hover state and cursor
		this.updateHoverState(event);
	}

	private onPointerUp(): void {
		if (!this.selectedPlayer) return;

		if (this.isDragging || this.scaleDirection || this.edgeDragDirection || this.isRotating) {
			this.commit(this.initialClipConfiguration, this.finalDragState, Boolean(this.scaleDirection || this.edgeDragDirection));
		}

		this.finalDragState = null; // Clear final state
		this.resetDragState();
		this.edit.clearAlignmentGuides();
	}

	/** Records `moved` over `initial` as one history entry; a resize also sets the fit and a simple SVG's viewBox. */
	private commit(initial: ResolvedClip | null, moved: ClipChange | null, resized: boolean): void {
		if (moved && this.selectedClipId && initial) {
			// Construct final config from local state with deep merge
			const finalClip = structuredClone(initial);

			// Deep merge for nested properties (transform, offset)
			if (moved.transform) {
				finalClip.transform = {
					...finalClip.transform,
					...moved.transform
				};
			}
			if (moved.offset) {
				finalClip.offset = {
					...finalClip.offset,
					...moved.offset
				};
			}
			// Shallow merge for flat properties (width, height)
			if (moved.width !== undefined) finalClip.width = moved.width;
			if (moved.height !== undefined) finalClip.height = moved.height;

			// Update SVG viewBox if this is an SVG clip resize
			if (resized && finalClip.asset?.type === "svg") {
				const svgAsset = finalClip.asset as SvgAsset;
				if (svgAsset.src && finalClip.width && finalClip.height) {
					// Only manipulate simple rect-based SVGs
					// Complex SVGs (paths, circles, etc.) are scaled by the renderer automatically
					if (isSimpleRectSvg(svgAsset.src)) {
						const updatedSrc = updateSvgViewBox(svgAsset.src, finalClip.width, finalClip.height);

						// Update document BEFORE commitClipUpdate (two-phase pattern)
						this.edit.updateClipInDocument(this.selectedClipId, {
							asset: { ...svgAsset, src: updatedSrc }
						});
						this.edit.resolveClip(this.selectedClipId);
					}
				}
			}

			// Auto-set fit to "contain" for image/video clips when resizing
			if (resized && (finalClip.asset?.type === "image" || finalClip.asset?.type === "video")) {
				finalClip.fit = "contain";
				this.edit.updateClipInDocument(this.selectedClipId, { fit: "contain" });
				this.edit.resolveClip(this.selectedClipId);
			}

			// Commit with explicit final state (adds to history, doesn't execute)
			this.edit.commitClipUpdate(this.selectedClipId, initial, finalClip);

			// Notify player if dimensions changed
			if (resized && this.selectedPlayer) {
				this.selectedPlayer.notifyDimensionsChanged();
			}
		}
	}

	private onPointerCancel(event: PointerEvent): void {
		if (event.pointerId === this.activePointerId) this.cancelInteraction();
	}

	/** A second pointer means a pinch, and a cancelled one means the platform took the touch: put back what the drag has moved so far, and drop it without committing. */
	private cancelInteraction(): void {
		if (!(this.isDragging || this.scaleDirection || this.edgeDragDirection || this.isRotating)) return;

		const moved = this.finalDragState;
		if (moved && this.selectedClipId && this.initialClipConfiguration) {
			const { offset, width, height, transform } = this.initialClipConfiguration;
			const restore: Partial<ResolvedClip> = {};
			if (moved.offset) restore.offset = offset;
			if (moved.width !== undefined) restore.width = width;
			if (moved.height !== undefined) restore.height = height;
			if (moved.transform) restore.transform = transform;

			this.edit.updateClipInDocument(this.selectedClipId, restore);
			this.edit.resolveClip(this.selectedClipId);
		}

		this.finalDragState = null;
		this.resetDragState();
		this.edit.clearAlignmentGuides();
	}

	/** A refit moves the stage under the finger, so the gesture's next point would read against a different layout. */
	private readonly onRefitted = (): void => this.cancelInteraction();

	/** The pinch is the clip's when the first finger landed on it; otherwise it zooms the canvas. */
	private onGestureStarted(gesture: CanvasGesture): void {
		this.cancelInteraction();
		if (!this.touchOnClip || !this.selectedPlayer || this.hasKeyframedOffset()) return;

		const initial = structuredClone(this.selectedPlayer.clipConfiguration);
		this.captureOriginalDimensions();
		if (!this.originalDimensions) return;

		this.pinch = { initial, size: this.originalDimensions, angle: this.selectedPlayer.getRotation(), moved: null };
		gesture.claim({ move: (landed, now) => this.movePinch(landed, now), end: () => this.endPinch(), cancel: () => this.dropPinch() });
	}

	private movePinch([a, b]: Pair, [c, d]: Pair): void {
		const { pinch } = this;
		if (!pinch || !this.selectedPlayer || !this.selectedClipId) return;

		const { size } = pinch;
		const spread = Math.hypot(b.x - a.x, b.y - a.y);
		const ratio = spread > 0 ? Math.hypot(d.x - c.x, d.y - c.y) / spread : 1;
		// One ratio for both sides, held within the size limits so the clip keeps its shape; a side already under the minimum doesn't grow on a pinch-in.
		const { MIN_DIMENSION, MAX_WIDTH, MAX_HEIGHT } = INTERACTION_CONSTANTS;
		const floor = Math.min(1, MIN_DIMENSION / Math.min(size.width, size.height));
		const held = Math.min(Math.max(ratio, floor), MAX_WIDTH / size.width, MAX_HEIGHT / size.height);
		const { width, height } = roundDimensions(size.width * held, size.height * held);

		// The centre stays put: the top left moves back by half of what the size grew.
		const anchor = this.selectedPlayer.clipConfiguration.position ?? "center";
		const from = absoluteToRelative(this.edit.size, size, anchor, { x: 0, y: 0 });
		const to = absoluteToRelative(this.edit.size, { width, height }, anchor, { x: (size.width - width) / 2, y: (size.height - height) / 2 });
		const moved: ClipChange = { width, height, offset: { x: size.offsetX + (to.x - from.x), y: size.offsetY + (to.y - from.y) } };

		if (!this.hasKeyframedRotation()) {
			// Wrapped to ±180°, so fingers that start level don't add a full turn as they cross it.
			const twist = ((((Math.atan2(d.y - c.y, d.x - c.x) - Math.atan2(b.y - a.y, b.x - a.x)) * 180) / Math.PI + 540) % 360) - 180;
			// The first 5° are a dead zone, so a resize's drift leaves a slight tilt alone, and rotation picks up from zero past it.
			const turn = Math.sign(twist) * Math.max(0, Math.abs(twist) - DEFAULT_ROTATION_SNAP_THRESHOLD);
			if (turn === 0) moved.transform = structuredClone(pinch.initial.transform);
			else {
				const { angle } = snapRotation(pinch.angle + turn);
				moved.transform = { ...this.selectedPlayer.clipConfiguration.transform, rotate: { angle: angle % 360 } };
			}
		}

		pinch.moved = moved;
		this.edit.updateClipInDocument(this.selectedClipId, moved);
		this.edit.resolveClip(this.selectedClipId);
		this.showDimensionLabel(width, height);
	}

	private endPinch(): void {
		const { pinch } = this;
		if (!pinch) return;

		const { width, height, transform } = pinch.moved ?? {};
		const resized = width !== undefined && (width !== pinch.size.width || height !== pinch.size.height);
		const turned = transform?.rotate !== undefined && transform.rotate.angle !== pinch.angle;
		if (!resized && !turned) {
			this.dropPinch();
			return;
		}

		this.pinch = null;
		this.hideDimensionLabel();
		this.commit(pinch.initial, pinch.moved, resized);
	}

	/** Puts the pinched clip back as it started, a size it didn't have included, with no history entry. */
	private dropPinch(): void {
		const { pinch } = this;
		if (!pinch) return;
		this.pinch = null;
		this.hideDimensionLabel();
		if (!this.selectedClipId) return;

		const { offset, width, height, transform } = pinch.initial;
		this.edit.updateClipInDocument(this.selectedClipId, { offset, width, height, transform });
		this.edit.resolveClip(this.selectedClipId);
	}

	// ─── Drag Operations ─────────────────────────────────────────────────────────

	private startDrag(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedPlayer || this.hasKeyframedOffset()) return;

		this.isDragging = true;
		this.activePointerId = event.pointerId;
		const viewportContainer = this.edit.getViewportContainer();
		const timelinePoint = event.getLocalPosition(viewportContainer);
		const playerPos = this.selectedPlayer.getContainer().position;

		this.dragOffset = {
			x: timelinePoint.x - playerPos.x,
			y: timelinePoint.y - playerPos.y
		};
	}

	private handleDrag(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedPlayer || !this.selectedClipId || this.hasKeyframedOffset()) return;

		const viewportContainer = this.edit.getViewportContainer();
		const timelinePoint = event.getLocalPosition(viewportContainer);
		const pivot = this.selectedPlayer.getPivot();

		const cursorPosition: Vector = {
			x: timelinePoint.x - this.dragOffset.x,
			y: timelinePoint.y - this.dragOffset.y
		};

		// Compute visual (scaled) bounds for snap — accounts for container scale from fit mode
		const dragScale = this.selectedPlayer.getContainer().scale;
		const dragSize = this.selectedPlayer.getSize();
		const visualPosition: Vector = {
			x: cursorPosition.x - pivot.x * dragScale.x,
			y: cursorPosition.y - pivot.y * dragScale.y
		};
		const visualSize: Size = {
			width: dragSize.width * dragScale.x,
			height: dragSize.height * dragScale.y
		};

		// Clear and recalculate snap guides
		this.edit.clearAlignmentGuides();

		const otherPlayers = this.edit.getActivePlayersExcept(this.selectedPlayer);
		const otherClipBounds: ClipBounds[] = otherPlayers.map(other => {
			const pos = other.getContainer().position;
			const size = other.getSize();
			const otherPivot = other.getPivot();
			const otherScale = other.getContainer().scale;
			return createClipBounds(
				{ x: pos.x - otherPivot.x * otherScale.x, y: pos.y - otherPivot.y * otherScale.y },
				{ width: size.width * otherScale.x, height: size.height * otherScale.y }
			);
		});

		// Filter out clips where one fully contains the other
		const draggedBounds = createClipBounds(visualPosition, visualSize);
		const snapTargets = filterContainedClips(draggedBounds, otherClipBounds);

		const snapContext = createSnapContext(visualSize, this.edit.size, snapTargets);
		const snapResult = snap(visualPosition, snapContext);

		// Draw alignment guides
		for (const guide of snapResult.guides) {
			this.edit.showAlignmentGuide(guide.type, guide.axis, guide.position, guide.bounds);
		}

		// Convert snapped visual position back to logical space for offset calculation
		const snappedLogicalPosition = visualToLogical(snapResult.position, pivot, dragScale);
		const size = this.selectedPlayer.getSize();
		const position = this.selectedPlayer.clipConfiguration.position ?? "center";
		const updatedRelative = absoluteToRelative(this.edit.size, size, position, snappedLogicalPosition);

		// Store final state locally
		this.finalDragState = {
			offset: { x: updatedRelative.x, y: updatedRelative.y }
		};

		// Document-first: Update document, then resolve
		this.edit.updateClipInDocument(this.selectedClipId, {
			offset: { x: updatedRelative.x, y: updatedRelative.y }
		});
		this.edit.resolveClip(this.selectedClipId);
	}

	private startCornerResize(event: pixi.FederatedPointerEvent, corner: ScaleDirection): void {
		if (!this.selectedPlayer || this.hasKeyframedOffset()) return;

		this.scaleDirection = corner;
		this.activePointerId = event.pointerId;
		const timelinePoint = event.getLocalPosition(this.edit.getViewportContainer());
		this.edgeDragStart = timelinePoint;

		this.captureOriginalDimensions();
	}

	private handleCornerResize(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedPlayer || !this.selectedClipId || !this.scaleDirection || !this.originalDimensions || this.hasKeyframedOffset()) return;

		const timelinePoint = event.getLocalPosition(this.edit.getViewportContainer());
		const delta = {
			x: timelinePoint.x - this.edgeDragStart.x,
			y: timelinePoint.y - this.edgeDragStart.y
		};

		const result = calculateCornerScale(this.scaleDirection, delta, this.originalDimensions, this.edit.size);
		const clamped = clampDimensions(result.width, result.height);
		const rounded = roundDimensions(clamped.width, clamped.height);

		// Store final state locally
		this.finalDragState = {
			width: rounded.width,
			height: rounded.height,
			offset: { x: result.offsetX, y: result.offsetY }
		};

		// Document-first: Update document, then resolve
		this.edit.updateClipInDocument(this.selectedClipId, {
			width: rounded.width,
			height: rounded.height,
			offset: { x: result.offsetX, y: result.offsetY }
		});
		this.edit.resolveClip(this.selectedClipId);

		this.showDimensionLabel(rounded.width, rounded.height);
	}

	private startEdgeResize(event: pixi.FederatedPointerEvent, edge: EdgeDirection): void {
		if (!this.selectedPlayer || this.hasKeyframedOffset()) return;

		this.edgeDragDirection = edge;
		this.activePointerId = event.pointerId;
		const timelinePoint = event.getLocalPosition(this.edit.getViewportContainer());
		this.edgeDragStart = timelinePoint;

		this.captureOriginalDimensions();
	}

	private handleEdgeResize(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedPlayer || !this.selectedClipId || !this.edgeDragDirection || !this.originalDimensions || this.hasKeyframedOffset()) return;

		const timelinePoint = event.getLocalPosition(this.edit.getViewportContainer());
		const delta = {
			x: timelinePoint.x - this.edgeDragStart.x,
			y: timelinePoint.y - this.edgeDragStart.y
		};

		const result = calculateEdgeResize(this.edgeDragDirection, delta, this.originalDimensions, this.edit.size);
		const clamped = clampDimensions(result.width, result.height);
		const rounded = roundDimensions(clamped.width, clamped.height);

		// Store final state locally
		this.finalDragState = {
			width: rounded.width,
			height: rounded.height,
			offset: { x: result.offsetX, y: result.offsetY }
		};

		// Document-first: Update document, then resolve
		this.edit.updateClipInDocument(this.selectedClipId, {
			width: rounded.width,
			height: rounded.height,
			offset: { x: result.offsetX, y: result.offsetY }
		});
		this.edit.resolveClip(this.selectedClipId);

		this.showDimensionLabel(rounded.width, rounded.height);
	}

	private startRotation(event: pixi.FederatedPointerEvent, _corner: CornerName): void {
		if (!this.selectedPlayer || this.hasKeyframedRotation()) return;

		this.isRotating = true;
		this.activePointerId = event.pointerId;

		const center = this.getContentCenter();
		this.rotationStart = Math.atan2(event.globalY - center.y, event.globalX - center.x);
		this.initialRotation = this.selectedPlayer.getRotation();
	}

	private handleRotation(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedPlayer || !this.selectedClipId || this.rotationStart === null || this.hasKeyframedRotation()) return;

		const center = this.getContentCenter();
		const currentAngle = Math.atan2(event.globalY - center.y, event.globalX - center.x);
		const deltaAngle = (currentAngle - this.rotationStart) * (180 / Math.PI);

		const rawRotation = this.initialRotation + deltaAngle;
		const { angle: snappedRotation } = snapRotation(rawRotation);
		const normalizedRotation = snappedRotation % 360;

		// Get current transform to preserve other properties (scale, etc.)
		const currentTransform = this.selectedPlayer.clipConfiguration.transform ?? {};

		// Store final state locally
		this.finalDragState = {
			transform: {
				...currentTransform,
				rotate: { angle: normalizedRotation }
			}
		};

		// Document-first: Update document, then resolve
		this.edit.updateClipInDocument(this.selectedClipId, {
			transform: {
				...currentTransform,
				rotate: { angle: normalizedRotation }
			}
		});
		this.edit.resolveClip(this.selectedClipId);
	}

	// ─── Dimension Label ────────────────────────────────────────────────────────

	private showDimensionLabel(width: number, height: number): void {
		if (!this.selectedPlayer) return;

		// Update text
		this.dimensionLabel.text = `${width} \u00d7 ${height}`;

		// Redraw background pill to fit text
		const textWidth = this.dimensionLabel.width;
		const textHeight = this.dimensionLabel.height;
		const pillWidth = textWidth + DIMENSION_PADDING_X * 2;
		const pillHeight = textHeight + DIMENSION_PADDING_Y * 2;

		this.dimensionBackground.clear();
		this.dimensionBackground.fillStyle = { color: 0x000000, alpha: 0.7 };
		this.dimensionBackground.roundRect(0, 0, pillWidth, pillHeight, pillHeight / 2);
		this.dimensionBackground.fill();

		this.dimensionLabel.position.set(DIMENSION_PADDING_X, DIMENSION_PADDING_Y);

		// Position at bottom-center of clip in overlay-parent space.
		// The clip's container is rotated/scaled, so transform the bottom-center
		// point through the worldTransform to get a screen-axis-aligned position.
		const playerContainer = this.selectedPlayer.getContainer();
		const size = this.selectedPlayer.getSize();
		const bottomCenter = playerContainer.toGlobal({ x: size.width / 2, y: size.height });

		// Convert from global to the overlay parent's local space
		const overlayParent = this.dimensionContainer.parent;
		const local = overlayParent ? overlayParent.toLocal(bottomCenter) : bottomCenter;

		// Account for canvas zoom so the gap is constant screen-space pixels
		const canvasZoom = this.edit.getCanvasZoom();
		this.dimensionContainer.position.set(local.x - pillWidth / 2, local.y + DIMENSION_GAP / canvasZoom);

		this.dimensionContainer.scale.set(1 / canvasZoom);
		this.dimensionContainer.visible = true;
	}

	private hideDimensionLabel(): void {
		this.dimensionContainer.visible = false;
	}

	// ─── Helpers ─────────────────────────────────────────────────────────────────

	/** Canvas gestures write absolute scalars, which would overwrite an animated or bound value. */
	private hasKeyframedOffset(): boolean {
		const offset = this.selectedPlayer?.clipConfiguration.offset;
		return isKeyframedValue(offset?.x) || isKeyframedValue(offset?.y);
	}

	private hasKeyframedRotation(): boolean {
		return isKeyframedValue(this.selectedPlayer?.clipConfiguration.transform?.rotate?.angle);
	}

	private captureOriginalDimensions(): void {
		if (!this.selectedPlayer || !this.selectedClipId) return;

		const config = this.selectedPlayer.clipConfiguration;
		let width: number;
		let height: number;

		if (config.width && config.height) {
			width = config.width;
			height = config.height;
		} else {
			// Use canvas size to preserve visual appearance (clips without explicit dimensions fill the canvas)
			width = this.edit.size.width;
			height = this.edit.size.height;

			// Document-first: Update document, then resolve
			this.edit.updateClipInDocument(this.selectedClipId, { width, height });
			this.edit.resolveClip(this.selectedClipId);
		}

		const currentOffsetX = config.offset?.x ?? 0;
		const currentOffsetY = config.offset?.y ?? 0;

		this.originalDimensions = {
			width,
			height,
			offsetX: typeof currentOffsetX === "number" ? currentOffsetX : 0,
			offsetY: typeof currentOffsetY === "number" ? currentOffsetY : 0
		};
	}

	private getContentCenter(): Vector {
		if (!this.selectedPlayer) return { x: 0, y: 0 };

		const contentContainer = this.selectedPlayer.getContentContainer();

		if (contentContainer.destroyed) {
			const container = this.selectedPlayer.getContainer();
			return { x: container.x, y: container.y };
		}

		const bounds = contentContainer.getBounds();
		return {
			x: bounds.x + bounds.width / 2,
			y: bounds.y + bounds.height / 2
		};
	}

	private getRotationCorner(localPoint: Vector, size: { width: number; height: number }): CornerName | null {
		// Rotation zones only active outside content bounds
		if (localPoint.x >= 0 && localPoint.x <= size.width && localPoint.y >= 0 && localPoint.y <= size.height) {
			return null;
		}

		const uiScale = this.getUIScale();
		const handleRadius = this.look.size / 2 / uiScale;
		const rotationZone = SELECTION_CONSTANTS.ROTATION_HIT_ZONE / uiScale;

		const corners = [
			{ x: 0, y: 0 },
			{ x: size.width, y: 0 },
			{ x: size.width, y: size.height },
			{ x: 0, y: size.height }
		];

		return detectCornerZone(localPoint, corners, handleRadius, rotationZone);
	}

	private getCornerResizeCursor(corner: string): string {
		const rotation = this.selectedPlayer?.getRotation() ?? 0;
		const baseAngle = CURSOR_BASE_ANGLES[`${corner}Resize`] ?? 45;
		return buildResizeCursor(baseAngle + rotation);
	}

	private updateHoverState(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedPlayer) {
			this.isHovering = false;
			return;
		}

		const playerContainer = this.selectedPlayer.getContainer();
		const localPoint = event.getLocalPosition(playerContainer);
		const size = this.selectedPlayer.getSize();
		const uiScale = this.getUIScale();
		const rotation = this.selectedPlayer.getRotation() ?? 0;

		this.isHovering = localPoint.x >= 0 && localPoint.x <= size.width && localPoint.y >= 0 && localPoint.y <= size.height;

		// Priority order mirrors onPointerDown: rotation → edges → default
		const rotationCorner = this.getRotationCorner(localPoint, size);
		if (rotationCorner) {
			const baseAngle = CURSOR_BASE_ANGLES[rotationCorner] ?? 0;
			this.outline.cursor = buildRotationCursor(baseAngle + rotation);
			return;
		}

		if (this.selectedPlayer.supportsEdgeResize()) {
			const hitZone = SELECTION_CONSTANTS.EDGE_HIT_ZONE / uiScale;
			const edge = detectEdgeZone(localPoint, size, hitZone);

			if (edge) {
				const baseAngle = CURSOR_BASE_ANGLES[edge] ?? 0;
				this.outline.cursor = buildResizeCursor(baseAngle + rotation);
				return;
			}
		}

		this.outline.cursor = this.isHovering ? "move" : "default";
	}

	private resetDragState(): void {
		this.isDragging = false;
		this.dragOffset = { x: 0, y: 0 };
		this.scaleDirection = null;
		this.edgeDragDirection = null;
		this.edgeDragStart = { x: 0, y: 0 };
		this.originalDimensions = null;
		this.isRotating = false;
		this.rotationStart = null;
		this.initialClipConfiguration = null;
		this.slopFrom = null;
		this.hideDimensionLabel();
	}
}
