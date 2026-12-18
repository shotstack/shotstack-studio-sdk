/**
 * TimelineStateManager Tests
 */

import { EditorStateStore } from "../src/core/editor-state";
import { TimelineStateManager } from "../src/components/timeline/timeline-state";
import { EditEvent, InternalEvent } from "../src/core/events/edit-events";
import { sec } from "../src/core/timing/types";

// Mock EventEmitter with event storage for testing
function createMockEventEmitter() {
	const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
	return {
		on: jest.fn((event: string, callback: (...args: unknown[]) => void) => {
			if (!listeners[event]) listeners[event] = [];
			listeners[event].push(callback);
		}),
		off: jest.fn((event: string, callback: (...args: unknown[]) => void) => {
			if (listeners[event]) {
				const idx = listeners[event].indexOf(callback);
				if (idx >= 0) listeners[event].splice(idx, 1);
			}
		}),
		emit: (event: string, ...args: unknown[]) => {
			if (listeners[event]) {
				listeners[event].forEach(cb => cb(...args));
			}
		},
		getListenerCount: (event: string) => listeners[event]?.length ?? 0
	};
}

// Mock Edit class with minimal required functionality
function createMockEdit(tracks: unknown[][] = [], lumaRelations: Map<string, string> = new Map()) {
	const events = createMockEventEmitter();

	const mockClips = tracks.map((track, trackIdx) =>
		track.map((clip, clipIdx) => ({
			...(clip as object),
			trackIndex: trackIdx,
			clipIndex: clipIdx
		}))
	);

	return {
		events,
		editorState: new EditorStateStore(),
		getInternalEvents: jest.fn(() => events),
		playbackTime: sec(0),
		isPlaying: false,
		totalDuration: sec(10),
		getResolvedEdit: jest.fn(() => ({
			timeline: {
				tracks: mockClips.map(clips => ({
					clips: clips.map(c => ({
						asset: (c as { asset?: unknown }).asset,
						start: (c as { start?: number }).start ?? 0,
						length: (c as { length?: number }).length ?? 5,
						id: (c as { id?: string }).id ?? crypto.randomUUID()
					}))
				}))
			}
		})),
		getEdit: jest.fn(() => ({
			timeline: {
				tracks: mockClips.map(clips => ({
					clips: clips.map(c => ({
						start: (c as { start?: number }).start ?? 0,
						length: (c as { length?: number }).length ?? 5
					}))
				}))
			}
		})),
		isClipSelected: jest.fn(() => false),
		selectClip: jest.fn(),
		clearSelection: jest.fn(),
		getPlayerClip: jest.fn(),
		getLumaClipIdForContent: jest.fn((contentId: string) => {
			const entry = Array.from(lumaRelations.entries()).find(([, cId]) => cId === contentId);
			return entry ? entry[0] : null;
		}),
		getContentClipIdForLuma: jest.fn((lumaId: string) => lumaRelations.get(lumaId) ?? null)
	};
}

