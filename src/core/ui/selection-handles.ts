import type { CanvasGesture, Pair } from "@canvas/canvas-gestures";
import type { Edit, Transaction } from "@core/edit-session";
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
import type { ClipFrame, PluginContext } from "@core/plugins";
import { isKeyframedValue } from "@core/shared/clip-utils";
import { updateSvgViewBox, isSimpleRectSvg } from "@core/shared/svg-utils";
import { Pointer } from "@inputs/pointer";
import type { Size, Vector } from "@layouts/geometry";
import { absoluteToRelative } from "@layouts/position-builder";
import type { Clip, ResolvedClip, SvgAsset } from "@schemas";
import * as pixi from "pixi.js";

import { selectedClip } from "./clip-reads";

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

/** Which of the handles a press landed on, by Pixi's test against what's drawn */
function pressed<K>(handles: Map<K, pixi.Graphics>, target: unknown): K | undefined {
	return [...handles].find(([, handle]) => handle === target)?.[0];
}

/** In the order of `CORNER_NAMES` */
const cornersOf = ({ width, height }: Size): Vector[] => [
	{ x: 0, y: 0 },
	{ x: width, y: 0 },
	{ x: width, y: height },
	{ x: 0, y: height }
];

/** An outline stays square to the clip, so a skew shows in the clip alone */
function place(target: pixi.Container, frame: ClipFrame): void {
	target.position.set(frame.x, frame.y);
	target.pivot.set(frame.pivotX, frame.pivotY);
	target.scale.set(frame.scaleX, frame.scaleY);
	target.angle = frame.rotation; // eslint-disable-line no-param-reassign -- moving the target is the point
}

const RADIANS = Math.PI / 180;

/** From the clip's own pixels to the edit's */
function toEdit({ x, y, pivotX, pivotY, scaleX, scaleY, rotation, skewX, skewY }: ClipFrame): pixi.Matrix {
	return new pixi.Matrix().setTransform(x, y, pivotX, pivotY, scaleX, scaleY, rotation * RADIANS, skewX * RADIANS, skewY * RADIANS);
}

function isInside({ x, y }: Vector, { width, height }: Size): boolean {
	return x >= 0 && x <= width && y >= 0 && y <= height;
}

/** The box a clip's scale gives it, before any rotation */
function scaledBox({ x, y, width, height, pivotX, pivotY, scaleX, scaleY }: ClipFrame): { position: Vector; size: Size } {
	return { position: { x: x - pivotX * scaleX, y: y - pivotY * scaleY }, size: { width: width * scaleX, height: height * scaleY } };
}

export class SelectionHandles {
	private container: pixi.Container;
	private outline: pixi.Graphics;
	private others: pixi.Container;
	private readonly otherOutlines: pixi.Graphics[] = [];
	private handles: Map<CornerName, pixi.Graphics>;
	private edgeHandles: Map<EdgeDirection, pixi.Graphics>;
	private layer: pixi.Container | null = null;
	private app: pixi.Application | null = null;
	// Read on each draw, so presses test against the handles on screen
	private look = DEFAULT_LOOK;

	// Dimension label shown during resize (lives in overlay parent, not rotated container)
	private dimensionContainer: pixi.Container;
	private dimensionBackground: pixi.Graphics;
	private dimensionLabel: pixi.Text;

	// Selection state
	private selectedClipId: string | null = null;

	// Focus glow state (visual-only, no interaction)
	private focusedClipId: string | null = null;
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

	// Begun by a gesture's first write, so a tap leaves nothing to settle.
	private transaction: Transaction | null = null;

	/** Whether the gesture has written more than the size a press gives a clip that had none */
	private moved = false;

	// Whether the current touch sequence's first finger landed on the selected clip, handles included.
	private touchOnClip = false;
	// Where a touch gesture pressed, until it moves past the slop.
	private slopFrom: Vector | null = null;
	private pinch: { initial: Clip; size: OriginalDimensions; angle: number; moved: ClipChange | null } | null = null;

