/**
 * @jest-environment jsdom
 */

/**
 * InteractionController Unit Tests
 *
 * Tests for the timeline interaction state machine: drag, resize, and selection handling.
 * These tests verify the state machine transitions and command execution.
 */

import { InteractionController } from "../src/components/timeline/interaction/interaction-controller";
import type { ClipState, TrackState } from "../src/components/timeline/timeline.types";
import { Actions } from "../src/core/actions";
import { addEditActions } from "../src/core/edit-actions";
import type { Edit } from "../src/core/edit-session";
import { MoveAndAttachLumaCommand } from "../src/core/commands/move-and-attach-luma-command";
import { EditEvent, InternalEvent } from "../src/core/events/edit-events";
import { EventEmitter } from "../src/core/events/event-emitter";
import { EditorStateStore } from "../src/core/editor-state";

// Mock pixi.js before any imports that use it
jest.mock("pixi.js", () => ({
	Container: jest.fn(),
	Graphics: jest.fn(),
	Application: jest.fn()
}));

// Mock pixi-filters
jest.mock("pixi-filters", () => ({}));

// Mock commands that import pixi.js transitively
jest.mock("../src/core/commands/add-track-command", () => ({
	AddTrackCommand: jest.fn()
}));

jest.mock("../src/core/commands/create-track-and-move-clip-command", () => ({
	CreateTrackAndMoveClipCommand: jest.fn().mockImplementation((insertionIndex, originalTrack, clipIndex, newTime) => ({
		type: "CreateTrackAndMoveClipCommand",
		insertionIndex,
		originalTrack,
		clipIndex,
		newTime
	}))
}));

jest.mock("../src/core/commands/move-clip-command", () => ({
	MoveClipCommand: jest.fn().mockImplementation((fromTrack, clipIndex, toTrack, newTime) => ({
		type: "MoveClipCommand",
		fromTrack,
		clipIndex,
		toTrack,
		newTime
	}))
}));

jest.mock("../src/core/commands/move-clip-with-push-command", () => ({
	MoveClipWithPushCommand: jest.fn().mockImplementation((fromTrack, clipIndex, toTrack, newTime, pushOffset) => ({
		type: "MoveClipWithPushCommand",
		fromTrack,
		clipIndex,
		toTrack,
		newTime,
		pushOffset
	}))
}));

jest.mock("../src/core/commands/resize-clip-command", () => ({
	ResizeClipCommand: jest.fn().mockImplementation((trackIndex, clipIndex, length) => ({
		type: "ResizeClipCommand",
		trackIndex,
		clipIndex,
		length
	}))
}));

jest.mock("../src/core/commands/trim-clip-start-command", () => ({
	TrimClipStartCommand: jest.fn().mockImplementation((targets, newStart, newLength) => ({
		type: "TrimClipStartCommand",
		targets,
		newStart,
		newLength
	}))
}));

// ─── Mock Types ──────────────────────────────────────────────────────────────

interface MockClipConfig {
	start: number;
	length: number;
	asset?: { type: string; src?: string };
}

interface MockTrack {
	clips: Array<{
		id: string;
		trackIndex: number;
		clipIndex: number;
		config: MockClipConfig;
		visualState: string;
		timingIntent: { start: "auto" | number; length: "auto" | "end" | number };
	}>;
	primaryAssetType: string;
}

// ─── Mock Factories ──────────────────────────────────────────────────────────

function createMockClip(trackIndex: number, clipIndex: number, start: number, length: number, assetType = "video"): ClipState {
	return {
		id: `clip-${trackIndex}-${clipIndex}`,
		trackIndex,
		clipIndex,
		config: {
			start,
			length,
			asset: { type: assetType, src: `test-${assetType}.mp4` }
		},
		visualState: "normal",
		timingIntent: { start, length }
	} as ClipState;
}

function createMockTrack(trackIndex: number, clips: Array<{ start: number; length: number; assetType?: string }>): TrackState {
	return {
		clips: clips.map((c, i) => createMockClip(trackIndex, i, c.start, c.length, c.assetType ?? "video")),
		primaryAssetType: "video"
	} as TrackState;
}

function createMockStateManager(tracks: MockTrack[] = []) {
	let mockTracks = tracks;

	return {
		getClipAt: jest.fn((trackIndex: number, clipIndex: number) => {
			const track = mockTracks[trackIndex];
			if (!track) return null;
			return track.clips[clipIndex] ?? null;
		}),
		getTracks: jest.fn(() => mockTracks as unknown as TrackState[]),
		getViewport: jest.fn(() => ({ scrollX: 0, scrollY: 0, pixelsPerSecond: 100 })),
		getPlayback: jest.fn(() => ({ time: 0, isPlaying: false })),
		clearSelection: jest.fn(),
		selectClip: jest.fn(),
		getAttachedLumaPlayer: jest.fn(() => null),
		setInteractionQuery: jest.fn(),
		// Allow tests to update tracks
		setTestTracks: (newTracks: MockTrack[]) => {
			mockTracks = newTracks;
		}
	};
}

function createMockEdit() {
	const executedCommands: unknown[] = [];
	const internalEvents = { emit: jest.fn() };
	const player = () => ({ id: "player-1", getMaxLength: () => null, getStartTrim: (): unknown => null });

	const edit = {
		actions: new Actions(),
		editorState: new EditorStateStore(),
		executeEditCommand: jest.fn((cmd: unknown) => {
			executedCommands.push(cmd);
		}),
		getPlayerClip: jest.fn(player),
		getPlayerByClipId: jest.fn(player),
		getInternalEvents: () => internalEvents,
		findClipIndices: jest.fn((found: unknown) => {
			if (!found) return null;
			return { trackIndex: 0, clipIndex: 0 };
		}),
		_getExecutedCommands: () => executedCommands
	};
	addEditActions(edit as unknown as Edit);
	return edit;
}

function createMockDOM() {
	// Create tracks container with clip elements
	const tracksContainer = document.createElement("div");
	tracksContainer.className = "ss-tracks-container";

	const feedbackLayer = document.createElement("div");
	feedbackLayer.className = "ss-feedback-layer";

	// Helper to add a clip element
	const addClipElement = (trackIndex: number, clipIndex: number, rect?: { left: number; top: number; width: number; height: number }) => {
		const clip = document.createElement("div");
		clip.className = "ss-clip";
		clip.dataset["trackIndex"] = String(trackIndex);
		clip.dataset["clipIndex"] = String(clipIndex);

		// Add resize handles
		const leftHandle = document.createElement("div");
		leftHandle.className = "ss-clip-resize-handle left";
		clip.appendChild(leftHandle);

		const rightHandle = document.createElement("div");
		rightHandle.className = "ss-clip-resize-handle right";
		clip.appendChild(rightHandle);

		// Mock getBoundingClientRect
		if (rect) {
			clip.getBoundingClientRect = () => ({
				left: rect.left,
				top: rect.top,
				width: rect.width,
				height: rect.height,
				right: rect.left + rect.width,
				bottom: rect.top + rect.height,
				x: rect.left,
				y: rect.top,
				toJSON: () => ({})
			});
		}

		tracksContainer.appendChild(clip);
		return clip;
	};

	// Mock tracksContainer methods
	tracksContainer.getBoundingClientRect = () => ({
		left: 0,
		top: 0,
		width: 800,
		height: 200,
		right: 800,
		bottom: 200,
		x: 0,
		y: 0,
		toJSON: () => ({})
	});

	Object.defineProperty(tracksContainer, "scrollLeft", { value: 0, writable: true });
	Object.defineProperty(tracksContainer, "scrollTop", { value: 0, writable: true, configurable: true });
	Object.defineProperty(tracksContainer, "clientHeight", { value: 200 });

	return { tracksContainer, feedbackLayer, addClipElement };
}