describe("TimelineStateManager", () => {
	describe("cache invalidation", () => {
		it("subscribes to Resolved event on construction", () => {
			const edit = createMockEdit();
			const stateManager = new TimelineStateManager(edit as never);

			expect(edit.events.on).toHaveBeenCalledWith(InternalEvent.Resolved, expect.any(Function));
			// Use stateManager to satisfy no-unused-vars
			expect(stateManager).toBeDefined();
		});

		it("invalidates cache when Resolved event fires", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);

			// First call populates cache
			const tracks1 = stateManager.getTracks();
			expect(tracks1.length).toBe(1);

			// Verify cache is being used (same reference)
			const tracks2 = stateManager.getTracks();
			expect(tracks2).toBe(tracks1);

			// Fire Resolved event (this is what commands do after document mutations)
			edit.events.emit(InternalEvent.Resolved, { edit: edit.getResolvedEdit() });

			// Cache should be invalidated - getTracks returns new array
			const tracks3 = stateManager.getTracks();
			expect(tracks3).not.toBe(tracks1);
		});

		it("invalidates cache when selection changes", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const tracks1 = stateManager.getTracks();

			edit.events.emit(EditEvent.ClipSelected);

			const tracks2 = stateManager.getTracks();
			expect(tracks2).not.toBe(tracks1);
		});

		it("invalidates cache when SelectionCleared fires", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const tracks1 = stateManager.getTracks();

			edit.events.emit(EditEvent.SelectionCleared);

			const tracks2 = stateManager.getTracks();
			expect(tracks2).not.toBe(tracks1);
		});

		it("invalidates cache when ClipUpdated fires (single-clip resolve path)", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const tracks1 = stateManager.getTracks();

			edit.events.emit(EditEvent.ClipUpdated);

			const tracks2 = stateManager.getTracks();
			expect(tracks2).not.toBe(tracks1);
		});

		it("invalidates cache when TimelineUpdated fires (timing propagation)", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const tracks1 = stateManager.getTracks();

			edit.events.emit(EditEvent.TimelineUpdated);

			const tracks2 = stateManager.getTracks();
			expect(tracks2).not.toBe(tracks1);
		});

		it.each([EditEvent.ClipGenerationStarted, EditEvent.ClipGenerationCompleted, EditEvent.ClipGenerationFailed])(
			"invalidates cache when %s fires",
			event => {
				const edit = createMockEdit([[{ asset: { type: "image", prompt: "a lighthouse" }, start: 0, length: 5 }]]);
				const stateManager = new TimelineStateManager(edit as never);
				const tracks1 = stateManager.getTracks();

				edit.events.emit(event);

				expect(stateManager.getTracks()).not.toBe(tracks1);
			}
		);

		it("unsubscribes from events on dispose", () => {
			const edit = createMockEdit();
			const stateManager = new TimelineStateManager(edit as never);

			stateManager.dispose();

			expect(edit.events.off).toHaveBeenCalledWith(InternalEvent.Resolved, expect.any(Function));
			expect(edit.events.off).toHaveBeenCalledWith(EditEvent.ClipUpdated, expect.any(Function));
			expect(edit.events.off).toHaveBeenCalledWith(EditEvent.TimelineUpdated, expect.any(Function));
			expect(edit.events.off).toHaveBeenCalledWith(EditEvent.ClipGenerationStarted, expect.any(Function));
			expect(edit.events.off).toHaveBeenCalledWith(EditEvent.ClipGenerationCompleted, expect.any(Function));
			expect(edit.events.off).toHaveBeenCalledWith(EditEvent.ClipGenerationFailed, expect.any(Function));
			expect(edit.events.off).toHaveBeenCalledWith(EditEvent.ClipSelected, expect.any(Function));
			expect(edit.events.off).toHaveBeenCalledWith(EditEvent.SelectionCleared, expect.any(Function));
		});
	});

	describe("pure luma lookup - findAttachedLuma", () => {
		it("returns null when track has no luma clip", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findAttachedLuma(0, 0);

			expect(result).toBeNull();
		});

		it("returns null when luma exists but timing does not match", () => {
			const edit = createMockEdit([
				[
					{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 },
					{ asset: { type: "luma", src: "luma.jpg" }, start: 0, length: 3 } // Different length
				]
			]);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findAttachedLuma(0, 0);

			expect(result).toBeNull();
		});

		it("finds luma with exact timing match on same track", () => {
			const contentId = "content-123";
			const lumaId = "luma-456";
			const lumaRelations = new Map([[lumaId, contentId]]);

			const edit = createMockEdit(
				[
					[
						{ id: contentId, asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 },
						{ id: lumaId, asset: { type: "luma", src: "luma.jpg" }, start: 0, length: 5 } // Same timing
					]
				],
				lumaRelations
			);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findAttachedLuma(0, 0);

			expect(result).toEqual({ trackIndex: 0, clipIndex: 1 });
		});

		it("returns null when querying a luma clip itself", () => {
			const edit = createMockEdit([
				[
					{ asset: { type: "luma", src: "luma.jpg" }, start: 0, length: 5 },
					{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }
				]
			]);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findAttachedLuma(0, 0); // Query the luma clip

			expect(result).toBeNull();
		});

		it("returns null for invalid track index", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findAttachedLuma(99, 0); // Non-existent track

			expect(result).toBeNull();
		});
	});

	describe("pure luma lookup - findContentForLuma", () => {
		it("returns null when track has no content clip", () => {
			const edit = createMockEdit([[{ asset: { type: "luma", src: "luma.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findContentForLuma(0, 0);

			expect(result).toBeNull();
		});

		it("finds content clip with matching timing", () => {
			const contentId = "content-789";
			const lumaId = "luma-012";
			const lumaRelations = new Map([[lumaId, contentId]]);

			const edit = createMockEdit(
				[
					[
						{ id: contentId, asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 },
						{ id: lumaId, asset: { type: "luma", src: "luma.jpg" }, start: 0, length: 5 }
					]
				],
				lumaRelations
			);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findContentForLuma(0, 1); // Query the luma clip

			expect(result).toEqual({ trackIndex: 0, clipIndex: 0 });
		});

		it("returns null when querying a non-luma clip", () => {
			const edit = createMockEdit([
				[
					{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 },
					{ asset: { type: "video", src: "video.mp4" }, start: 5, length: 5 }
				]
			]);

			const stateManager = new TimelineStateManager(edit as never);
			const result = stateManager.findContentForLuma(0, 0); // Query image, not luma

			expect(result).toBeNull();
		});
	});

	describe("hasAttachedLuma", () => {
		it("returns true when content clip has attached luma", () => {
			const contentId = "content-abc";
			const lumaId = "luma-def";
			const lumaRelations = new Map([[lumaId, contentId]]);

			const edit = createMockEdit(
				[
					[
						{ id: contentId, asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 },
						{ id: lumaId, asset: { type: "luma", src: "luma.jpg" }, start: 0, length: 5 }
					]
				],
				lumaRelations
			);

			const stateManager = new TimelineStateManager(edit as never);

			expect(stateManager.hasAttachedLuma(0, 0)).toBe(true);
		});

		it("returns false when content clip has no attached luma", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);

			expect(stateManager.hasAttachedLuma(0, 0)).toBe(false);
		});
	});

	describe("viewport state", () => {
		it("initializes with default viewport values", () => {
			const edit = createMockEdit();
			const stateManager = new TimelineStateManager(edit as never);

			const viewport = stateManager.getViewport();

			expect(viewport.scrollX).toBe(0);
			expect(viewport.scrollY).toBe(0);
			expect(viewport.pixelsPerSecond).toBe(50);
		});

		it("accepts custom initial viewport", () => {
			const edit = createMockEdit();
			const stateManager = new TimelineStateManager(edit as never, { pixelsPerSecond: 100 });

			const viewport = stateManager.getViewport();

			expect(viewport.pixelsPerSecond).toBe(100);
		});

		it("clamps pixelsPerSecond to valid range", () => {
			const edit = createMockEdit();
			const stateManager = new TimelineStateManager(edit as never);

			stateManager.setPixelsPerSecond(5); // Below minimum
			expect(stateManager.getViewport().pixelsPerSecond).toBe(10);

			stateManager.setPixelsPerSecond(500); // Above maximum
			expect(stateManager.getViewport().pixelsPerSecond).toBe(200);
		});
	});

	describe("clip visual state", () => {
		it("returns normal as default visual state", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			const tracks = stateManager.getTracks();

			expect(tracks[0].clips[0].visualState).toBe("normal");
		});

		it("returns selected when clip is selected", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);
			(edit as { isClipSelected: (t: number, c: number) => boolean }).isClipSelected = (t, c) => t === 0 && c === 0;

			const stateManager = new TimelineStateManager(edit as never);
			const tracks = stateManager.getTracks();

			expect(tracks[0].clips[0].visualState).toBe("selected");
		});

		it("returns dragging when interaction query reports dragging", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			stateManager.setInteractionQuery({
				isDragging: (t, c) => t === 0 && c === 0,
				isResizing: () => false
			});

			const tracks = stateManager.getTracks();

			expect(tracks[0].clips[0].visualState).toBe("dragging");
		});

		it("returns resizing when interaction query reports resizing", () => {
			const edit = createMockEdit([[{ asset: { type: "image", src: "test.jpg" }, start: 0, length: 5 }]]);

			const stateManager = new TimelineStateManager(edit as never);
			stateManager.setInteractionQuery({
				isDragging: () => false,
				isResizing: (t, c) => t === 0 && c === 0
			});

			const tracks = stateManager.getTracks();

			expect(tracks[0].clips[0].visualState).toBe("resizing");
		});
	});
});