	// Bound event handlers for cleanup
	private onClipSelectedBound: () => void;
	private onSelectionClearedBound: () => void;
	private onClipFocusedBound: (payload: { trackIndex: number; clipIndex: number }) => void;
	private onClipBlurredBound: () => void;
	private onGestureStartedBound: (gesture: CanvasGesture) => void;
	private onPointerDownBound: (event: pixi.FederatedPointerEvent) => void;
	private onTouchDownBound: (event: pixi.FederatedPointerEvent) => void;
	private onPointerMoveBound: (event: pixi.FederatedPointerEvent) => void;
	private onPointerUpBound: () => void;
	private onPointerCancelBound: (event: PointerEvent) => void;

	constructor(
		private edit: Edit,
		private readonly context: PluginContext
	) {
		this.container = new pixi.Container();
		this.container.zIndex = 18;
		this.container.sortableChildren = true;

		this.outline = new pixi.Graphics();
		this.others = new pixi.Container();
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

	/** `parent` sits in the edit's pixels */
	mount(parent: pixi.Container, app: pixi.Application): void {
		this.layer = parent;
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
		parent.addChild(this.others);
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
		if (selectedClip(this.context)) this.onClipSelected();
	}

	draw(): void {
		// Another tool in use has the canvas's presses
		if (this.context.unstable_state.get().canvasTool !== null) {
			for (const layer of [this.focusContainer, this.others, this.container, this.dimensionContainer]) layer.visible = false;
			return;
		}
		this.look = readLook(this.app?.canvas);
		this.drawOthers();
		const frame = this.getFrame();
		if (!frame?.visible) {
			this.container.visible = false;
			this.focusContainer.visible = false;
			return;
		}

		this.container.visible = true;
		place(this.container, frame);
		this.drawOutline(frame);
		this.drawHandles(frame);

		this.drawFocusGlow();
	}

	dispose(): void {
		// A gesture still in progress keeps what it has moved, as one history entry.
		this.pinch = null;
		this.endTransaction("commit");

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
		this.others.destroy({ children: true });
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

	private onClipSelected(): void {
		const clipId = this.context.unstable_state.get().selection.at(-1);
		if (!clipId || !this.context.unstable_getClipFrame(clipId)) {
			this.onSelectionCleared();
			return;
		}

		// A pinch belongs to the clip it started on, so that clip goes back before the selection moves.
		if (clipId !== this.selectedClipId) this.dropPinch();
		this.selectedClipId = clipId;
	}

	private onSelectionCleared(): void {
		this.dropPinch();
		this.cancelInteraction();
		this.selectedClipId = null;
		this.resetDragState();
	}

	// ─── Focus Event Handlers ───────────────────────────────────────────────────

	private onClipFocused({ trackIndex, clipIndex }: { trackIndex: number; clipIndex: number }): void {
		this.focusedClipId = this.context.unstable_getTracks()[trackIndex]?.[clipIndex]?.id ?? null;
	}

	private onClipBlurred(): void {
		this.focusedClipId = null;
		this.focusContainer.visible = false;
	}

	// ─── Focus Glow Rendering ───────────────────────────────────────────────────

	private drawFocusGlow(): void {
		const frame = this.getFrame(this.focusedClipId);
		this.focusContainer.visible = frame?.visible ?? false;
		if (!frame?.visible) return;

		place(this.focusContainer, frame);
		this.focusOutline.clear();
		this.focusOutline.strokeStyle = { width: (FOCUS_OUTLINE_WIDTH * 2) / this.getUIScale(frame), color: FOCUS_COLOR, alpha: 0.45 };
		this.focusOutline.rect(0, 0, frame.width, frame.height);
		this.focusOutline.stroke();
	}

	// ─── Rendering ───────────────────────────────────────────────────────────────

	/** The selected clips other than the one with handles: a plugin can select several. */
	private drawOthers(): void {
		const ids = this.context.unstable_state.get().selection.slice(0, -1);
		const frames = ids.map(clipId => this.getFrame(clipId)).filter(frame => frame?.visible);
		while (this.otherOutlines.length < frames.length) this.otherOutlines.push(this.others.addChild(new pixi.Graphics()));
		this.others.visible = frames.length > 0;
		for (const [i, outline] of this.otherOutlines.entries()) {
			const frame = frames[i];
			outline.visible = Boolean(frame);
			if (frame) {
				place(outline, frame);
				outline
					.clear()
					.rect(0, 0, frame.width, frame.height)
					.stroke({ width: this.look.width / this.getUIScale(frame), color: this.look.colour });
			}
		}
	}

	private drawOutline(frame: ClipFrame): void {
		const uiScale = this.getUIScale(frame);
		const color = this.isHovering || this.isDragging ? this.look.active : this.look.colour;

		this.outline.clear();
		this.outline.strokeStyle = { width: this.look.width / uiScale, color };
		this.outline.rect(0, 0, frame.width, frame.height);
		this.outline.stroke();

		// Expand hit area to cover rotation zones outside corners
		const hitRect = calculateHitArea(frame, uiScale, this.look.size);
		this.outline.hitArea = new pixi.Rectangle(hitRect.x, hitRect.y, hitRect.width, hitRect.height);
	}

	private drawHandles(frame: ClipFrame): void {
		const uiScale = this.getUIScale(frame);
		const { fill, border } = this.look;
		const color = fill ?? (this.isHovering || this.isDragging ? this.look.active : this.look.colour);
		const handleSize = this.look.size / uiScale;

		const corners = cornersOf(frame);
		const cornerRadius = this.look.radius / uiScale;

		for (const [corner, handle] of this.handles) {
			const pos = corners[CORNER_NAMES.indexOf(corner)];
			handle
				.clear()
				.roundRect(pos.x - handleSize / 2, pos.y - handleSize / 2, handleSize, handleSize, cornerRadius)
				.fill({ color });
			if (border) handle.stroke({ width: 1 / uiScale, color: border });

			// Set cursor
			handle.cursor = buildResizeCursor((CURSOR_BASE_ANGLES[`${corner}Resize`] ?? 45) + frame.rotation);
		}

		// Draw edge handles for players that support edge resize
		this.drawEdgeHandles(frame, uiScale, color);
	}

	private drawEdgeHandles(frame: ClipFrame, uiScale: number, color: pixi.ColorSource): void {
		const { border } = this.look;

		// Edge handle dimensions scaled for current zoom
		const barLength = (this.look.size * EDGE_HANDLE_LENGTH) / uiScale;
		const barThickness = (this.look.size * EDGE_HANDLE_THICKNESS) / uiScale;
		const borderRadius = barThickness / 2; // Pill-shaped rounded corners

		// Edge midpoint positions
		const edgePositions: Record<EdgeDirection, { x: number; y: number; isHorizontal: boolean }> = {
			top: { x: frame.width / 2, y: 0, isHorizontal: true },
			bottom: { x: frame.width / 2, y: frame.height, isHorizontal: true },
			left: { x: 0, y: frame.height / 2, isHorizontal: false },
			right: { x: frame.width, y: frame.height / 2, isHorizontal: false }
		};

		for (const [edge, handle] of this.edgeHandles) {
			handle.clear();

			// Hide edge handles if player doesn't support edge resize
			if (!frame.resizable) {
				handle.visible = false;
			} else {
				handle.visible = true;
				const pos = edgePositions[edge];
				const [width, height] = pos.isHorizontal ? [barLength, barThickness] : [barThickness, barLength];
				handle.roundRect(pos.x - width / 2, pos.y - height / 2, width, height, borderRadius).fill({ color });
				if (border) handle.stroke({ width: 1 / uiScale, color: border });

				// Set resize cursor
				const baseAngle = CURSOR_BASE_ANGLES[edge] ?? 0;
				handle.cursor = buildResizeCursor(baseAngle + frame.rotation);
			}
		}
	}

	/** Screen pixels to each of the clip's own, along the side its scale stretches most */
	private getUIScale({ scaleX, scaleY }: ClipFrame): number {
		return Math.max(scaleX, scaleY) * this.context.unstable_state.get().canvasZoom;
	}

	// ─── Pointer Event Handlers ──────────────────────────────────────────────────

	private onPointerDown(event: pixi.FederatedPointerEvent): void {
		// Pixi still calls the stage's own listeners after a capture claim when the stage is the target.
		if (event.propagationStopped) return;
		if (event.button !== Pointer.ButtonLeftClick) return;
		const frame = this.getFrame();
		if (!frame) return;

		// A press on a drawn handle resizes, even where a corner's rotate zone reaches over it
		const cornerHandle = pressed(this.handles, event.target) ?? null;
		const edgeHandle = pressed(this.edgeHandles, event.target) ?? null;
		if (cornerHandle || edgeHandle) {
			this.startResize(event, cornerHandle, edgeHandle);
			return;
		}

		// Check if click is on selected player
		const localPoint = this.toClip(event, frame);

		// Check for rotation zone (outside corners)
		const rotationCorner = this.getRotationCorner(localPoint, frame);
		if (rotationCorner) {
			this.startRotation(event, rotationCorner);
			return;
		}

		// Check corner handles
		for (const [corner, handle] of this.handles) {
			if (handle.getBounds().containsPoint(event.globalX, event.globalY)) {
				this.startResize(event, corner, null);
				return;
			}
		}

		// Check for edge resize (zone extends outside clip bounds)
		if (frame.resizable) {
			const hitZone = SELECTION_CONSTANTS.EDGE_HIT_ZONE / this.getUIScale(frame);
			const edge = detectEdgeZone(localPoint, frame, hitZone);
			if (edge) {
				this.startResize(event, null, edge);
				return;
			}
		}

		// Check if inside player bounds for drag
		if (isInside(localPoint, frame)) {
			// Started first, so a refit the click sets off ends this drag too
			this.startDrag(event);
			this.emitClick();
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
		const frame = this.getFrame();
		if (!frame?.visible) return;

		const localPoint = this.toClip(event, frame);
		const uiScale = this.getUIScale(frame);
		const cap = SELECTION_CONSTANTS.TOUCH_ZONE_MAX_SHARE * Math.min(frame.width, frame.height);
		const handleRadius = Math.min(SELECTION_CONSTANTS.TOUCH_HANDLE_RADIUS / uiScale, cap);
		const corners = cornersOf(frame);
		const inside = isInside(localPoint, frame);

		const corner = CORNER_NAMES.find((_, i) => Math.hypot(localPoint.x - corners[i].x, localPoint.y - corners[i].y) <= handleRadius);
		const edgeZone = Math.min(SELECTION_CONSTANTS.TOUCH_EDGE_HIT_ZONE / uiScale, cap);
		const edge = frame.resizable ? detectEdgeZone(localPoint, frame, edgeZone) : null;
		// On a small clip the rotation band reaches the edge pills, and a finger aimed at a pill means resize.
		const rotationCorner =
			inside || corner || edge ? null : detectCornerZone(localPoint, corners, handleRadius, SELECTION_CONSTANTS.TOUCH_ROTATION_HIT_ZONE / uiScale);
		if (!rotationCorner && !corner && !edge && !inside) return;

		this.touchOnClip = true;
		event.stopPropagation();
		this.slopFrom = { x: event.globalX, y: event.globalY };
		if (rotationCorner) {
			this.startRotation(event, rotationCorner);
			return;
		}
		if (corner || edge) this.startResize(event, corner ?? null, edge);
		else this.startDrag(event);
		// Started first, so a refit the click sets off ends the gesture too; a still tap on a handle is a tap on the clip
		this.emitClick();
	}

	private emitClick(): void {
		const player = this.selectedClipId && this.edit.getPlayerByClipId(this.selectedClipId);
		if (player) this.edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player });
	}

	private onPointerMove(event: pixi.FederatedPointerEvent): void {
		if (!this.selectedClipId) return;
		// A finger wobbles on a tap; past the slop the gesture runs from the press, so nothing is lost
		if (this.slopFrom && Math.hypot(event.globalX - this.slopFrom.x, event.globalY - this.slopFrom.y) <= SELECTION_CONSTANTS.TOUCH_SLOP) return;
		this.slopFrom = null;

		// Handle active drag operations
		if (this.scaleDirection || this.edgeDragDirection) {
			this.handleResize(event);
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
		if (!this.selectedClipId) return;

		if (this.isDragging || this.scaleDirection || this.edgeDragDirection || this.isRotating) {
			this.commit(this.moved, Boolean(this.scaleDirection || this.edgeDragDirection));
		}

		this.resetDragState();
		this.context.unstable_guides.clear();
	}

	/** Settles the gesture as one history entry; a resize also sets the fit and a simple SVG's viewBox. */
	private commit(moved: boolean, resized: boolean): void {
		const finalClip = this.getClip();
		// Puts back the size a resize press gives a clip that had none.
		if (!moved || !finalClip) {
			this.endTransaction("cancel");
			return;
		}

		// Update SVG viewBox if this is an SVG clip resize
		if (resized && finalClip.asset?.type === "svg") {
			const svgAsset = finalClip.asset as SvgAsset;
			if (svgAsset.src && finalClip.width && finalClip.height) {
				// Only manipulate simple rect-based SVGs (maintains toolbar compatibility)
				// Complex SVGs (paths, circles, etc.) are scaled by the renderer automatically
				if (isSimpleRectSvg(svgAsset.src)) {
					const updatedSrc = updateSvgViewBox(svgAsset.src, finalClip.width, finalClip.height);
					this.write({ asset: { ...svgAsset, src: updatedSrc } });
				}
			}
		}

		// Auto-set fit to "contain" for image/video clips when resizing
		if (resized && (finalClip.asset?.type === "image" || finalClip.asset?.type === "video")) {
			this.write({ fit: "contain" });
		}

		this.endTransaction("commit");
	}

	private onPointerCancel(event: PointerEvent): void {
		if (event.pointerId === this.activePointerId) this.cancelInteraction();
	}

	/** A second pointer means a pinch, and a cancelled one means the platform took the touch: put back what the drag has moved so far, and drop it without committing. */
	private cancelInteraction(): void {
		if (!(this.isDragging || this.scaleDirection || this.edgeDragDirection || this.isRotating)) return;

		this.endTransaction("cancel");
		this.resetDragState();
		this.context.unstable_guides.clear();
	}

	/** A refit moves the stage under the finger, so the gesture's next point would read against a different layout. */
	private readonly onRefitted = (): void => this.cancelInteraction();

	/** The pinch is the clip's when the first finger landed on it; otherwise it zooms the canvas. */
	private onGestureStarted(gesture: CanvasGesture): void {
		this.cancelInteraction();
		const initial = this.getClip();
		const frame = this.getFrame();
		if (!this.touchOnClip || !initial || !frame || this.positionLocked()) return;

		this.captureOriginalDimensions();
		if (!this.originalDimensions) return;

		this.pinch = { initial, size: this.originalDimensions, angle: frame.rotation, moved: null };
		gesture.claim({ move: (landed, now) => this.movePinch(landed, now), end: () => this.endPinch(), cancel: () => this.dropPinch() });
	}

	private movePinch([a, b]: Pair, [c, d]: Pair): void {
		const { pinch } = this;
		const clip = this.getClip();
		if (!pinch || !clip) return;

		const { size } = pinch;
		const spread = Math.hypot(b.x - a.x, b.y - a.y);
		const ratio = spread > 0 ? Math.hypot(d.x - c.x, d.y - c.y) / spread : 1;
		// One ratio for both sides, held within the size limits so the clip keeps its shape; a side already under the minimum doesn't grow on a pinch-in.
		const { MIN_DIMENSION, MAX_WIDTH, MAX_HEIGHT } = INTERACTION_CONSTANTS;
		const floor = Math.min(1, MIN_DIMENSION / Math.min(size.width, size.height));
		const held = Math.min(Math.max(ratio, floor), MAX_WIDTH / size.width, MAX_HEIGHT / size.height);
		const { width, height } = roundDimensions(size.width * held, size.height * held);

		// The centre stays put: the top left moves back by half of what the size grew.
		const anchor = clip.position ?? "center";
		const output = this.context.edit.getOutputSize();
		const from = absoluteToRelative(output, size, anchor, { x: 0, y: 0 });
		const to = absoluteToRelative(output, { width, height }, anchor, { x: (size.width - width) / 2, y: (size.height - height) / 2 });
		const moved: ClipChange = { width, height, offset: { x: size.offsetX + (to.x - from.x), y: size.offsetY + (to.y - from.y) } };

		if (!isKeyframedValue(clip.transform?.rotate?.angle)) {
			// Wrapped to ±180°, so fingers that start level don't add a full turn as they cross it.
			const twist = ((((Math.atan2(d.y - c.y, d.x - c.x) - Math.atan2(b.y - a.y, b.x - a.x)) * 180) / Math.PI + 540) % 360) - 180;
			// The first 5° are a dead zone, so a resize's drift leaves a slight tilt alone, and rotation picks up from zero past it.
			const turn = Math.sign(twist) * Math.max(0, Math.abs(twist) - DEFAULT_ROTATION_SNAP_THRESHOLD);
			if (turn === 0) moved.transform = structuredClone(pinch.initial.transform);
			else {
				const { angle } = snapRotation(pinch.angle + turn);
				moved.transform = { ...clip.transform, rotate: { angle: angle % 360 } };
			}
		}

		pinch.moved = moved;
		this.write(moved);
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
		this.commit(true, resized);
	}

	/** Puts the pinched clip back as it started, a size it didn't have included, with no history entry. */
	private dropPinch(): void {
		if (!this.pinch) return;
		this.pinch = null;
		this.hideDimensionLabel();
		this.endTransaction("cancel");
	}

	// ─── Drag Operations ─────────────────────────────────────────────────────────

	private startDrag(event: pixi.FederatedPointerEvent): void {
		const frame = this.getFrame();
		if (!frame || this.positionLocked()) return;

		this.isDragging = true;
		this.activePointerId = event.pointerId;
		const point = this.toLayer(event);
		this.dragOffset = { x: point.x - frame.x, y: point.y - frame.y };
	}

	private handleDrag(event: pixi.FederatedPointerEvent): void {
		const frame = this.getFrame();
		if (!frame || this.positionLocked()) return;

		const point = this.toLayer(event);
		const moved = { ...frame, x: point.x - this.dragOffset.x, y: point.y - this.dragOffset.y };

		// Snap by the clip's bounds as scaled, which the fit can do too
		const { position: visualPosition, size: visualSize } = scaledBox(moved);

		// Clear and recalculate snap guides
		this.context.unstable_guides.clear();

		const otherClipBounds: ClipBounds[] = this.context
			.unstable_getClipFrames()
			.filter(({ clipId }) => clipId !== this.selectedClipId)
			.map(other => {
				const { position, size } = scaledBox(other);
				return createClipBounds(position, size);
			});

		// Filter out clips where one fully contains the other
		const draggedBounds = createClipBounds(visualPosition, visualSize);
		const snapTargets = filterContainedClips(draggedBounds, otherClipBounds);

		const output = this.context.edit.getOutputSize();
		const snapContext = createSnapContext(visualSize, output, snapTargets);
		const snapResult = snap(visualPosition, snapContext);

		// Draw alignment guides
		for (const guide of snapResult.guides) {
			this.context.unstable_guides.show(guide.type, guide.axis, guide.position, guide.bounds);
		}

		// Convert snapped visual position back to logical space for offset calculation
		const pivot = { x: frame.pivotX, y: frame.pivotY };
		const snappedLogicalPosition = visualToLogical(snapResult.position, pivot, { x: frame.scaleX, y: frame.scaleY });
		const updatedRelative = absoluteToRelative(output, frame, this.getClip()?.position ?? "center", snappedLogicalPosition);

		this.moved = true;
		this.write({ offset: { x: updatedRelative.x, y: updatedRelative.y } });
	}

	private startResize(event: pixi.FederatedPointerEvent, corner: ScaleDirection | null, edge: EdgeDirection | null): void {
		if (this.positionLocked()) return;

		this.scaleDirection = corner;
		this.edgeDragDirection = edge;
		this.activePointerId = event.pointerId;
		this.edgeDragStart = this.toLayer(event);

		this.captureOriginalDimensions();
	}

	private handleResize(event: pixi.FederatedPointerEvent): void {
		if (!this.originalDimensions || this.positionLocked()) return;

		const timelinePoint = this.toLayer(event);
		const delta = {
			x: timelinePoint.x - this.edgeDragStart.x,
			y: timelinePoint.y - this.edgeDragStart.y
		};

		const size = this.context.edit.getOutputSize();
		const corner = this.scaleDirection && calculateCornerScale(this.scaleDirection, delta, this.originalDimensions, size);
		const result = corner ?? (this.edgeDragDirection && calculateEdgeResize(this.edgeDragDirection, delta, this.originalDimensions, size));
		if (!result) return;
		const clamped = clampDimensions(result.width, result.height);
		const rounded = roundDimensions(clamped.width, clamped.height);

		this.moved = true;
		this.write({ width: rounded.width, height: rounded.height, offset: { x: result.offsetX, y: result.offsetY } });

		this.showDimensionLabel(rounded.width, rounded.height);
	}

	private startRotation(event: pixi.FederatedPointerEvent, _corner: CornerName): void {
		const frame = this.getFrame();
		if (!frame || isKeyframedValue(this.getClip()?.transform?.rotate?.angle)) return;

		this.isRotating = true;
		this.activePointerId = event.pointerId;

		const point = this.toLayer(event);
		this.rotationStart = Math.atan2(point.y - frame.y, point.x - frame.x);
		this.initialRotation = frame.rotation;
	}

	private handleRotation(event: pixi.FederatedPointerEvent): void {
		const frame = this.getFrame();
		// Get current transform to preserve other properties (scale, etc.)
		const currentTransform = this.getClip()?.transform ?? {};
		if (!frame || this.rotationStart === null || isKeyframedValue(currentTransform.rotate?.angle)) return;

		const point = this.toLayer(event);
		const currentAngle = Math.atan2(point.y - frame.y, point.x - frame.x);
		const deltaAngle = (currentAngle - this.rotationStart) * (180 / Math.PI);

		const rawRotation = this.initialRotation + deltaAngle;
		const { angle: snappedRotation } = snapRotation(rawRotation);
		const normalizedRotation = snappedRotation % 360;

		this.moved = true;
		this.write({ transform: { ...currentTransform, rotate: { angle: normalizedRotation } } });
	}

	// ─── Dimension Label ────────────────────────────────────────────────────────

	private showDimensionLabel(width: number, height: number): void {
		const frame = this.getFrame();
		if (!frame) return;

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

		// Position at the bottom centre of the clip, which its rotation and scale move
		const local = toEdit(frame).apply({ x: frame.width / 2, y: frame.height });

		// Account for canvas zoom so the gap is constant screen-space pixels
		const { canvasZoom } = this.context.unstable_state.get();
		this.dimensionContainer.position.set(local.x - pillWidth / 2, local.y + DIMENSION_GAP / canvasZoom);

		this.dimensionContainer.scale.set(1 / canvasZoom);
		this.dimensionContainer.visible = true;
	}

	private hideDimensionLabel(): void {
		this.dimensionContainer.visible = false;
	}

	// ─── Helpers ─────────────────────────────────────────────────────────────────

	private getFrame(clipId = this.selectedClipId): ClipFrame | null {
		return clipId === null ? null : this.context.unstable_getClipFrame(clipId);
	}

	private getClip(): Clip | null {
		const at = this.selectedClipId === null ? null : this.context.edit.getClipPositionById(this.selectedClipId);
		return at && this.context.edit.getClip(at.trackIndex, at.clipIndex);
	}

	/** The pointer in the edit's pixels */
	private toLayer(event: pixi.FederatedPointerEvent): Vector {
		const point = { x: event.globalX, y: event.globalY };
		return this.layer?.toLocal(point) ?? point;
	}

	/** The pointer in the clip's own pixels */
	private toClip(event: pixi.FederatedPointerEvent, frame: ClipFrame): Vector {
		return toEdit(frame).applyInverse(this.toLayer(event));
	}

	/** Moves, resizes and pinches all write the clip's position. */
	private positionLocked(): boolean {
		return this.context.unstable_actions.can("clip.move", { clipId: this.selectedClipId, x: 0, y: 0 }) !== undefined;
	}

	private captureOriginalDimensions(): void {
		const config = this.getClip();
		if (!config) return;

		let width: number;
		let height: number;

		if (config.width && config.height) {
			width = config.width;
			height = config.height;
		} else {
			// Use canvas size to preserve visual appearance (clips without explicit dimensions fill the canvas)
			({ width, height } = this.context.edit.getOutputSize());
			this.write({ width, height });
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

	private getRotationCorner(localPoint: Vector, frame: ClipFrame): CornerName | null {
		// Rotation zones only active outside content bounds
		if (isInside(localPoint, frame)) return null;

		const uiScale = this.getUIScale(frame);
		const handleRadius = this.look.size / 2 / uiScale;
		const rotationZone = SELECTION_CONSTANTS.ROTATION_HIT_ZONE / uiScale;

		const corners = cornersOf(frame);

		return detectCornerZone(localPoint, corners, handleRadius, rotationZone);
	}

	private updateHoverState(event: pixi.FederatedPointerEvent): void {
		const frame = this.getFrame();
		if (!frame) {
			this.isHovering = false;
			return;
		}

		const localPoint = this.toClip(event, frame);
		const { rotation } = frame;

		this.isHovering = isInside(localPoint, frame);

		// Priority order mirrors onPointerDown: rotation → edges → default
		const rotationCorner = this.getRotationCorner(localPoint, frame);
		if (rotationCorner) {
			const baseAngle = CURSOR_BASE_ANGLES[rotationCorner] ?? 0;
			this.outline.cursor = buildRotationCursor(baseAngle + rotation);
			return;
		}

		if (frame.resizable) {
			const hitZone = SELECTION_CONSTANTS.EDGE_HIT_ZONE / this.getUIScale(frame);
			const edge = detectEdgeZone(localPoint, frame, hitZone);

			if (edge) {
				const baseAngle = CURSOR_BASE_ANGLES[edge] ?? 0;
				this.outline.cursor = buildResizeCursor(baseAngle + rotation);
				return;
			}
		}

		this.outline.cursor = this.isHovering ? "move" : "default";
	}

	private write(updates: Partial<ResolvedClip>): void {
		if (!this.selectedClipId) return;
		this.transaction ??= this.context.unstable_beginTransaction();
		this.transaction.update(this.selectedClipId, updates);
	}

	private endTransaction(end: "commit" | "cancel"): void {
		this.transaction?.[end]();
		this.transaction = null;
	}

	private resetDragState(): void {
		this.isDragging = false;
		this.dragOffset = { x: 0, y: 0 };
		this.scaleDirection = null;
		this.edgeDragDirection = null;
		this.edgeDragStart = { x: 0, y: 0 };
		this.originalDimensions = null;
		this.isRotating = false;
		this.moved = false;
		this.rotationStart = null;
		this.slopFrom = null;
		this.hideDimensionLabel();
	}
}