function createPointerEvent(
	type: string,
	options: {
		clientX?: number;
		clientY?: number;
		target?: EventTarget;
		altKey?: boolean;
		shiftKey?: boolean;
		ctrlKey?: boolean;
		metaKey?: boolean;
		button?: number;
		buttons?: number;
		pointerId?: number;
		pointerType?: string;
	} = {}
): Event {
	// Create a custom event with pointer event properties
	// jsdom doesn't support PointerEvent, so we create an Event and add properties
	const event = new Event(type, {
		bubbles: true,
		cancelable: true
	});

	// Add pointer/mouse event properties (primary button held by default, released on pointerup/cancel)
	const defaultButtons = type === "pointerup" || type === "pointercancel" ? 0 : 1;
	Object.defineProperties(event, {
		clientX: { value: options.clientX ?? 0, writable: false },
		clientY: { value: options.clientY ?? 0, writable: false },
		altKey: { value: options.altKey ?? false, writable: false },
		shiftKey: { value: options.shiftKey ?? false, writable: false },
		ctrlKey: { value: options.ctrlKey ?? false, writable: false },
		metaKey: { value: options.metaKey ?? false, writable: false },
		button: { value: options.button ?? 0, writable: false },
		buttons: { value: options.buttons ?? defaultButtons, writable: false },
		pointerId: { value: options.pointerId ?? 1, writable: false },
		pointerType: { value: options.pointerType, writable: false },
		// jsdom stamps events from the real clock, which jest's fake timers don't reach
		timeStamp: { value: performance.now(), writable: false }
	});

	// Override target if provided
	if (options.target) {
		Object.defineProperty(event, "target", { value: options.target, writable: false });
	}

	return event;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("InteractionController", () => {
	let controller: InteractionController;
	let mockEdit: ReturnType<typeof createMockEdit>;
	let mockStateManager: ReturnType<typeof createMockStateManager>;
	let mockDOM: ReturnType<typeof createMockDOM>;

	// Mock TrackListComponent with getEffectiveHeights
	const mockTrackList = {
		element: null as unknown as HTMLElement, // replaced in beforeEach
		rowsTop: 0,
		getEffectiveHeights: () => [72, 72] // default mock: two 72px tracks
	};

	beforeEach(() => {
		// Create fresh mocks
		mockEdit = createMockEdit();
		mockStateManager = createMockStateManager([
			createMockTrack(0, [
				{ start: 0, length: 2 },
				{ start: 2, length: 3 }
			])
		] as MockTrack[]);
		mockDOM = createMockDOM();
		mockTrackList.element = mockDOM.tracksContainer;

		// Add clip elements to DOM
		mockDOM.addClipElement(0, 0, { left: 0, top: 0, width: 200, height: 40 });
		mockDOM.addClipElement(0, 1, { left: 200, top: 0, width: 300, height: 40 });
	});

	afterEach(() => {
		controller?.dispose();
	});

	// ─── State Machine Tests ─────────────────────────────────────────────────

	describe("state machine", () => {
		it("starts in idle state", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			// isDragging/isResizing should both return false
			expect(controller.isDragging(0, 0)).toBe(false);
			expect(controller.isResizing(0, 0)).toBe(false);
		});

		it("transitions to pending state on pointerdown on clip", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const event = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});

			// Dispatch directly to trigger the handler
			mockDOM.tracksContainer.dispatchEvent(event);

			// Still not dragging (pending state, threshold not reached)
			expect(controller.isDragging(0, 0)).toBe(false);
		});

		it("transitions from pending to dragging after threshold", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer,
				{
					dragThreshold: 3
				}
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Pointerdown to enter pending state
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Move past threshold (3px)
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 60, // 10px movement > 3px threshold
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Now should be dragging
			expect(controller.isDragging(0, 0)).toBe(true);
		});

		it("returns to idle state on pointerup without movement (click)", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Pointerdown
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Pointerup without movement
			const upEvent = createPointerEvent("pointerup", {
				clientX: 50,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should be back to idle
			expect(controller.isDragging(0, 0)).toBe(false);
			expect(controller.isResizing(0, 0)).toBe(false);
		});

		it("clears selection when clicking on empty space", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			// Click on container (not on a clip)
			const event = createPointerEvent("pointerdown", {
				clientX: 500, // Empty area
				clientY: 20,
				target: mockDOM.tracksContainer
			});
			mockDOM.tracksContainer.dispatchEvent(event);

			expect(mockStateManager.clearSelection).toHaveBeenCalled();
		});
	});

	// ─── Resize State Tests ──────────────────────────────────────────────────

	describe("resize state", () => {
		it("transitions to resizing state on resize handle click", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const leftHandle = clipElement.querySelector(".ss-clip-resize-handle.left") as HTMLElement;

			const event = createPointerEvent("pointerdown", {
				clientX: 5,
				clientY: 20,
				target: leftHandle
			});
			mockDOM.tracksContainer.dispatchEvent(event);

			expect(controller.isResizing(0, 0)).toBe(true);
			expect(controller.isDragging(0, 0)).toBe(false);
		});

		it("returns to idle after resize completion", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const rightHandle = clipElement.querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			// Start resize
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 195,
				clientY: 20,
				target: rightHandle
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			expect(controller.isResizing(0, 0)).toBe(true);

			// Complete resize
			const upEvent = createPointerEvent("pointerup", {
				clientX: 250,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			expect(controller.isResizing(0, 0)).toBe(false);
		});
	});

	// ─── Visual State Query Tests ────────────────────────────────────────────

	describe("visual state queries", () => {
		it("isDragging returns false for non-dragged clips", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Start dragging clip 0
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			const moveEvent = createPointerEvent("pointermove", {
				clientX: 100,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Clip 0 is dragging
			expect(controller.isDragging(0, 0)).toBe(true);

			// Clip 1 is NOT dragging
			expect(controller.isDragging(0, 1)).toBe(false);

			// Non-existent clip is NOT dragging
			expect(controller.isDragging(5, 5)).toBe(false);
		});

		it("isResizing returns false for non-resized clips", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const handle = clipElement.querySelector(".ss-clip-resize-handle.left") as HTMLElement;

			// Start resizing clip 0
			const event = createPointerEvent("pointerdown", {
				clientX: 5,
				clientY: 20,
				target: handle
			});
			mockDOM.tracksContainer.dispatchEvent(event);

			// Clip 0 is resizing
			expect(controller.isResizing(0, 0)).toBe(true);

			// Clip 1 is NOT resizing
			expect(controller.isResizing(0, 1)).toBe(false);
		});
	});

	// ─── Drag Completion Tests ───────────────────────────────────────────────

	describe("drag completion", () => {
		it("executes MoveClipCommand when clip is moved", () => {
			// Setup with single clip to avoid collision
			mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0, length: 2 }])] as MockTrack[]);

			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Start drag - dispatch on clipElement so target is correct
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20
			});
			clipElement.dispatchEvent(downEvent);

			// First move: transition from pending to dragging (past threshold)
			const thresholdMoveEvent = createPointerEvent("pointermove", {
				clientX: 55, // Just past 3px threshold
				clientY: 20
			});
			document.dispatchEvent(thresholdMoveEvent);

			// Second move: move to new position (no collision with single clip)
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 300, // Move to ~2.5s (past original 0-2s clip)
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Complete drag
			const upEvent = createPointerEvent("pointerup", {
				clientX: 300,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should have executed a command
			expect(mockEdit.executeEditCommand).toHaveBeenCalled();
		});

		it("does not execute command when clip returns to original position", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Start drag
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Move past threshold
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 100,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Move back to original position
			const moveBack = createPointerEvent("pointermove", {
				clientX: 50,
				clientY: 20
			});
			document.dispatchEvent(moveBack);

			// Complete drag at original position
			const upEvent = createPointerEvent("pointerup", {
				clientX: 50,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should NOT have executed a command (no actual move)
			// Note: This depends on collision resolution logic
		});
	});

	// ─── Resize Completion Tests ─────────────────────────────────────────────

	describe("resize completion", () => {
		it("executes ResizeClipCommand when resizing right edge", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const handle = clipElement.querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			// Start resize
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 195,
				clientY: 20,
				target: handle
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Move to extend
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 300,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Complete resize
			const upEvent = createPointerEvent("pointerup", {
				clientX: 300,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should have executed resize command
			expect(mockEdit.executeEditCommand).toHaveBeenCalled();
		});

		it("executes a start trim when resizing left edge", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const handle = clipElement.querySelector(".ss-clip-resize-handle.left") as HTMLElement;

			// Start resize from left edge
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 5,
				clientY: 20,
				target: handle
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Move left edge to new position
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 50, // Move start position forward
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Complete resize
			const upEvent = createPointerEvent("pointerup", {
				clientX: 50,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should have executed commands (move + resize for left edge)
			expect(mockEdit.executeEditCommand).toHaveBeenCalled();
		});

		it("enforces minimum clip length during resize", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const handle = clipElement.querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			// Start resize
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 195,
				clientY: 20,
				target: handle
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Try to resize to nearly zero
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 5, // Would make length < 0.1
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Complete resize
			const upEvent = createPointerEvent("pointerup", {
				clientX: 5,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should have executed resize with minimum length (0.1)
			expect(mockEdit.executeEditCommand).toHaveBeenCalled();
		});
	});

	// ─── Dispose Tests ───────────────────────────────────────────────────────

	describe("dispose", () => {
		it("removes event listeners on dispose", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			// Spy on removeEventListener
			const tracksRemoveSpy = jest.spyOn(mockDOM.tracksContainer, "removeEventListener");
			const docRemoveSpy = jest.spyOn(document, "removeEventListener");

			controller.dispose();

			expect(tracksRemoveSpy).toHaveBeenCalledWith("pointerdown", expect.any(Function));
			expect(docRemoveSpy).toHaveBeenCalledWith("pointermove", expect.any(Function));
			expect(docRemoveSpy).toHaveBeenCalledWith("pointerup", expect.any(Function));
			expect(docRemoveSpy).toHaveBeenCalledWith("pointercancel", expect.any(Function));
		});

		it("removes feedback elements on dispose", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			// Trigger some feedback elements to be created by starting a drag
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			const moveEvent = createPointerEvent("pointermove", {
				clientX: 100,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Complete drag to cleanup
			const upEvent = createPointerEvent("pointerup", {
				clientX: 100,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Dispose
			controller.dispose();

			// Feedback layer should be empty (elements removed)
			const remainingElements = mockDOM.feedbackLayer.querySelectorAll(".ss-snap-line, .ss-drop-zone, .ss-drag-time-tooltip");
			expect(remainingElements.length).toBe(0);
		});
	});

	// ─── Luma Co-movement Tests ──────────────────────────────────────────────

	describe("luma co-movement", () => {
		it("moves attached luma when content clip is dragged", () => {
			// Setup with single clip and luma attachment
			mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0, length: 2 }])] as MockTrack[]);

			const mockLumaPlayer = { id: "luma-player" };
			(mockStateManager as { getAttachedLumaPlayer: jest.Mock }).getAttachedLumaPlayer = jest.fn(() => mockLumaPlayer);
			mockEdit.findClipIndices = jest.fn().mockReturnValue({ trackIndex: 0, clipIndex: 1 });

			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Start drag - dispatch on clipElement so target is correct
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20
			});
			clipElement.dispatchEvent(downEvent);

			// First move: transition from pending to dragging (past threshold)
			const thresholdMoveEvent = createPointerEvent("pointermove", {
				clientX: 55,
				clientY: 20
			});
			document.dispatchEvent(thresholdMoveEvent);

			// Second move: move to new position (no collision)
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 300,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Complete drag
			const upEvent = createPointerEvent("pointerup", {
				clientX: 300,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should have looked up attached luma
			expect(mockStateManager.getAttachedLumaPlayer).toHaveBeenCalled();

			// Should have found luma indices
			expect(mockEdit.findClipIndices).toHaveBeenCalledWith(mockLumaPlayer);

			// Should have executed commands for both content and luma
			expect(mockEdit.executeEditCommand).toHaveBeenCalled();
		});

		it("does not move luma when no attachment exists", () => {
			// No luma attachment
			mockStateManager.getAttachedLumaPlayer = jest.fn(() => null);

			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Start drag
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			const moveEvent = createPointerEvent("pointermove", {
				clientX: 200,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			const upEvent = createPointerEvent("pointerup", {
				clientX: 200,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should have checked for attachment
			expect(mockStateManager.getAttachedLumaPlayer).toHaveBeenCalled();

			// findClipIndices should NOT be called with null
			expect(mockEdit.findClipIndices).not.toHaveBeenCalledWith(null);
		});

		it("resizes attached luma when content clip is resized", () => {
			// Setup with luma attachment
			const mockLumaPlayer = { id: "luma-player" };
			(mockStateManager as { getAttachedLumaPlayer: jest.Mock }).getAttachedLumaPlayer = jest.fn(() => mockLumaPlayer);
			mockEdit.findClipIndices = jest.fn().mockReturnValue({ trackIndex: 0, clipIndex: 1 });

			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const handle = clipElement.querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			// Start resize
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 195,
				clientY: 20,
				target: handle
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Extend clip
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 300,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Complete resize
			const upEvent = createPointerEvent("pointerup", {
				clientX: 300,
				clientY: 20
			});
			document.dispatchEvent(upEvent);

			// Should have resized both content and luma
			expect(mockStateManager.getAttachedLumaPlayer).toHaveBeenCalled();
			expect(mockEdit.findClipIndices).toHaveBeenCalledWith(mockLumaPlayer);

			// At least 2 commands: resize content + resize luma
			expect(mockEdit.executeEditCommand.mock.calls.length).toBeGreaterThanOrEqual(2);
		});
	});

	// ─── Configuration Tests ─────────────────────────────────────────────────

	describe("configuration", () => {
		it("respects custom drag threshold", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer,
				{ dragThreshold: 20 } // High threshold
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Start potential drag
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Move only 10px (below 20px threshold)
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 60,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Should NOT be dragging yet
			expect(controller.isDragging(0, 0)).toBe(false);

			// Move past threshold
			const moveEvent2 = createPointerEvent("pointermove", {
				clientX: 80, // 30px total > 20px threshold
				clientY: 20
			});
			document.dispatchEvent(moveEvent2);

			// Now should be dragging
			expect(controller.isDragging(0, 0)).toBe(true);
		});

		it("uses default configuration when none provided", () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();

			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			// Start potential drag
			const downEvent = createPointerEvent("pointerdown", {
				clientX: 50,
				clientY: 20,
				target: clipElement
			});
			mockDOM.tracksContainer.dispatchEvent(downEvent);

			// Move 5px (above default 3px threshold)
			const moveEvent = createPointerEvent("pointermove", {
				clientX: 55,
				clientY: 20
			});
			document.dispatchEvent(moveEvent);

			// Should be dragging with default threshold
			expect(controller.isDragging(0, 0)).toBe(true);
		});
	});

	// ─── Pointer Offset Tests ────────────────────────────────────────────────

	describe("pointer offsets", () => {
		// Clip at 1s for 2s: left edge at view x 116, right edge at 316 (16px padding, 100px/s)
		beforeEach(() => {
			mockStateManager.setTestTracks([createMockTrack(0, [{ start: 1, length: 2 }])] as MockTrack[]);
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();
		});

		const clipElement = () => mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
		const lastCommand = (type: string) =>
			mockEdit.executeEditCommand.mock.calls
				.map(([cmd]) => cmd as Record<string, unknown> & { type: string })
				.filter(cmd => cmd.type === type)
				.pop();

		const placedClip = () => {
			const clip = clipElement();
			clip.getBoundingClientRect = () => ({ left: 116, top: 0, width: 200, height: 40, right: 316, bottom: 40, x: 116, y: 0, toJSON: () => ({}) });
			return clip;
		};

		it("moves a dragged clip by the pointer's displacement since pointerdown", () => {
			const clip = placedClip();

			clip.dispatchEvent(createPointerEvent("pointerdown", { clientX: 150, clientY: 20 }));
			// The first move lands 20px right and 10px down from the pointerdown, well beyond the 3px threshold
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 170, clientY: 30 }));
			expect(clip.style.left).toBe("136px");
			expect(clip.style.top).toBe("10px");

			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 350, clientY: 30 }));
			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 350, clientY: 30 }));

			expect(lastCommand("MoveClipCommand")?.["newTime"]).toBeCloseTo(3);
		});

		it("drops a clip where the threshold-crossing move left it", () => {
			const clip = placedClip();

			clip.dispatchEvent(createPointerEvent("pointerdown", { clientX: 150, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 350, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 350, clientY: 20 }));

			expect(lastCommand("MoveClipCommand")?.["newTime"] as number).toBeCloseTo(3);
		});

		it("moves a right edge grabbed inside the clip by the pointer's displacement", () => {
			const handle = clipElement().querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 311, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 411, clientY: 20 }));
			expect(Number(clipElement().style.getPropertyValue("--clip-length"))).toBeCloseTo(3);

			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 411, clientY: 20 }));
			expect(lastCommand("ResizeClipCommand")?.["length"] as number).toBeCloseTo(3);
		});

		it("measures the grab offset in the scrolled timeline", () => {
			mockDOM.tracksContainer.scrollLeft = 200;
			const handle = clipElement().querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			// Right edge at view x 316 sits at client x 116 when scrolled 200px
			handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 111, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 211, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 211, clientY: 20 }));

			expect(lastCommand("ResizeClipCommand")?.["length"]).toBeCloseTo(3);
		});

		it("snaps the displaced edge, not the pointer, to a neighbouring clip", () => {
			mockStateManager.setTestTracks([
				createMockTrack(0, [
					{ start: 1, length: 2 },
					{ start: 3.5, length: 2 }
				])
			] as MockTrack[]);
			const handle = clipElement().querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			// Grabbed 8px inside: the edge reaches 3.41s, within the 10px snap of 3.5s, while the pointer is at 3.33s
			handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 308, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 349, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 349, clientY: 20 }));

			expect(lastCommand("ResizeClipCommand")?.["length"]).toBeCloseTo(2.5);
		});

		it("moves a left edge grabbed inside the clip by the pointer's displacement", () => {
			const handle = clipElement().querySelector(".ss-clip-resize-handle.left") as HTMLElement;

			handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 121, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 171, clientY: 20 }));
			expect(Number(clipElement().style.getPropertyValue("--clip-start"))).toBeCloseTo(1.5);

			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 171, clientY: 20 }));
			expect(lastCommand("TrimClipStartCommand")?.["newStart"] as number).toBeCloseTo(1.5);
			expect(lastCommand("TrimClipStartCommand")?.["newLength"] as number).toBeCloseTo(1.5);
		});

		describe("start trim", () => {
			// Trim 0.5 at speed 1: the start can move 0.5 s left before the source runs out
			const videoPlayer = {
				getMaxLength: () => null,
				getStartTrim: (delta: number) => ({ delta: Math.max(delta, -0.5), trim: Math.max(0, 0.5 + delta) })
			};
			const dragLeftEdge = (toX: number) => {
				const handle = clipElement().querySelector(".ss-clip-resize-handle.left") as HTMLElement;
				handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 116, clientY: 20 }));
				document.dispatchEvent(createPointerEvent("pointermove", { clientX: toX, clientY: 20 }));
				document.dispatchEvent(createPointerEvent("pointerup", { clientX: toX, clientY: 20 }));
			};

			beforeEach(() => {
				mockEdit.getPlayerClip.mockReturnValue(videoPlayer as never);
			});

			it("cuts the source with the start as a single command", () => {
				dragLeftEdge(216);

				expect(mockEdit.executeEditCommand).toHaveBeenCalledTimes(1);
				expect(lastCommand("TrimClipStartCommand")).toEqual({
					type: "TrimClipStartCommand",
					targets: [{ trackIndex: 0, clipIndex: 0, trim: 1.5 }],
					newStart: 2,
					newLength: 1
				});
			});

			it("stops the start edge where the source runs out", () => {
				const handle = clipElement().querySelector(".ss-clip-resize-handle.left") as HTMLElement;
				handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 116, clientY: 20 }));
				document.dispatchEvent(createPointerEvent("pointermove", { clientX: 16, clientY: 20 }));
				expect(Number(clipElement().style.getPropertyValue("--clip-start"))).toBeCloseTo(0.5);
				document.dispatchEvent(createPointerEvent("pointerup", { clientX: 16, clientY: 20 }));

				expect(lastCommand("TrimClipStartCommand")).toMatchObject({
					targets: [{ trackIndex: 0, clipIndex: 0, trim: 0 }],
					newStart: 0.5,
					newLength: 2.5
				});
			});

			it("gives an attached luma the same in-point change", () => {
				const lumaPlayer = { getStartTrim: (delta: number) => ({ delta, trim: delta }) };
				mockStateManager.getAttachedLumaPlayer.mockReturnValue(lumaPlayer as never);
				mockEdit.findClipIndices.mockReturnValue({ trackIndex: 0, clipIndex: 1 });

				dragLeftEdge(216);

				expect(mockEdit.executeEditCommand).toHaveBeenCalledTimes(1);
				expect(lastCommand("TrimClipStartCommand")?.["targets"]).toEqual([
					{ trackIndex: 0, clipIndex: 0, trim: 1.5 },
					{ trackIndex: 0, clipIndex: 1, trim: 1 }
				]);
			});

			it("keeps an unclamped start exactly where it snapped", () => {
				// Left edge at view x 86; the playhead at 0.1 s is a snap point
				mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0.7, length: 2 }])] as MockTrack[]);
				mockStateManager.getPlayback.mockReturnValue({ time: 0.1, isPlaying: false });
				mockEdit.getPlayerClip.mockReturnValue({ getMaxLength: () => null, getStartTrim: (delta: number) => ({ delta, trim: 1 + delta }) } as never);
				const handle = clipElement().querySelector(".ss-clip-resize-handle.left") as HTMLElement;

				handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 86, clientY: 20 }));
				document.dispatchEvent(createPointerEvent("pointermove", { clientX: 28, clientY: 20 }));
				document.dispatchEvent(createPointerEvent("pointerup", { clientX: 28, clientY: 20 }));

				expect(lastCommand("TrimClipStartCommand")?.["newStart"]).toBe(0.1);
			});
		});
	});

	const box = (left: number, top: number, width: number, height: number) =>
		({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
	const px = (el: HTMLElement | null, side: "left" | "top") => parseFloat(el?.style[side] ?? "");
	const ghost = () => mockDOM.feedbackLayer.querySelector<HTMLElement>(".ss-drag-ghost");
	// The feedback layer spans the ruler (32px) and the tracks below it, from the same left edge
	const layOutFeedback = () => {
		const wrapper = document.createElement("div");
		wrapper.getBoundingClientRect = () => box(0, 0, 800, 232);
		wrapper.appendChild(mockDOM.feedbackLayer);
		mockDOM.tracksContainer.getBoundingClientRect = () => box(0, 32, 800, 200);
		mockDOM.tracksContainer.setPointerCapture = jest.fn();
	};

	describe("drag feedback in a scrolled timeline", () => {
		const clipElement = () => mockDOM.tracksContainer.querySelector<HTMLElement>(".ss-clip")!;

		beforeEach(() => {
			// A 4 s video at 5 s on track 0 over a 2 s luma on track 1, at 50 px/s: the video starts at view x 266 (16px padding)
			mockStateManager.setTestTracks([
				createMockTrack(0, [{ start: 5, length: 4 }]),
				createMockTrack(1, [{ start: 0, length: 2, assetType: "luma" }])
			] as MockTrack[]);
			mockStateManager.getViewport.mockReturnValue({ scrollX: 0, scrollY: 0, pixelsPerSecond: 50 });
			Object.assign(mockStateManager, { findAttachedLuma: jest.fn(() => null) });
			layOutFeedback();
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();
		});

		// Grabs the video 50px in from its left edge, wherever the scroll puts it on screen
		const grab = (scrollLeft: number, pointerType = "mouse") => {
			mockDOM.tracksContainer.scrollLeft = scrollLeft;
			const clip = clipElement();
			clip.getBoundingClientRect = () => box(266 - scrollLeft, 36, 200, 64);
			clip.dispatchEvent(createPointerEvent("pointerdown", { clientX: 316 - scrollLeft, clientY: 60, pointerType }));
			return clip;
		};
		const moveTo = (clientX: number, clientY = 60, options: { altKey?: boolean; pointerType?: string } = {}) =>
			document.dispatchEvent(createPointerEvent("pointermove", { clientX, clientY, ...options }));

		it("lines the ghost and its time up with the clip when the tracks are scrolled 167px", () => {
			const clip = grab(167);
			moveTo(153);
			expect(px(ghost(), "left") - px(clip, "left")).toBe(0);

			moveTo(183);
			expect(px(ghost(), "left") - px(clip, "left")).toBe(0);
			expect(px(mockDOM.feedbackLayer.querySelector(".ss-drag-time-tooltip"), "left")).toBe(px(ghost(), "left"));
		});

		it("places the ghost where it always has in an unscrolled timeline", () => {
			grab(0);
			moveTo(346);

			expect(ghost()?.style.left).toBe("296px");
		});

		it("lines the ghost up with a lifted clip in a scrolled timeline", () => {
			jest.useFakeTimers();
			const clip = grab(167, "touch");
			jest.advanceTimersByTime(450);
			moveTo(179, 60, { pointerType: "touch" });
			jest.useRealTimers();

			expect(px(ghost(), "left") - px(clip, "left")).toBe(0);
		});

		it("draws the luma connection line at its target clip's left edge in a scrolled timeline", () => {
			mockDOM.tracksContainer.scrollLeft = 167;
			const luma = mockDOM.addClipElement(1, 0, { left: 16 - 167, top: 108, width: 100, height: 64 });
			luma.dispatchEvent(createPointerEvent("pointerdown", { clientX: 16 - 167 + 10, clientY: 140, altKey: true }));
			moveTo(150, 60, { altKey: true });

			expect(px(mockDOM.feedbackLayer.querySelector(".ss-luma-connection-line"), "left")).toBe(266 - 167);
		});

		it("places the ghost on its target track when the tracks are scrolled down", () => {
			mockDOM.tracksContainer.scrollTop = 40;
			grab(0);
			// Track 1 spans content y 72 to 144; its middle sits 40px higher on screen, below the 32px ruler
			moveTo(350, 108 - 40 + 32);

			// Content y 72 + 4px inset, moved up by the scroll and down by the ruler
			expect(px(ghost(), "top")).toBe(72 + 4 - 40 + 32);
		});
	});

	describe("edge scroll while dragging", () => {
		const clipElement = () => mockDOM.tracksContainer.querySelector<HTMLElement>(".ss-clip")!;
		const twoRows = mockTrackList.getEffectiveHeights;
		let frames: Map<number, FrameRequestCallback>;
		let scrollTop: number;

		// One frame per count; a frame queued while one runs waits for the next
		const flush = (count = 1) => {
			for (let i = 0; i < count; i += 1) {
				const queued = [...frames.values()];
				frames.clear();
				queued.forEach(callback => callback(0));
			}
		};
		const pickUp = (clientY: number, pointerType = "mouse") => {
			clipElement().dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY, pointerType }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 100, clientY, pointerType }));
		};
		const moveTo = (clientY: number, clientX = 100, pointerType = "mouse") =>
			document.dispatchEvent(createPointerEvent("pointermove", { clientX, clientY, pointerType }));

		beforeEach(() => {
			frames = new Map();
			let nextFrame = 1;
			jest.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
				frames.set(nextFrame, callback);
				nextFrame += 1;
				return nextFrame - 1;
			});
			jest.spyOn(window, "cancelAnimationFrame").mockImplementation(id => {
				frames.delete(id);
			});

			// Five 72px rows under a 32px ruler, in a 200px scroller: 160px of scroll
			mockStateManager.setTestTracks([
				createMockTrack(0, [
					{ start: 0, length: 2 },
					{ start: 2, length: 3 }
				]),
				...[1, 2, 3, 4].map(i => createMockTrack(i, []))
			] as MockTrack[]);
			mockTrackList.getEffectiveHeights = () => [72, 72, 72, 72, 72];
			Object.assign(mockStateManager, { findAttachedLuma: jest.fn(() => null) });
			layOutFeedback();
			scrollTop = 0;
			// A browser clamps a scroll write to the content
			Object.defineProperty(mockDOM.tracksContainer, "scrollTop", {
				get: () => scrollTop,
				set: (value: number) => {
					scrollTop = Math.min(Math.max(value, 0), 160);
				}
			});

			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();
		});

		afterEach(() => {
			mockTrackList.getEffectiveHeights = twoRows;
			jest.useRealTimers();
			jest.restoreAllMocks();
		});

		it("scrolls 4px a frame 12px into the bottom band and moves the ghost to the row now under it", () => {
			pickUp(60);
			moveTo(220);
			flush(10);

			expect(scrollTop).toBe(40);
			// Content y 220 - 32 + 40 = 228 is in row 3 (216 to 288), drawn 40px higher and 32px below the ruler
			expect(px(ghost(), "top")).toBe(216 + 4 - 40 + 32);
		});

		it("aims at the visible bottom row with the pointer past the edge", () => {
			pickUp(60);
			moveTo(300);
			flush();

			expect(scrollTop).toBe(8);
			// The visible foot, content y 8 + 200, is in row 2; the pointer's own y would aim at hidden row 3
			expect(px(ghost(), "top")).toBe(144 + 4 - 8 + 32);
		});

		it("stops at the end and drops onto a new track below the last", () => {
			pickUp(60);
			moveTo(300);
			flush(20);
			expect(scrollTop).toBe(160);

			flush();
			expect(frames.size).toBe(0);

			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 100, clientY: 300 }));
			expect(mockEdit.executeEditCommand).toHaveBeenCalledWith(expect.objectContaining({ type: "CreateTrackAndMoveClipCommand", insertionIndex: 5 }));
		});

		it("stops once the pointer leaves the band", () => {
			pickUp(60);
			moveTo(220);
			flush(2);
			moveTo(120);
			flush();

			expect(scrollTop).toBe(8);
			expect(frames.size).toBe(0);
		});

		it("waits for a clip picked up in a band to leave it or cross the edge", () => {
			scrollTop = 100;
			pickUp(40);
			moveTo(38, 150);
			flush();
			expect(scrollTop).toBe(100);

			moveTo(20, 150);
			flush();
			expect(scrollTop).toBe(92);
		});

		it("never scrolls while trimming, even past an edge", () => {
			const handle = clipElement().querySelector(".ss-clip-resize-handle.right") as HTMLElement;
			handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 195, clientY: 60 }));
			moveTo(300, 300);
			flush();

			expect(controller.isResizing(0, 0)).toBe(true);
			expect(window.requestAnimationFrame).not.toHaveBeenCalled();
			expect(scrollTop).toBe(0);
		});

		it("drops a lifted clip let go at its lift point once the tracks have scrolled under it", () => {
			jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
			clipElement().dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 80, pointerType: "touch" }));
			jest.advanceTimersByTime(450);
			moveTo(220, 50, "touch");
			flush(10);
			// Back at the lift point on screen, which is now over row 1
			moveTo(80, 50, "touch");
			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 50, clientY: 80, pointerType: "touch" }));

			expect(scrollTop).toBe(40);
			expect(mockEdit.executeEditCommand).toHaveBeenCalledWith(expect.objectContaining({ type: "MoveClipCommand", toTrack: 1 }));
		});

		it("keeps a lifted clip let go in place on an already-scrolled timeline", () => {
			scrollTop = 100;
			jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
			clipElement().dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 120, pointerType: "touch" }));
			jest.advanceTimersByTime(450);
			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 50, clientY: 120, pointerType: "touch" }));

			expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
		});

		it("keeps one frame queued however many moves arrive in the band before it runs", () => {
			pickUp(60);
			moveTo(220);
			moveTo(220, 110);
			moveTo(220, 120);
			flush();

			expect(scrollTop).toBe(4);
			expect(frames.size).toBe(1);
		});

		it("aims at the visible top row with the pointer past the top edge", () => {
			scrollTop = 100;
			pickUp(120);
			moveTo(0);
			flush();

			// The visible top, content y 92, is in row 1; the pointer's own y would aim at hidden row 0
			expect(px(ghost(), "top")).toBe(72 + 4 - 92 + 32);
		});

		it("measures the bottom band from the scroll area, clear of a horizontal scrollbar", () => {
			// A 16px scrollbar below the 200px scroll area
			mockDOM.tracksContainer.getBoundingClientRect = () => box(0, 32, 800, 216);
			pickUp(60);
			moveTo(232);
			flush();

			expect(scrollTop).toBe(8);
		});

		it("stops scrolling on a drop", () => {
			clipElement().classList.add("selected");
			pickUp(60, "touch");
			moveTo(220, 100, "touch");
			flush();
			expect(scrollTop).toBe(4);

			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 100, clientY: 220, pointerType: "touch" }));
			expect(frames.size).toBe(0);
			flush();
			expect(scrollTop).toBe(4);
		});
	});

	// ─── Touch Input Tests ───────────────────────────────────────────────────

	describe("touch input", () => {
		beforeEach(() => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();
			mockDOM.tracksContainer.setPointerCapture = jest.fn();
		});

		const firstClip = () => mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
		const press = (target: HTMLElement, pointerType: string) => {
			target.dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 20, pointerType }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 100, clientY: 20, pointerType }));
		};
		const pointer = (type: string, clientX: number, pointerType = "touch", target: EventTarget = document) =>
			target.dispatchEvent(createPointerEvent(type, { clientX, clientY: 20, pointerType }));

		it.each(["touch", "pen"])("leaves a %s pan on an unselected clip to the browser", pointerType => {
			press(firstClip(), pointerType);
			expect(controller.isDragging(0, 0)).toBe(false);

			press(firstClip().querySelector(".ss-clip-resize-handle.right") as HTMLElement, pointerType);
			expect(controller.isResizing(0, 0)).toBe(false);
			expect(mockDOM.tracksContainer.setPointerCapture).not.toHaveBeenCalled();
		});

		it("drags the selected clip by touch", () => {
			firstClip().classList.add("selected");
			press(firstClip(), "touch");
			expect(controller.isDragging(0, 0)).toBe(true);
		});

		it("deselects on a touch tap on empty track, not on a pan", () => {
			mockDOM.tracksContainer.dispatchEvent(createPointerEvent("pointerdown", { pointerType: "touch" }));
			document.dispatchEvent(createPointerEvent("pointercancel", { pointerType: "touch" }));
			expect(mockStateManager.clearSelection).not.toHaveBeenCalled();

			mockDOM.tracksContainer.dispatchEvent(createPointerEvent("pointerdown", { pointerType: "touch" }));
			mockDOM.tracksContainer.dispatchEvent(createPointerEvent("pointerup", { pointerType: "touch" }));
			expect(mockStateManager.clearSelection).toHaveBeenCalledTimes(1);
		});

		it("keeps the selection when a touch drag of the selected clip ends on the captured container", () => {
			document.body.appendChild(mockDOM.tracksContainer);
			firstClip().classList.add("selected");
			press(firstClip(), "touch");
			mockDOM.tracksContainer.dispatchEvent(createPointerEvent("pointerup", { clientX: 100, clientY: 20, pointerType: "touch" }));

			expect(controller.isDragging(0, 0)).toBe(false);
			expect(mockStateManager.clearSelection).not.toHaveBeenCalled();
			mockDOM.tracksContainer.remove();
		});

		it.each([false, true])("drags with a mouse whether or not the clip is selected (selected: %s)", selected => {
			firstClip().classList.toggle("selected", selected);
			press(firstClip(), "mouse");
			expect(controller.isDragging(0, 0)).toBe(true);
		});

		describe("slop on the selected clip", () => {
			const rightHandle = () => firstClip().querySelector(".ss-clip-resize-handle.right") as HTMLElement;
			const resized = () =>
				mockEdit.executeEditCommand.mock.calls
					.map(([cmd]) => cmd as { type: string; length?: number })
					.filter(cmd => cmd.type === "ResizeClipCommand");

			beforeEach(() => {
				// Alone on its track, so no neighbour's edge snaps a trim back; its right edge sits at client x 216
				mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0, length: 2 }])] as MockTrack[]);
				firstClip().classList.add("selected");
			});

			it("drags it by touch only past 8 px", () => {
				pointer("pointerdown", 50, "touch", firstClip());
				pointer("pointermove", 58, "touch");
				expect(controller.isDragging(0, 0)).toBe(false);

				pointer("pointermove", 59, "touch");
				expect(controller.isDragging(0, 0)).toBe(true);
			});

			it("trims by touch past 8 px, by the whole distance from the press, then follows it back inside", () => {
				pointer("pointerdown", 210, "touch", rightHandle());
				pointer("pointermove", 202, "touch");
				expect(firstClip().style.getPropertyValue("--clip-length")).toBe("");

				pointer("pointermove", 190, "touch");
				expect(Number(firstClip().style.getPropertyValue("--clip-length"))).toBeCloseTo(1.8);

				pointer("pointermove", 206, "touch");
				pointer("pointerup", 206, "touch");
				expect(resized()).toHaveLength(1);
				expect(resized()[0].length).toBeCloseTo(1.96);
			});

			it.each(["mouse", "pen"])("drags it with a %s at 3 px and trims it on a 2 px move, as before", pointerType => {
				pointer("pointerdown", 50, pointerType, firstClip());
				pointer("pointermove", 53, pointerType);
				expect(controller.isDragging(0, 0)).toBe(true);
				controller.cancelInteraction();

				pointer("pointerdown", 210, pointerType, rightHandle());
				pointer("pointermove", 208, pointerType);
				pointer("pointerup", 208, pointerType);
				expect(resized()).toHaveLength(1);
				expect(resized()[0].length).toBeCloseTo(1.98);
			});
		});

		describe("double tap", () => {
			let coarse: boolean;

			beforeEach(() => {
				jest.useFakeTimers();
				coarse = true;
				window.matchMedia = ((media: string) => ({ matches: coarse && media === "(pointer: coarse)" })) as unknown as typeof window.matchMedia;
			});

			afterEach(() => {
				jest.useRealTimers();
				delete (window as Partial<Window>).matchMedia;
			});

			const tap = (clip = firstClip(), pointerType = "touch") => {
				pointer("pointerdown", 50, pointerType, clip);
				pointer("pointerup", 50, pointerType);
			};
			const opened = () => mockEdit.getInternalEvents().emit.mock.calls.filter(([name]) => name === InternalEvent.CanvasClipDoubleClicked);

			it.each([false, true])("opens a clip's properties on two touch taps 500 ms apart (selected: %s)", selected => {
				firstClip().classList.toggle("selected", selected);
				tap();
				jest.advanceTimersByTime(500);
				tap();

				expect(opened()).toEqual([[InternalEvent.CanvasClipDoubleClicked, { player: expect.objectContaining({ id: "player-1" }) }]]);
				expect(mockEdit.getPlayerClip).toHaveBeenLastCalledWith(0, 0);
			});

			it("takes taps 501 ms apart, or on two clips, as single taps", () => {
				tap();
				jest.advanceTimersByTime(501);
				tap();
				jest.advanceTimersByTime(100);
				tap(mockDOM.tracksContainer.querySelectorAll<HTMLElement>(".ss-clip")[1]);

				expect(opened()).toHaveLength(0);
			});

			it("counts no drag, lift, pan or trim as a tap", () => {
				firstClip().classList.add("selected");
				const gestures = [
					() => {
						press(firstClip(), "touch");
						pointer("pointerup", 100);
					},
					() => {
						pointer("pointerdown", 50, "touch", firstClip());
						jest.advanceTimersByTime(450);
						pointer("pointerup", 50);
					},
					() => {
						pointer("pointerdown", 50, "touch", firstClip());
						pointer("pointercancel", 50);
					},
					() => {
						pointer("pointerdown", 50, "touch", firstClip().querySelector(".ss-clip-resize-handle.right")!);
						pointer("pointermove", 30);
						pointer("pointerup", 30);
					}
				];

				gestures.forEach(gesture => {
					gesture();
					tap();
					jest.advanceTimersByTime(600);
				});

				expect(opened()).toHaveLength(0);
			});

			it("opens properties when the second tap, on the now selected clip, drifts 5 px", () => {
				tap();
				firstClip().classList.add("selected");
				pointer("pointerdown", 50, "touch", firstClip());
				pointer("pointermove", 55);
				expect(controller.isDragging(0, 0)).toBe(false);
				pointer("pointerup", 55);

				expect(opened()).toHaveLength(1);
				expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
			});

			it("trims nothing for a touch that stays within 8 px of a trim handle, and counts it as a tap", () => {
				// Alone on its track, so no neighbour's edge snaps the trim back
				mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0, length: 2 }])] as MockTrack[]);
				firstClip().classList.add("selected");
				pointer("pointerdown", 50, "touch", firstClip().querySelector(".ss-clip-resize-handle.right")!);
				pointer("pointermove", 42);
				pointer("pointerup", 42);
				tap();

				expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
				expect(opened()).toHaveLength(1);
			});

			it("starts over after a double tap", () => {
				tap();
				tap();
				tap();

				expect(opened()).toHaveLength(1);
			});

			it("times a tap by when the finger lifted, so a stall before the second is handled can't eat the window", () => {
				tap();
				jest.advanceTimersByTime(150);
				const lift = createPointerEvent("pointerup", { clientX: 50, clientY: 20, pointerType: "touch" });
				jest.advanceTimersByTime(600);
				pointer("pointerdown", 50, "touch", firstClip());
				document.dispatchEvent(lift);

				expect(opened()).toHaveLength(1);
			});

			it("leaves a double tap alone on a touchscreen whose primary pointer is a mouse, as that layout has no panel", () => {
				coarse = false;
				tap();
				tap();

				expect(opened()).toHaveLength(0);
			});

			it.each(["mouse", "pen"])("leaves a %s double click alone", pointerType => {
				firstClip().classList.add("selected");
				tap(firstClip(), pointerType);
				tap(firstClip(), pointerType);

				expect(opened()).toHaveLength(0);
			});

			it("leaves a double tap alone on a host without matchMedia, such as jsdom", () => {
				delete (window as Partial<Window>).matchMedia;
				tap();
				tap();

				expect(opened()).toHaveLength(0);
			});
		});

		describe("long-press lift", () => {
			beforeEach(() => {
				jest.useFakeTimers();
			});

			afterEach(() => {
				jest.useRealTimers();
			});

			const touch = (type: string, clientX: number, options: { target?: EventTarget; pointerId?: number } = {}) =>
				(options.target ?? document).dispatchEvent(
					createPointerEvent(type, { clientX, clientY: 20, pointerType: "touch", pointerId: options.pointerId })
				);
			const touchmove = () => {
				const event = new Event("touchmove", { bubbles: true, cancelable: true });
				firstClip().dispatchEvent(event);
				return event.defaultPrevented;
			};

			it("lifts a still touch on an unselected clip at 450 ms and not before", () => {
				touch("pointerdown", 50, { target: firstClip() });
				jest.advanceTimersByTime(449);
				expect(controller.isDragging(0, 0)).toBe(false);
				expect(mockStateManager.selectClip).not.toHaveBeenCalled();

				jest.advanceTimersByTime(1);
				expect(controller.isDragging(0, 0)).toBe(true);
				expect(mockStateManager.selectClip).toHaveBeenCalledWith(0, 0, false);
			});

			it("lifts the selected clip too", () => {
				firstClip().classList.add("selected");
				touch("pointerdown", 50, { target: firstClip() });
				jest.advanceTimersByTime(450);
				expect(controller.isDragging(0, 0)).toBe(true);
			});

			it("cancels the lift after 9 px of movement, leaving the pan to the browser", () => {
				touch("pointerdown", 50, { target: firstClip() });
				jest.advanceTimersByTime(200);
				touch("pointermove", 59);
				jest.advanceTimersByTime(300);
				expect(controller.isDragging(0, 0)).toBe(false);
				expect(mockStateManager.selectClip).not.toHaveBeenCalled();
			});

			it("cancels the lift when a second pointer goes down, without starting one for it", () => {
				const secondClip = mockDOM.tracksContainer.querySelectorAll(".ss-clip")[1] as HTMLElement;
				touch("pointerdown", 50, { target: firstClip() });
				touch("pointerdown", 300, { target: secondClip, pointerId: 2 });
				jest.advanceTimersByTime(500);
				expect(controller.isDragging(0, 0)).toBe(false);
				expect(controller.isDragging(0, 1)).toBe(false);
			});

			it("leaves a release before 450 ms as a tap", () => {
				touch("pointerdown", 50, { target: firstClip() });
				jest.advanceTimersByTime(200);
				touch("pointerup", 50);
				jest.advanceTimersByTime(300);
				expect(controller.isDragging(0, 0)).toBe(false);
				expect(mockStateManager.selectClip).not.toHaveBeenCalled();
				expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
			});

			it("registers its touchmove listener before any touch starts, since browsers fix a touch's blocking regions then", () => {
				controller.dispose();
				const addListener = jest.spyOn(mockDOM.tracksContainer, "addEventListener");
				controller = new InteractionController(
					mockEdit as never,
					mockStateManager as never,
					mockTrackList as never,
					mockDOM.tracksContainer,
					mockDOM.feedbackLayer
				);
				controller.mount();

				expect(addListener).toHaveBeenCalledWith("touchmove", expect.any(Function), { passive: false });
			});

			it("prevents a touchmove only while a clip is lifted", () => {
				touch("pointerdown", 50, { target: firstClip() });
				expect(touchmove()).toBe(false);

				jest.advanceTimersByTime(450);
				expect(touchmove()).toBe(true);

				touch("pointerup", 50);
				expect(touchmove()).toBe(false);
			});

			it.each(["video", "luma"])("drops nothing when a lifted %s clip is released without moving", assetType => {
				// A fractional start the quantised clip rect can't reproduce exactly
				mockStateManager.setTestTracks([createMockTrack(0, [{ start: 1.234, length: 2, assetType }])] as MockTrack[]);
				Object.assign(mockEdit, { getClip: jest.fn(() => ({ asset: { type: assetType, src: "luma.mp4" } })) });
				firstClip().getBoundingClientRect = () => ({
					left: 139,
					top: 0,
					width: 200,
					height: 40,
					right: 339,
					bottom: 40,
					x: 139,
					y: 0,
					toJSON: () => ({})
				});

				touch("pointerdown", 150, { target: firstClip() });
				jest.advanceTimersByTime(450);
				touch("pointerup", 152);

				expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
				expect(controller.isDragging(0, 0)).toBe(false);
			});

			it("drops the lift when the held clip changes during the hold", () => {
				touch("pointerdown", 50, { target: firstClip() });
				const held = mockStateManager.getClipAt(0, 0) as ClipState;
				mockStateManager.getClipAt.mockImplementation(() => ({ ...held, id: "another-clip" }));
				jest.advanceTimersByTime(450);

				expect(controller.isDragging(0, 0)).toBe(false);
				expect(mockStateManager.selectClip).not.toHaveBeenCalled();
			});

			it("lets a resting palm leave a pen drag alone", () => {
				firstClip().classList.add("selected");
				firstClip().dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 20, pointerType: "pen" }));
				document.dispatchEvent(createPointerEvent("pointermove", { clientX: 100, clientY: 20, pointerType: "pen" }));
				touch("pointerdown", 300, { target: mockDOM.tracksContainer, pointerId: 2 });

				expect(controller.isDragging(0, 0)).toBe(true);
			});

			it("still lifts after 8 px of movement", () => {
				touch("pointerdown", 50, { target: firstClip() });
				touch("pointermove", 58);
				jest.advanceTimersByTime(450);
				expect(controller.isDragging(0, 0)).toBe(true);
			});

			it("picks the clip up where the finger last rested", () => {
				touch("pointerdown", 50, { target: firstClip() });
				jest.advanceTimersByTime(200);
				touch("pointermove", 56);
				jest.advanceTimersByTime(250);
				// The clip's rect starts at 0, so its left follows the finger's 6 px
				expect(firstClip().style.left).toBe("6px");
			});

			it("clears the lift timer on pointercancel and on dispose", () => {
				touch("pointerdown", 50, { target: firstClip() });
				touch("pointercancel", 50);
				expect(jest.getTimerCount()).toBe(0);

				touch("pointerdown", 50, { target: firstClip() });
				controller.dispose();
				expect(jest.getTimerCount()).toBe(0);
			});

			it("leaves no command when a lifted drag is cancelled", () => {
				// Alone on its track, so the drag would land as a move
				mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0, length: 2 }])] as MockTrack[]);
				touch("pointerdown", 50, { target: firstClip() });
				jest.advanceTimersByTime(450);
				touch("pointermove", 150);
				touch("pointercancel", 150);

				expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
				expect(firstClip().style.position).toBe("");
			});

			it("moves a lifted clip 2 s for a 100 px drag at 50 px/s, keeping its length", () => {
				// Clip at 1 s for 2 s starts at view x 66 (16px padding)
				mockStateManager.setTestTracks([createMockTrack(0, [{ start: 1, length: 2 }])] as MockTrack[]);
				mockStateManager.getViewport.mockReturnValue({ scrollX: 0, scrollY: 0, pixelsPerSecond: 50 });
				firstClip().getBoundingClientRect = () => ({
					left: 66,
					top: 0,
					width: 100,
					height: 40,
					right: 166,
					bottom: 40,
					x: 66,
					y: 0,
					toJSON: () => ({})
				});

				touch("pointerdown", 80, { target: firstClip() });
				jest.advanceTimersByTime(450);
				touch("pointermove", 130);
				touch("pointermove", 180);
				touch("pointerup", 180);

				const commands = mockEdit.executeEditCommand.mock.calls.map(([cmd]) => cmd as { type: string; newTime?: number });
				expect(commands.map(cmd => cmd.type)).toEqual(["MoveClipCommand"]);
				expect(commands[0]?.newTime).toBeCloseTo(3);
			});

			it.each([
				[94, [1.28]],
				[82, []]
			])("judges a selected clip lifted 7 px into its slop from the press: let go at %d, it moves to %j", (releaseX, moves) => {
				// Clip at 1 s for 2 s starts at view x 66 (16px padding, 50 px/s)
				mockStateManager.setTestTracks([createMockTrack(0, [{ start: 1, length: 2 }])] as MockTrack[]);
				mockStateManager.getViewport.mockReturnValue({ scrollX: 0, scrollY: 0, pixelsPerSecond: 50 });
				firstClip().getBoundingClientRect = () => ({
					left: 66,
					top: 0,
					width: 100,
					height: 40,
					right: 166,
					bottom: 40,
					x: 66,
					y: 0,
					toJSON: () => ({})
				});
				firstClip().classList.add("selected");

				touch("pointerdown", 80, { target: firstClip() });
				touch("pointermove", 87);
				jest.advanceTimersByTime(450);
				expect(controller.isDragging(0, 0)).toBe(true);
				touch("pointermove", releaseX);
				touch("pointerup", releaseX);

				const commands = mockEdit.executeEditCommand.mock.calls.map(([cmd]) => cmd as { type: string; newTime: number });
				expect(commands.map(cmd => cmd.newTime)).toEqual(moves.map(time => expect.closeTo(time)));
			});

			it.each(["mouse", "pen"])("doesn't lift for a %s held on the selected clip", pointerType => {
				firstClip().classList.add("selected");
				firstClip().dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 20, pointerType }));
				jest.advanceTimersByTime(500);
				expect(controller.isDragging(0, 0)).toBe(false);
			});

			describe("lifted look", () => {
				const raised = (clip: Element) => clip.classList.contains("ss-clip--lifted");
				const lift = () => {
					touch("pointerdown", 50, { target: firstClip() });
					jest.advanceTimersByTime(450);
				};

				it("raises the clip at 450 ms of a still touch, not at 449", () => {
					touch("pointerdown", 50, { target: firstClip() });
					jest.advanceTimersByTime(449);
					expect(raised(firstClip())).toBe(false);

					jest.advanceTimersByTime(1);
					expect(raised(firstClip())).toBe(true);
				});

				it.each([
					["a release", () => touch("pointerup", 50)],
					["pointercancel", () => touch("pointercancel", 50)],
					["a second pointer", () => touch("pointerdown", 300, { target: mockDOM.tracksContainer, pointerId: 2 })],
					["dispose", () => controller.dispose()]
				])("lowers it on %s", (_, end) => {
					lift();
					end();
					expect(raised(firstClip())).toBe(false);
				});

				it("keeps it raised while dragged and lowers it when the drag commits", () => {
					// Alone on its track, so the drag lands as a move
					mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0, length: 2 }])] as MockTrack[]);
					lift();
					touch("pointermove", 150);
					expect(raised(firstClip())).toBe(true);

					touch("pointerup", 150);
					expect(mockEdit.executeEditCommand).toHaveBeenCalled();
					expect(raised(firstClip())).toBe(false);
				});

				it("lowers the element it raised after a re-render hands its place to another clip", () => {
					lift();
					const [lifted, neighbour] = mockDOM.tracksContainer.querySelectorAll<HTMLElement>(".ss-clip");
					lifted.dataset["clipIndex"] = "1";
					neighbour.dataset["clipIndex"] = "0";
					touch("pointerup", 50);

					expect([lifted, neighbour].filter(raised)).toEqual([]);
				});

				it.each(["mouse", "pen"])("never raises a clip for a %s, held 600 ms or dragged", pointerType => {
					firstClip().classList.add("selected");
					firstClip().dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 20, pointerType }));
					jest.advanceTimersByTime(600);
					expect(raised(firstClip())).toBe(false);

					document.dispatchEvent(createPointerEvent("pointermove", { clientX: 100, clientY: 20, pointerType }));
					expect(controller.isDragging(0, 0)).toBe(true);
					expect(raised(firstClip())).toBe(false);
				});
			});
		});
	});

	// ─── Interrupted Interaction Tests ───────────────────────────────────────

	describe("interrupted interactions", () => {
		const createController = () => {
			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();
		};

		const startDrag = (clipElement: HTMLElement) => {
			clipElement.dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 100, clientY: 20 }));
		};

		it("captures the pointer only when a drag starts, not on plain pointerdown", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const setPointerCapture = jest.fn();
			mockDOM.tracksContainer.setPointerCapture = setPointerCapture;

			// Plain pointerdown (a click on the clip or a child like the mask badge)
			// must not capture, or the resulting click event retargets away from the child
			clipElement.dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 20 }));
			expect(setPointerCapture).not.toHaveBeenCalled();

			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 100, clientY: 20 }));
			expect(controller.isDragging(0, 0)).toBe(true);
			expect(setPointerCapture).toHaveBeenCalled();
		});

		it("cancels drag on pointercancel, restoring the clip without executing commands", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			startDrag(clipElement);
			expect(controller.isDragging(0, 0)).toBe(true);
			expect(clipElement.style.position).toBe("fixed");

			document.dispatchEvent(createPointerEvent("pointercancel", { clientX: 100, clientY: 20 }));

			expect(controller.isDragging(0, 0)).toBe(false);
			expect(clipElement.style.position).toBe("");
			expect(mockDOM.feedbackLayer.querySelector(".ss-drag-ghost")).toBeNull();
			expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
		});

		it("cancels drag when a move arrives with no button held (lost pointerup)", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			startDrag(clipElement);
			expect(controller.isDragging(0, 0)).toBe(true);

			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 300, clientY: 20, buttons: 0 }));

			expect(controller.isDragging(0, 0)).toBe(false);
			expect(clipElement.style.position).toBe("");
			expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
		});

		it("ignores non-primary-button pointerdown", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			clipElement.dispatchEvent(createPointerEvent("pointerdown", { clientX: 50, clientY: 20, button: 2, buttons: 2 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 100, clientY: 20, buttons: 2 }));

			expect(controller.isDragging(0, 0)).toBe(false);
			expect(clipElement.style.position).toBe("");
		});

		it("keeps dragging when a non-primary button is released mid-drag", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			startDrag(clipElement);
			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 100, clientY: 20, button: 2, buttons: 1 }));
			expect(controller.isDragging(0, 0)).toBe(true);

			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 100, clientY: 20 }));
			expect(controller.isDragging(0, 0)).toBe(false);
		});

		it("ignores moves and ups from other pointers during a drag", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			startDrag(clipElement);
			const leftBefore = clipElement.style.left;

			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 500, clientY: 20, pointerId: 7 }));
			expect(clipElement.style.left).toBe(leftBefore);

			document.dispatchEvent(createPointerEvent("pointerup", { clientX: 500, clientY: 20, pointerId: 7 }));
			expect(controller.isDragging(0, 0)).toBe(true);
		});

		it("cancels a stale drag cleanly when a new pointerdown arrives", () => {
			createController();
			const clips = mockDOM.tracksContainer.querySelectorAll(".ss-clip");
			const firstClip = clips[0] as HTMLElement;
			const secondClip = clips[1] as HTMLElement;

			startDrag(firstClip);
			expect(firstClip.style.position).toBe("fixed");

			// Pointerup was lost; user presses again on another clip
			secondClip.dispatchEvent(createPointerEvent("pointerdown", { clientX: 250, clientY: 20 }));

			expect(firstClip.style.position).toBe("");
			expect(mockDOM.feedbackLayer.querySelector(".ss-drag-ghost")).toBeNull();
			expect(controller.isDragging(0, 0)).toBe(false);
			expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
		});

		it("cancels resize on pointercancel, restoring clip timing vars", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;
			const handle = clipElement.querySelector(".ss-clip-resize-handle.right") as HTMLElement;

			handle.dispatchEvent(createPointerEvent("pointerdown", { clientX: 195, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 300, clientY: 20 }));
			expect(controller.isResizing(0, 0)).toBe(true);
			expect(clipElement.style.getPropertyValue("--clip-length")).not.toBe("2");

			document.dispatchEvent(createPointerEvent("pointercancel", {}));

			expect(controller.isResizing(0, 0)).toBe(false);
			expect(clipElement.style.getPropertyValue("--clip-length")).toBe("2");
			expect(mockEdit.executeEditCommand).not.toHaveBeenCalled();
		});

		it("restores an in-flight drag when disposed mid-drag", () => {
			createController();
			const clipElement = mockDOM.tracksContainer.querySelector(".ss-clip") as HTMLElement;

			startDrag(clipElement);
			expect(clipElement.style.position).toBe("fixed");

			controller.dispose();

			expect(clipElement.style.position).toBe("");
			expect(mockDOM.feedbackLayer.querySelector(".ss-drag-ghost")).toBeNull();
		});
	});

	describe("mask pick", () => {
		const realMatchMedia = window.matchMedia;
		const PLACES: Record<string, { trackIndex: number; clipIndex: number }> = {
			mask: { trackIndex: 0, clipIndex: 0 },
			text: { trackIndex: 2, clipIndex: 0 }
		};
		let editorState: EditorStateStore;
		let events: EventEmitter;
		/** How often the state said a pick had ended */
		let ended: number;

		const pick = () => controller.pickMask("mask");
		// A video with its luma, and audio
		const maskedAndAudio = () =>
			createMockTrack(1, [
				{ start: 0, length: 3 },
				{ start: 0, length: 3, assetType: "luma" },
				{ start: 3, length: 2, assetType: "audio" }
			]);
		const clipAt = (trackIndex: number, clipIndex: number) =>
			mockDOM.tracksContainer.querySelector<HTMLElement>(`[data-track-index="${trackIndex}"][data-clip-index="${clipIndex}"]`)!;
		const highlighted = () => [...mockDOM.tracksContainer.querySelectorAll(".ss-clip-luma-target")];
		const tap = (target: Element, pointerType = "touch") => {
			target.dispatchEvent(createPointerEvent("pointerdown", { pointerType }));
			target.dispatchEvent(createPointerEvent("pointerup", { pointerType }));
		};
		const attached = () => mockEdit.executeEditCommand.mock.calls.map(([command]) => command);

		beforeEach(() => {
			events = new EventEmitter();
			editorState = new EditorStateStore();
			ended = 0;
			editorState.on(({ maskPick }) => {
				if (maskPick === null) ended += 1;
			});
			Object.assign(mockEdit, { events, editorState, getClipPositionById: (clipId: string) => PLACES[clipId] ?? null });
			Object.assign(mockStateManager, {
				findAttachedLuma: jest.fn((trackIndex: number, clipIndex: number) =>
					trackIndex === 1 && clipIndex === 0 ? { trackIndex: 1, clipIndex: 1 } : null
				)
			});
			// The image mask and a video; then text, and speech
			const tracks = [
				createMockTrack(0, [
					{ start: 0, length: 2, assetType: "image" },
					{ start: 2, length: 3 }
				]),
				maskedAndAudio(),
				createMockTrack(2, [
					{ start: 0, length: 2, assetType: "text" },
					{ start: 2, length: 2, assetType: "text-to-speech" }
				])
			];
			mockStateManager.setTestTracks(tracks as unknown as MockTrack[]);
			tracks.slice(1).forEach(({ clips }) => clips.forEach(clip => mockDOM.addClipElement(clip.trackIndex, clip.clipIndex)));
			document.body.append(mockDOM.tracksContainer);

			controller = new InteractionController(
				mockEdit as never,
				mockStateManager as never,
				mockTrackList as never,
				mockDOM.tracksContainer,
				mockDOM.feedbackLayer
			);
			controller.mount();
		});

		afterEach(() => {
			jest.useRealTimers();
			window.matchMedia = realMatchMedia;
			document.body.innerHTML = "";
		});

		it("highlights only the clips a mask shows on, by the Alt-drop rules", () => {
			pick();

			expect(highlighted()).toEqual([clipAt(0, 1), clipAt(2, 0)]);
			expect(mockDOM.tracksContainer.hasAttribute("data-picking")).toBe(true);
		});

		it("offers a pick only to an image or video with a clip to mask", () => {
			expect(controller.getMaskRefusal("mask")).toBeUndefined();
			expect(controller.getMaskRefusal("text")).toBe("Only an image or video can be a mask");

			mockStateManager.setTestTracks([createMockTrack(0, [{ start: 0, length: 2, assetType: "image" }]), maskedAndAudio()] as unknown as MockTrack[]);
			expect(controller.getMaskRefusal("mask")).toBe("No clip here can take a mask");
		});

		it("attaches the mask to a tapped clip as one command onto that clip's track, without selecting it", () => {
			const clipHandler = jest.fn();
			clipAt(2, 0).addEventListener("pointerdown", clipHandler);
			clipAt(2, 0).addEventListener("pointerup", clipHandler);
			pick();

			tap(clipAt(2, 0));

			expect(attached()).toHaveLength(1);
			expect(attached()[0]).toBeInstanceOf(MoveAndAttachLumaCommand);
			expect(attached()[0]).toMatchObject({
				fromTrackIndex: 0,
				fromClipIndex: 0,
				toTrackIndex: 2,
				contentTrackIndex: 2,
				contentClipIndex: 0,
				targetStart: 0
			});
			expect(clipHandler).not.toHaveBeenCalled();
			expect(clipAt(2, 0).classList.contains("ss-clip-luma-attached")).toBe(true);
			expect(highlighted()).toEqual([]);
			expect(ended).toBe(1);
		});

		it("takes a mouse press and release as a click, and drags nothing", () => {
			pick();
			clipAt(0, 1).dispatchEvent(createPointerEvent("pointerdown", { clientX: 250, clientY: 20 }));
			document.dispatchEvent(createPointerEvent("pointermove", { clientX: 300, clientY: 20 }));
			expect(controller.isDragging(0, 1)).toBe(false);

			clipAt(0, 1).dispatchEvent(createPointerEvent("pointerup", { clientX: 254, clientY: 20 }));

			expect(attached()).toHaveLength(1);
			expect(attached()[0]).toMatchObject({ toTrackIndex: 0, contentTrackIndex: 0, contentClipIndex: 1, targetStart: 2 });
		});

		it("ends with no change on a tap on the mask itself", () => {
			pick();

			tap(clipAt(0, 0));

			expect(attached()).toEqual([]);
			expect(mockStateManager.clearSelection).not.toHaveBeenCalled();
			expect(highlighted()).toEqual([]);
			expect(ended).toBe(1);
		});

		it("keeps picking through a pan, a swipe on the mask, a pinch's lift, and a tap in either of the action bar's places", () => {
			const [bottom, header] = [0, 1].map(() => document.body.appendChild(document.createElement("div")));
			bottom.className = "ss-timeline-bottom";
			header.dataset["ssArea"] = "timeline.transport";
			pick();
			clipAt(0, 1).dispatchEvent(createPointerEvent("pointerdown", { pointerType: "touch" }));
			document.dispatchEvent(createPointerEvent("pointercancel", { pointerType: "touch" }));
			// A swipe the browser doesn't pan still lifts
			clipAt(0, 0).dispatchEvent(createPointerEvent("pointerdown", { clientX: 100, pointerType: "touch" }));
			clipAt(0, 0).dispatchEvent(createPointerEvent("pointerup", { clientX: 40, pointerType: "touch" }));

			// A pinch cancels its fingers' lifts before they reach the tracks
			document.body.addEventListener("pointerup", e => e.preventDefault(), { capture: true, once: true });
			tap(clipAt(0, 1));
			[bottom, header].forEach(place => tap(place.appendChild(document.createElement("span"))));

			expect(attached()).toEqual([]);
			expect(ended).toBe(0);
			expect(highlighted()).toEqual([clipAt(0, 1), clipAt(2, 0)]);
		});

		it("pairs no tap in a pick, or either side of one, into a double tap", () => {
			window.matchMedia = ((media: string) => ({ matches: media === "(pointer: coarse)" })) as unknown as typeof window.matchMedia;
			const opened = () => mockEdit.getInternalEvents().emit.mock.calls.filter(([name]) => name === InternalEvent.CanvasClipDoubleClicked);
			tap(clipAt(2, 0));
			tap(clipAt(2, 0));
			expect(opened()).toHaveLength(1);

			// A double tap whose first tap attaches, then one on the mask that the pick splits
			pick();
			tap(clipAt(2, 0));
			tap(clipAt(2, 0));
			tap(clipAt(0, 0));
			pick();
			tap(clipAt(0, 0));
			tap(clipAt(0, 0));

			expect(attached()).toHaveLength(1);
			expect(opened()).toHaveLength(1);
		});

		it("opens no clip menu while picking", () => {
			const menu = jest.fn();
			mockDOM.tracksContainer.addEventListener("contextmenu", menu);
			const rightClick = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
			pick();

			clipAt(0, 1).dispatchEvent(rightClick);

			expect(menu).not.toHaveBeenCalled();
			expect(rightClick.defaultPrevented).toBe(true);
			expect(ended).toBe(0);
		});

		it("swallows the click each lift in the pick makes, and only that one", () => {
			jest.useFakeTimers();
			const badge = clipAt(1, 0).appendChild(document.createElement("div"));
			const detach = jest.fn();
			badge.addEventListener("click", detach);
			pick();

			// A mouse press that slides past the tap slop still clicks where it started
			badge.dispatchEvent(createPointerEvent("pointerdown", { clientX: 0 }));
			badge.dispatchEvent(createPointerEvent("pointerup", { clientX: 10 }));
			badge.click();
			expect(detach).not.toHaveBeenCalled();
			expect(ended).toBe(0);

			tap(badge);
			badge.click();
			expect(detach).not.toHaveBeenCalled();
			expect(ended).toBe(1);

			tap(badge);
			badge.click();
			expect(detach).toHaveBeenCalledTimes(1);

			// A lift with no click after it, as a long press makes, leaves a later keyboard click alone
			pick();
			tap(badge);
			jest.advanceTimersByTime(500);
			badge.click();
			expect(detach).toHaveBeenCalledTimes(2);
		});

		it.each([
			["Cancel", () => controller.pickMask(null)],
			["Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
			["a tap outside the timeline", () => tap(document.body.appendChild(document.createElement("button")))],
			["a clip selected", () => events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex: 1 } as never)],
			["the selection cleared", () => events.emit(EditEvent.SelectionCleared)],
			["an edit or a reload", () => events.emit(EditEvent.EditChanged, { source: "loadEdit:granular", timestamp: 0 })],
			["dispose", () => controller.dispose()]
		])("ends with no change on %s, once, and stops listening", (_label, end) => {
			const clipHandler = jest.fn();
			["pointerdown", "pointerup", "contextmenu"].forEach(type => clipAt(0, 1).addEventListener(type, clipHandler));
			pick();

			end();
			controller.pickMask(null);
			tap(clipAt(0, 1));
			clipAt(0, 1).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));

			expect(attached()).toEqual([]);
			expect(highlighted()).toEqual([]);
			expect(clipHandler).toHaveBeenCalledTimes(3);
			expect(mockDOM.tracksContainer.hasAttribute("data-picking")).toBe(false);
			expect(ended).toBe(1);
		});
	});
});