/**
 * Regression test: Resolved event cache invalidation
 *
 * This test verifies that:
 * 1. Commands call context.resolve() after document mutations
 * 2. TimelineStateManager invalidates cache on InternalEvent.Resolved
 * 3. Next getTracks() returns fresh data with updated asset type
 *
 * The unidirectional flow ensures the timeline always reflects
 * the current resolved state of the document.
 */
describe("Resolved event cache invalidation regression", () => {
	/**
	 * Regression: Single-clip resolve path (resolveClip) does NOT emit InternalEvent.Resolved.
	 * Before the fix, TimelineStateManager only invalidated on Resolved, so getTracks()
	 * returned stale cached data after timing updates via the ClipToolbar.
	 *
	 * The fix added ClipUpdated and TimelineUpdated as additional invalidation triggers.
	 */
	it("getTracks returns fresh data after ClipUpdated (single-clip resolve path)", () => {
		let currentLength = 5;

		const events = createMockEventEmitter();
		const edit = {
			events,
			editorState: new EditorStateStore(),
			getInternalEvents: jest.fn(() => events),
			playbackTime: sec(0),
			isPlaying: false,
			totalDuration: sec(10),
			getResolvedEdit: jest.fn(() => ({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "video", src: "test.mp4" }, start: 0, length: currentLength }]
						}
					]
				}
			})),
			getEdit: jest.fn(() => ({
				timeline: {
					tracks: [{ clips: [{ start: 0, length: currentLength }] }]
				}
			})),
			isClipSelected: jest.fn(() => false),
			selectClip: jest.fn(),
			clearSelection: jest.fn(),
			getPlayerClip: jest.fn()
		};

		const stateManager = new TimelineStateManager(edit as never);

		// Initial: clip length is 5
		const tracks1 = stateManager.getTracks();
		expect(tracks1[0].clips[0].config.length).toBe(5);

		// Simulate single-clip resolve updating the document (no Resolved event)
		currentLength = 8.9;

		// Still cached — stale
		expect(stateManager.getTracks()[0].clips[0].config.length).toBe(5);

		// ClipUpdated fires (UpdateClipTimingCommand emits this)
		events.emit(EditEvent.ClipUpdated, {});

		// Cache invalidated — fresh data
		expect(stateManager.getTracks()[0].clips[0].config.length).toBe(8.9);
	});

	it("getTracks returns fresh data after TimelineUpdated (timing propagation)", () => {
		let currentLength = 5;

		const events = createMockEventEmitter();
		const edit = {
			events,
			editorState: new EditorStateStore(),
			getInternalEvents: jest.fn(() => events),
			playbackTime: sec(0),
			isPlaying: false,
			totalDuration: sec(10),
			getResolvedEdit: jest.fn(() => ({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "video", src: "test.mp4" }, start: 0, length: currentLength }]
						}
					]
				}
			})),
			getEdit: jest.fn(() => ({
				timeline: {
					tracks: [{ clips: [{ start: 0, length: currentLength }] }]
				}
			})),
			isClipSelected: jest.fn(() => false),
			selectClip: jest.fn(),
			clearSelection: jest.fn(),
			getPlayerClip: jest.fn()
		};

		const stateManager = new TimelineStateManager(edit as never);

		// Initial
		const tracks1 = stateManager.getTracks();
		expect(tracks1[0].clips[0].config.length).toBe(5);

		// Simulate timing propagation updating resolved data (no Resolved event)
		currentLength = 12;

		// Still cached
		expect(stateManager.getTracks()[0].clips[0].config.length).toBe(5);

		// TimelineUpdated fires (propagateTimingChanges emits this on internalEvents)
		events.emit(EditEvent.TimelineUpdated, {});

		// Cache invalidated — fresh data
		expect(stateManager.getTracks()[0].clips[0].config.length).toBe(12);
	});

	it("getTracks returns updated asset type after Resolved event fires", () => {
		// Initial state: image clip
		let currentAssetType = "image";

		const events = createMockEventEmitter();
		const edit = {
			events,
			editorState: new EditorStateStore(),
			getInternalEvents: jest.fn(() => events),
			playbackTime: sec(0),
			isPlaying: false,
			totalDuration: sec(10),
			getResolvedEdit: jest.fn(() => ({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: currentAssetType, src: "test.jpg" }, start: 0, length: 5 }]
						}
					]
				}
			})),
			getEdit: jest.fn(() => ({
				timeline: {
					tracks: [{ clips: [{ start: 0, length: 5 }] }]
				}
			})),
			isClipSelected: jest.fn(() => false),
			selectClip: jest.fn(),
			clearSelection: jest.fn(),
			getPlayerClip: jest.fn()
		};

		const stateManager = new TimelineStateManager(edit as never);

		// Verify initial type
		const tracks1 = stateManager.getTracks();
		expect(tracks1[0].clips[0].config.asset?.type).toBe("image");

		// Simulate a command changing the asset type in the document
		currentAssetType = "luma";

		// Without cache invalidation, we'd get stale data
		const tracks2 = stateManager.getTracks();
		expect(tracks2[0].clips[0].config.asset?.type).toBe("image"); // Cached!

		// Fire Resolved event (what commands do after document mutations)
		events.emit(InternalEvent.Resolved, { edit: edit.getResolvedEdit() });

		// Now we should get fresh data
		const tracks3 = stateManager.getTracks();
		expect(tracks3[0].clips[0].config.asset?.type).toBe("luma"); // Updated!
	});
});
