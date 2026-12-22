/**
 * Edit Class Merge Field Tests
 *
 * Tests the merge field system: applyMergeField, removeMergeField, getMergeFieldForProperty,
 * updateMergeFieldValueLive and the merge.remove action.
 *
 * Merge fields enable dynamic content substitution using {{ FIELD_NAME }} templates.
 * The system uses dual storage: originalEdit stores templates, clipConfiguration stores resolved values.
 */

import { Edit } from "@core/edit-session";
import { PlayerType } from "@canvas/players/player";
import { EditEvent } from "@core/events/edit-events";
import type { EventEmitter } from "@core/events/event-emitter";
import { EditSchema, type Clip, type EditConfig, type ResolvedClip } from "@schemas";

import mergeFieldsOf from "./helpers/merge-fields";

// Mock pixi-filters
jest.mock("pixi-filters", () => ({
	AdjustmentFilter: jest.fn().mockImplementation(() => ({})),
	BloomFilter: jest.fn().mockImplementation(() => ({})),
	GlowFilter: jest.fn().mockImplementation(() => ({})),
	OutlineFilter: jest.fn().mockImplementation(() => ({})),
	DropShadowFilter: jest.fn().mockImplementation(() => ({}))
}));

// Mock pixi.js
jest.mock("pixi.js", () => {
	const createMockContainer = (): Record<string, unknown> => {
		const children: unknown[] = [];
		const self = {
			children,
			sortableChildren: true,
			parent: null as unknown,
			label: null as string | null,
			zIndex: 0,
			visible: true,
			destroyed: false,
			addChild: jest.fn((child: { parent?: unknown }) => {
				children.push(child);
				if (typeof child === "object" && child !== null) {
					// eslint-disable-next-line no-param-reassign -- Intentional mock of Pixi.js Container behavior
					child.parent = self;
				}
				return child;
			}),
			removeChild: jest.fn((child: unknown) => {
				const idx = children.indexOf(child);
				if (idx !== -1) children.splice(idx, 1);
				return child;
			}),
			removeChildAt: jest.fn(),
			getChildByLabel: jest.fn(() => null),
			getChildIndex: jest.fn(() => 0),
			destroy: jest.fn(() => {
				self.destroyed = true;
			}),
			setMask: jest.fn()
		};
		return self;
	};

	const createMockGraphics = (): Record<string, unknown> => ({
		fillStyle: {},
		rect: jest.fn().mockReturnThis(),
		fill: jest.fn().mockReturnThis(),
		clear: jest.fn().mockReturnThis(),
		stroke: jest.fn().mockReturnThis(),
		strokeStyle: {},
		destroy: jest.fn()
	});

	return {
		// eslint-disable-next-line global-require, @typescript-eslint/no-require-imports
		...require("./helpers/pixi-mock-filters").pixiFilterStubs,
		Container: jest.fn().mockImplementation(createMockContainer),
		Graphics: jest.fn().mockImplementation(createMockGraphics),
		Sprite: jest.fn().mockImplementation(() => ({
			texture: {},
			width: 100,
			height: 100,
			parent: null,
			anchor: { set: jest.fn() },
			scale: { set: jest.fn() },
			position: { set: jest.fn() },
			destroy: jest.fn()
		})),
		Texture: { from: jest.fn() },
		Assets: { load: jest.fn().mockResolvedValue({}), unload: jest.fn(), cache: { has: jest.fn().mockReturnValue(false) } },
		ColorMatrixFilter: jest.fn(() => ({ negative: jest.fn() })),
		Rectangle: jest.fn()
	};
});

// Mock AssetLoader
jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockResolvedValue({}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		loadTracker: { on: jest.fn(), off: jest.fn() }
	}))
}));

// Mock LumaMaskController
jest.mock("@core/luma-mask-controller", () => ({
	LumaMaskController: jest.fn().mockImplementation(() => ({
		initialize: jest.fn(),
		update: jest.fn(),
		dispose: jest.fn(),
		cleanupForPlayer: jest.fn(),
		getActiveMaskCount: jest.fn().mockReturnValue(0)
	}))
}));

// Mock AlignmentGuides
jest.mock("@canvas/system/alignment-guides", () => ({
	AlignmentGuides: jest.fn().mockImplementation(() => ({
		drawCanvasGuide: jest.fn(),
		drawClipGuide: jest.fn(),
		clear: jest.fn()
	}))
}));

// Create mock container for players
const createMockPlayerContainer = () => {
	const children: unknown[] = [];
	return {
		children,
		parent: null,
		visible: true,
		zIndex: 0,
		addChild: jest.fn((child: unknown) => {
			children.push(child);
			return child;
		}),
		removeChild: jest.fn(),
		destroy: jest.fn(),
		setMask: jest.fn()
	};
};

// Mock player factory - create functional mock players
const createMockPlayer = (edit: Edit, config: ResolvedClip, type: PlayerType) => {
	const container = createMockPlayerContainer();
	const contentContainer = createMockPlayerContainer();

	const startMs = typeof config.start === "number" ? config.start * 1000 : 0;
	const lengthMs = typeof config.length === "number" ? config.length * 1000 : 3000;

	let resolvedTiming = { start: startMs, length: lengthMs };

	// Mock player object - clipId will be set by reconciler after creation
	const mockPlayer: Record<string, unknown> = {
		clipConfiguration: config,
		clipId: null as string | null,
		layer: 0,
		playerType: type,
		shouldDispose: false,
		getContainer: () => container,
		getContentContainer: () => contentContainer,
		getStart: () => resolvedTiming.start,
		getLength: () => resolvedTiming.length,
		getEnd: () => resolvedTiming.start + resolvedTiming.length,
		getSize: () => ({ width: 1920, height: 1080 }),
		// Read timing intent from document (matches real Player behavior)
		getTimingIntent: () => {
			const clipId = mockPlayer["clipId"] as string | null;
			if (clipId) {
				const docClip = edit.getDocumentClipById(clipId);
				if (docClip) {
					return {
						start: docClip.start,
						length: docClip.length
					};
				}
			}
			// Fallback: use resolved values from clipConfiguration
			return {
				start: config.start,
				length: config.length
			};
		},
		getResolvedTiming: () => ({ ...resolvedTiming }),
		setResolvedTiming: jest.fn((timing: { start: number; length: number }) => {
			resolvedTiming = { ...timing };
		}),
		load: jest.fn().mockResolvedValue(undefined),
		draw: jest.fn(),
		update: jest.fn(),
		reconfigureAfterRestore: jest.fn(),
		reloadAsset: jest.fn().mockResolvedValue(undefined),
		dispose: jest.fn(),
		isActive: () => true,
		// Export - placeholder restoration now handled by document.toJSON()
		getExportableClip: () => {
			const exported = structuredClone(mockPlayer["clipConfiguration"]) as Record<string, unknown>;
			// Apply timing intent from document (matches real Player behavior)
			const intent = (mockPlayer["getTimingIntent"] as () => { start: unknown; length: unknown })();
			exported["start"] = intent.start;
			exported["length"] = intent.length;
			return exported as ResolvedClip;
		}
	};

	return mockPlayer;
};

// Mock all player types
jest.mock("@canvas/players/video-player", () => ({
	VideoPlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Video))
}));

jest.mock("@canvas/players/image-player", () => ({
	ImagePlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Image))
}));

jest.mock("@canvas/players/text-player", () => ({
	TextPlayer: Object.assign(
		jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Text)),
		{ resetFontCache: jest.fn() }
	)
}));

jest.mock("@canvas/players/audio-player", () => ({
	AudioPlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Audio))
}));

jest.mock("@canvas/players/luma-player", () => ({
	LumaPlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Luma))
}));

jest.mock("@canvas/players/shape-player", () => ({
	ShapePlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Shape))
}));

jest.mock("@canvas/players/html-player", () => ({
	HtmlPlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Html))
}));

jest.mock("@canvas/players/rich-text-player", () => ({
	RichTextPlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.RichText))
}));

jest.mock("@canvas/players/caption-player", () => ({
	CaptionPlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Caption))
}));

/**
 * Helper to access private Edit state for testing.
 */
function getEditState(edit: Edit): {
	tracks: unknown[][];
	commandHistory: unknown[];
	commandIndex: number;
} {
	const anyEdit = edit as unknown as {
		tracks: unknown[][];
		commandHistory: unknown[];
		commandIndex: number;
	};
	return {
		tracks: anyEdit.tracks,
		commandHistory: anyEdit.commandHistory,
		commandIndex: anyEdit.commandIndex
	};
}

/**
 * Helper to resolve clipId from track/clip indices, throwing if not found.
 */
function getClipIdOrFail(edit: Edit, trackIdx: number, clipIdx: number): string {
	const clipId = edit.getClipId(trackIdx, clipIdx);
	if (!clipId) throw new Error(`No clipId found at track ${trackIdx}, clip ${clipIdx}`);
	return clipId;
}

/**
 * Create a simple image clip config for testing.
 */
function createImageClip(start: number, length: number, src: string = "https://example.com/image.jpg"): Clip {
	return {
		asset: { type: "image", src },
		start,
		length,
		fit: "crop"
	};
}

/**
 * Create a text clip config for testing.
 */
function createTextClip(start: number, length: number, text: string = "Hello World"): Clip {
	return {
		asset: { type: "text", text },
		start,
		length,
		fit: "none"
	};
}

describe("Edit Merge Fields", () => {
	let edit: Edit;
	let events: EventEmitter;
	let emitSpy: jest.SpyInstance;

	beforeEach(async () => {
		const minimalClip = { asset: { type: "image" as const, src: "https://example.com/image.jpg" }, start: 0, length: 1 };
		edit = new Edit({
			timeline: { tracks: [{ clips: [minimalClip] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();

		// Initialize originalEdit with tracks so merge field templates can be stored
		// When addClip is called, it syncs to originalEdit.timeline.tracks[trackIdx]
		// We pre-create track objects with minimal clips so the sync will work
		await edit.loadEdit({
			timeline: {
				tracks: [
					{ clips: [minimalClip] }, // Track 0
					{ clips: [minimalClip] } // Track 1
				]
			},
			output: {
				size: { width: 1920, height: 1080 },
				format: "mp4"
			}
		});

		events = edit.getInternalEvents();
		emitSpy = jest.spyOn(events, "emit");
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	describe("applyMergeField()", () => {
		it("resolves a command outcome, and removeMergeField resolves noop when no field exists", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);
			const clipId = getClipIdOrFail(edit, 0, 0);

			// No merge field on the property yet — removal reports it did nothing
			expect(await edit.removeMergeField(clipId, "asset.src", "restore")).toEqual({
				status: "noop",
				message: "No merge field on this property"
			});

			const applied = await edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://cdn.example.com/new.jpg");
			expect(applied.status).toBe("success");
		});

		it("stores {{ FIELD }} template in document bindings", async () => {
			// Add a clip first
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			// Apply merge field
			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://cdn.example.com/new.jpg");

			// Check document has binding with template
			const document = edit.getDocument();
			const binding = document?.getClipBinding(clipId, "asset.src");
			expect(binding?.placeholder).toBe("{{ MEDIA_URL }}");
			expect(binding?.resolvedValue).toBe("https://cdn.example.com/new.jpg");
		});

		it("updates clipConfiguration with resolved value", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://cdn.example.com/new.jpg");

			// Check player's clipConfiguration has resolved value
			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://cdn.example.com/new.jpg");
		});

		it("handles asset.src path", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "IMAGE_SRC", "https://example.com/image.png");

			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/image.png");
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("IMAGE_SRC");
		});

		it("handles asset.text path", async () => {
			const clip = createTextClip(0, 3, "Original text");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.text", "HEADLINE", "New headline text");

			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("text", "New headline text");
			expect(edit.getMergeFieldForProperty(clipId, "asset.text")).toBe("HEADLINE");
		});

		it("keeps a numeric text value a string on live update (does not coerce to number)", async () => {
			const clip = createTextClip(0, 3, "4");
			await edit.addClip(0, clip);
			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.text", "BEDROOMS", "4");

			edit.updateMergeFieldValueLive("BEDROOMS", "3");

			const { text } = edit.getPlayerClip(0, 0)?.clipConfiguration.asset as { text: unknown };
			expect(text).toBe("3");
			expect(typeof text).toBe("string"); // not the number 3 — rich-text can't render a non-string
		});

		it("is undoable - restores previous value", async () => {
			const originalSrc = "https://example.com/original.jpg";
			const clip = createImageClip(0, 3, originalSrc);
			await edit.addClip(0, clip);

			// Apply merge field
			const clipId = getClipIdOrFail(edit, 0, 1);
			edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://cdn.example.com/new.jpg");

			// Undo
			await edit.undo();
			await Promise.resolve(); // Flush async operations

			// Check restored value
			const player = edit.getPlayerClip(0, 1);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", originalSrc);
		});

		it("registers field in merge field service", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "NEW_FIELD", "https://example.com/value.jpg");

			const field = mergeFieldsOf(edit).get("NEW_FIELD");
			expect(field).toBeDefined();
			expect(field?.defaultValue).toBe("https://example.com/value.jpg");
		});

		it("emits mergefield:changed event when applying a merge field", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);
			emitSpy.mockClear();

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://example.com/new.jpg");
			// Flush microtask queue - command.execute() is async
			await Promise.resolve();

			expect(emitSpy).toHaveBeenCalledWith(
				"mergefield:changed",
				expect.objectContaining({
					fields: expect.any(Array)
				})
			);
		});

		it("replaces existing merge field on same property", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Apply first merge field
			await edit.applyMergeField(clipId, "asset.src", "FIELD_A", "https://a.example.com/a.jpg");
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("FIELD_A");

			// Apply second merge field to same property
			await edit.applyMergeField(clipId, "asset.src", "FIELD_B", "https://b.example.com/b.jpg");
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("FIELD_B");
		});

		it("calls reloadAsset for src field changes", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const player = edit.getPlayerClip(0, 0);
			const reloadSpy = jest.spyOn(player!, "reloadAsset");

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://example.com/new.jpg");

			expect(reloadSpy).toHaveBeenCalled();
		});

		it("is no-op for non-existent clipId", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const { commandIndex: beforeIndex } = getEditState(edit);

			// Try to apply to non-existent clip
			edit.applyMergeField("nonexistent-clip-id", "asset.src", "FIELD", "value");

			const { commandIndex: afterIndex } = getEditState(edit);
			// Command should not have been added
			expect(afterIndex).toBe(beforeIndex);
		});
	});

	describe("removeMergeField()", () => {
		it("removes binding from player", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Apply merge field first
			await edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://example.com/new.jpg");

			// Remove merge field
			await edit.removeMergeField(clipId, "asset.src", "https://example.com/restored.jpg");

			// Check binding was removed from document
			const document = edit.getDocument();
			const binding = document?.getClipBinding(clipId, "asset.src");
			expect(binding).toBeUndefined();
		});

		it("sets restoreValue in clipConfiguration", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://example.com/new.jpg");
			await edit.removeMergeField(clipId, "asset.src", "https://example.com/restored.jpg");

			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/restored.jpg");
		});

		it("removes field from registry", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "asset.src", "REMOVE_ME", "https://example.com/value.jpg");
			expect(mergeFieldsOf(edit).get("REMOVE_ME")).toBeDefined();

			await edit.removeMergeField(clipId, "asset.src", "https://example.com/restored.jpg");
			expect(mergeFieldsOf(edit).get("REMOVE_ME")).toBeUndefined();
		});

		it("keeps a field another clip still uses, and undo leaves its value alone", async () => {
			await edit.addClip(0, createImageClip(0, 3));
			await edit.addClip(0, createImageClip(3, 3));
			const first = getClipIdOrFail(edit, 0, 0);
			const second = getClipIdOrFail(edit, 0, 1);
			await edit.applyMergeField(first, "asset.src", "SHARED", "https://example.com/shared.jpg");
			await edit.applyMergeField(second, "asset.src", "SHARED", "https://example.com/shared.jpg");

			await edit.removeMergeField(first, "asset.src", "https://example.com/restored.jpg");
			const kept = [mergeFieldsOf(edit).get("SHARED")?.defaultValue, edit.getResolvedClipById(second)?.asset];
			await edit.undo();

			expect([kept, mergeFieldsOf(edit).get("SHARED")?.defaultValue, edit.getMergeFieldForProperty(first, "asset.src")]).toEqual([
				["https://example.com/shared.jpg", expect.objectContaining({ src: "https://example.com/shared.jpg" })],
				"https://example.com/shared.jpg",
				"SHARED"
			]);
		});

		it("is undoable - re-applies field", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "asset.src", "UNDO_TEST", "https://example.com/merged.jpg");
			await edit.removeMergeField(clipId, "asset.src", "https://example.com/original.jpg");

			// Undo the remove
			await edit.undo();
			await Promise.resolve();

			// Binding should be back in document
			const document = edit.getDocument();
			const binding = document?.getClipBinding(clipId, "asset.src");
			expect(binding?.placeholder).toBe("{{ UNDO_TEST }}");
		});

		it("is no-op when no merge field exists", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			const { commandIndex: beforeIndex } = getEditState(edit);

			// Try to remove non-existent merge field
			edit.removeMergeField(clipId, "asset.src", "https://example.com/restored.jpg");

			const { commandIndex: afterIndex } = getEditState(edit);
			// No command should have been added
			expect(afterIndex).toBe(beforeIndex);
		});

		it("emits mergefield:changed event on undo", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "MEDIA_URL", "https://example.com/new.jpg");
			emitSpy.mockClear();

			await edit.undo();
			await Promise.resolve();

			expect(emitSpy).toHaveBeenCalledWith(
				"mergefield:changed",
				expect.objectContaining({
					fields: expect.any(Array)
				})
			);
		});
	});

	describe("getMergeFieldForProperty()", () => {
		it("returns field name when merge field applied", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "IMAGE_URL", "https://example.com/image.jpg");

			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("IMAGE_URL");
		});

		it("returns null when no merge field", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBeNull();
		});

		it("returns null for non-existent clipId", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			expect(edit.getMergeFieldForProperty("nonexistent-clip-id", "asset.src")).toBeNull();
		});

		it("returns null for non-merge-field properties", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			// start is not a merge field, so should return null
			expect(edit.getMergeFieldForProperty(clipId, "start")).toBeNull();
		});
	});

	describe("updateMergeFieldValueLive()", () => {
		it("emits TimelineUpdated without cloning the edit", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "LIVE_UPDATE", "https://example.com/initial.jpg");
			const copy = jest.spyOn(edit.getDocument()!, "toJSON");
			let payload: { current: unknown } | undefined;
			edit.events.on(EditEvent.TimelineUpdated, event => {
				payload = event;
			});

			edit.updateMergeFieldValueLive("LIVE_UPDATE", "https://example.com/updated.jpg");

			expect(copy).not.toHaveBeenCalled();
			expect(payload?.current).toHaveProperty("timeline");
			expect(copy).toHaveBeenCalledTimes(1);
		});

		it("updates field defaultValue in registry", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "LIVE_UPDATE", "https://example.com/initial.jpg");

			edit.updateMergeFieldValueLive("LIVE_UPDATE", "https://example.com/updated.jpg");

			const field = mergeFieldsOf(edit).get("LIVE_UPDATE");
			expect(field?.defaultValue).toBe("https://example.com/updated.jpg");
		});

		it("updates clipConfiguration with new value", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "LIVE_UPDATE", "https://example.com/initial.jpg");

			edit.updateMergeFieldValueLive("LIVE_UPDATE", "https://example.com/updated.jpg");

			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/updated.jpg");
		});

		it("does NOT create undo entry (command history unchanged)", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			edit.applyMergeField(clipId, "asset.src", "NO_UNDO", "https://example.com/initial.jpg");

			const { commandIndex: beforeIndex } = getEditState(edit);

			edit.updateMergeFieldValueLive("NO_UNDO", "https://example.com/updated.jpg");

			const { commandIndex: afterIndex } = getEditState(edit);
			expect(afterIndex).toBe(beforeIndex);
		});

		it("is no-op for non-existent field", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const player = edit.getPlayerClip(0, 0);
			const originalSrc = (player?.clipConfiguration.asset as { src: string }).src;

			edit.updateMergeFieldValueLive("NONEXISTENT", "https://example.com/new.jpg");

			// Original value should be unchanged
			expect(player?.clipConfiguration.asset).toHaveProperty("src", originalSrc);
		});

		it("updates all clips using the same field", async () => {
			// Add two clips
			const clip1 = createImageClip(0, 3);
			const clip2 = createImageClip(3, 3);
			await edit.addClip(0, clip1);
			await edit.addClip(0, clip2);

			const clipId0 = getClipIdOrFail(edit, 0, 0);
			const clipId1 = getClipIdOrFail(edit, 0, 1);

			// Apply same merge field to both
			await edit.applyMergeField(clipId0, "asset.src", "SHARED_FIELD", "https://example.com/initial.jpg");
			await edit.applyMergeField(clipId1, "asset.src", "SHARED_FIELD", "https://example.com/initial.jpg");

			// Update the field value
			await edit.updateMergeFieldValueLive("SHARED_FIELD", "https://example.com/updated.jpg");

			// Both clips should be updated
			const player1 = edit.getPlayerClip(0, 0);
			const player2 = edit.getPlayerClip(0, 1);
			expect(player1?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/updated.jpg");
			expect(player2?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/updated.jpg");
		});

		it("preserves merge field placeholder in template when updating value (regression)", async () => {
			// Bug: Changing placeholder value in merge field overview was removing {{ FIELD }}
			// from the text asset and replacing it with the placeholder value.
			// Expected: {{ FIELD }} stays in template/export, canvas shows new resolved value.
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "text", text: "Hello {{ NAME }}" }, start: 0, length: 3, fit: "none" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "NAME", replace: "World" }]
			});

			const player = edit.getPlayerClip(0, 0);
			const document = edit.getDocument();
			const clipId = player?.clipId;

			// Before update: verify initial state
			expect((player?.clipConfiguration.asset as { text?: string }).text).toBe("Hello World");
			const bindingBefore = clipId ? document?.getClipBinding(clipId, "asset.text") : undefined;
			expect(bindingBefore?.placeholder).toBe("Hello {{ NAME }}");

			// Update the merge field value (simulates changing placeholder in merge field overview)
			edit.updateMergeFieldValueLive("NAME", "Universe");

			// After update:
			// 1. clipConfiguration should have the new RESOLVED value (for canvas rendering)
			expect((player?.clipConfiguration.asset as { text?: string }).text).toBe("Hello Universe");

			// 2. Binding placeholder should still contain {{ NAME }} (for toolbar display)
			const bindingAfter = clipId ? document?.getClipBinding(clipId, "asset.text") : undefined;
			expect(bindingAfter?.placeholder).toBe("Hello {{ NAME }}");

			// 3. Export should still contain {{ NAME }} (for template output)
			const exported = document?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect((exportedClip?.asset as { text?: string }).text).toBe("Hello {{ NAME }}");
		});

		it("resolves clip-level numeric properties as numbers, not strings (regression)", async () => {
			// Bug: updateMergeFieldValueLive for opacity/scale wrote a string "0.7" to the document
			// clip because type coercion compared against the placeholder string "{{ OPACITY }}".
			// The resolver then passed "0.7" through unchanged (not a template), and the player's
			// configureKeyframes did typeof config.opacity === "number" → false → fell back to 1.
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "image", src: "https://example.com/img.jpg" },
									start: 0,
									length: 3,
									fit: "crop",
									opacity: "{{ OPACITY }}" as unknown as number
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "OPACITY", replace: 0.5 }]
			});

			const player = edit.getPlayerClip(0, 0);
			// Before: resolved correctly from template
			expect(player?.clipConfiguration.opacity).toBe(0.5);

			// Change value via variables list
			edit.updateMergeFieldValueLive("OPACITY", "0.7");

			// After: must be the NUMBER 0.7, not the string "0.7"
			const resolved = edit.getResolvedClip(0, 0);
			expect(resolved?.opacity).toBe(0.7);
			expect(typeof resolved?.opacity).toBe("number");
		});
	});

	describe("merge.remove", () => {
		it("removes field from registry", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "asset.src", "DELETE_ME", "https://example.com/value.jpg");
			expect(mergeFieldsOf(edit).get("DELETE_ME")).toBeDefined();

			await edit.actions.run("merge.remove", { find: "DELETE_ME" });
			expect(mergeFieldsOf(edit).get("DELETE_ME")).toBeUndefined();
		});

		it("does not emit mergefield:removed and does emit mergefield:changed", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);
			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "asset.src", "DELETE_EVENT_CONTRACT", "https://example.com/value.jpg");
			emitSpy.mockClear();

			await edit.actions.run("merge.remove", { find: "DELETE_EVENT_CONTRACT" });

			expect(emitSpy).not.toHaveBeenCalledWith("mergefield:removed", expect.anything());
			expect(emitSpy).toHaveBeenCalledWith(
				"mergefield:changed",
				expect.objectContaining({
					fields: expect.any(Array)
				})
			);
		});

		it("emits mergefield:changed once when removing a registry-only field", async () => {
			mergeFieldsOf(edit).register({ name: "REGISTRY_ONLY", defaultValue: "value" });
			emitSpy.mockClear();

			await edit.actions.run("merge.remove", { find: "REGISTRY_ONLY" });

			const changedCalls = emitSpy.mock.calls.filter(([eventName]) => eventName === "mergefield:changed");
			expect(changedCalls).toHaveLength(1);
			expect(emitSpy).not.toHaveBeenCalledWith("mergefield:removed", expect.anything());
		});

		it("restores defaultValue to affected clips", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "asset.src", "RESTORE_TEST", "https://example.com/merged.jpg");

			await edit.actions.run("merge.remove", { find: "RESTORE_TEST" });

			// The clip should have the default value restored
			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/merged.jpg");

			// Merge field should be removed from property
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBeNull();
		});

		it("removes field from all clips using it", async () => {
			// Add two clips
			const clip1 = createImageClip(0, 3);
			const clip2 = createImageClip(3, 3);
			await edit.addClip(0, clip1);
			await edit.addClip(0, clip2);

			const clipId0 = getClipIdOrFail(edit, 0, 0);
			const clipId1 = getClipIdOrFail(edit, 0, 1);

			// Apply same merge field to both
			await edit.applyMergeField(clipId0, "asset.src", "SHARED", "https://example.com/shared.jpg");
			await edit.applyMergeField(clipId1, "asset.src", "SHARED", "https://example.com/shared.jpg");

			// Delete globally
			await edit.actions.run("merge.remove", { find: "SHARED" });

			// Both should have merge field removed
			expect(edit.getMergeFieldForProperty(clipId0, "asset.src")).toBeNull();
			expect(edit.getMergeFieldForProperty(clipId1, "asset.src")).toBeNull();
		});

		it("removes binding after updateMergeFieldValueLive (regression)", async () => {
			// Bug: After updateMergeFieldValueLive wrote resolved values into the document clip,
			// merge.remove still needs to find and remove the binding from each clip.
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 10 }]
			});

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Verify field is bound
			expect(edit.getMergeFieldForProperty(clipId, "start")).toBe("START");

			// Update the value live (this writes resolved value into document clip)
			edit.updateMergeFieldValueLive("START", "5");

			// Delete globally — should still find and remove the binding
			await edit.actions.run("merge.remove", { find: "START" });

			// Field should be gone from both registry and clip binding
			expect(mergeFieldsOf(edit).get("START")).toBeUndefined();
			expect(edit.getMergeFieldForProperty(clipId, "start")).toBeNull();

			// Document clip should have the restore value, not a placeholder
			const document = edit.getDocument();
			const binding = document?.getClipBinding(clipId, "start");
			expect(binding).toBeUndefined();
		});

		it("is no-op for non-existent field", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const { commandIndex: beforeIndex } = getEditState(edit);

			await edit.actions.run("merge.remove", { find: "NONEXISTENT" });

			const { commandIndex: afterIndex } = getEditState(edit);
			// No commands added for non-existent field
			expect(afterIndex).toBe(beforeIndex);
		});
	});

	describe("MergeFieldService integration", () => {
		it("createTemplate formats {{ FIELD }} correctly", async () => {
			const template = mergeFieldsOf(edit).createTemplate("MY_FIELD");
			expect(template).toBe("{{ MY_FIELD }}");
		});

		it("extractFieldName parses template string", async () => {
			expect(mergeFieldsOf(edit).extractFieldName("{{ MY_FIELD }}")).toBe("MY_FIELD");
			expect(mergeFieldsOf(edit).extractFieldName("{{MY_FIELD}}")).toBe("MY_FIELD");
			expect(mergeFieldsOf(edit).extractFieldName("{{  MY_FIELD  }}")).toBe("MY_FIELD");
			expect(mergeFieldsOf(edit).extractFieldName("no field here")).toBeNull();
		});

		it("isMergeFieldTemplate detects template strings", async () => {
			expect(mergeFieldsOf(edit).isMergeFieldTemplate("{{ FIELD }}")).toBe(true);
			expect(mergeFieldsOf(edit).isMergeFieldTemplate("{{FIELD}}")).toBe(true);
			expect(mergeFieldsOf(edit).isMergeFieldTemplate("no template")).toBe(false);
			expect(mergeFieldsOf(edit).isMergeFieldTemplate("")).toBe(false);
		});

		it("resolve substitutes field values in strings", async () => {
			mergeFieldsOf(edit).register({ name: "NAME", defaultValue: "John" });
			mergeFieldsOf(edit).register({ name: "GREETING", defaultValue: "Hello" });

			const result = mergeFieldsOf(edit).resolve("{{ GREETING }}, {{ NAME }}!");
			expect(result).toBe("Hello, John!");
		});

		it("toSerializedArray exports in Shotstack format", async () => {
			mergeFieldsOf(edit).register({ name: "FIELD_A", defaultValue: "value_a" });
			mergeFieldsOf(edit).register({ name: "FIELD_B", defaultValue: "value_b" });

			const serialized = mergeFieldsOf(edit).toSerializedArray();
			expect(serialized).toContainEqual({ find: "FIELD_A", replace: "value_a" });
			expect(serialized).toContainEqual({ find: "FIELD_B", replace: "value_b" });
		});
	});

	describe("text asset merge field display", () => {
		it("player binding stores placeholder for text asset display", async () => {
			// Load edit with text merge field - this tests the scenario where
			// a text toolbar needs to show {{ TITLE }} instead of resolved value
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "text", text: "{{ TITLE }}" }, start: 0, length: 3, fit: "none" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "TITLE", replace: "Resolved Title" }]
			});

			const player = edit.getPlayerClip(0, 0);
			const document = edit.getDocument();
			const clipId = player?.clipId;

			// Resolved value in clipConfiguration (for rendering)
			expect((player?.clipConfiguration.asset as { text?: string }).text).toBe("Resolved Title");

			// Placeholder accessible via document binding (for UI display)
			const binding = clipId ? document?.getClipBinding(clipId, "asset.text") : undefined;
			expect(binding?.placeholder).toBe("{{ TITLE }}");
			expect(binding?.resolvedValue).toBe("Resolved Title");
		});

		it("editing text with merge fields resolves them for canvas rendering", async () => {
			// Load edit with merge field
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "text", text: "{{ TITLE }}" }, start: 0, length: 3, fit: "none" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "TITLE", replace: "Hello World" }]
			});

			const player = edit.getPlayerClip(0, 0);
			const document = edit.getDocument();
			const clipId = player?.clipId;

			// Simulate text edit in toolbar: user types "{{ TITLE }} extra text"
			const rawText = "{{ TITLE }} extra text";
			const resolvedText = mergeFieldsOf(edit).resolve(rawText); // "Hello World extra text"

			// Update document binding (what toolbar should do)
			if (clipId && document) {
				document.setClipBinding(clipId, "asset.text", {
					placeholder: rawText,
					resolvedValue: resolvedText
				});
			}

			// Update clip with resolved text (what toolbar should do)
			edit.updateClip(0, 0, { asset: { type: "text", text: resolvedText } });

			// Canvas should show resolved value
			expect((player?.clipConfiguration.asset as { text?: string }).text).toBe("Hello World extra text");

			// Export via toJSON should restore placeholder
			const exported = document?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect((exportedClip?.asset as { text?: string }).text).toBe("{{ TITLE }} extra text");
		});

		it("removing merge fields from text removes the binding", async () => {
			// Load edit with merge field
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "text", text: "{{ TITLE }}" }, start: 0, length: 3, fit: "none" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "TITLE", replace: "Hello World" }]
			});

			const player = edit.getPlayerClip(0, 0);
			const document = edit.getDocument();
			const clipId = player?.clipId;

			// Initially has binding
			expect(clipId && document?.getClipBinding(clipId, "asset.text")).toBeDefined();

			// Simulate text edit removing merge field: user types plain text
			const plainText = "Just plain text";

			// Remove binding via document (what toolbar should do when no merge field)
			if (clipId) {
				document?.removeClipBinding(clipId, "asset.text");
			}

			// Update clip with plain text
			edit.updateClip(0, 0, { asset: { type: "text", text: plainText } });

			// No binding should exist
			expect(clipId && document?.getClipBinding(clipId, "asset.text")).toBeUndefined();

			// Export via toJSON should show plain text (since document was also updated with plain text)
			const exported = document?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect((exportedClip?.asset as { text?: string }).text).toBe("Just plain text");
		});
	});

	describe("media asset merge field display", () => {
		it("image source with merge field preserves placeholder for export", async () => {
			// Load edit with image merge field
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "{{ IMAGE_URL }}" }, start: 0, length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "IMAGE_URL", replace: "https://cdn.example.com/image.jpg" }]
			});

			const player = edit.getPlayerClip(0, 0);
			const document = edit.getDocument();
			const clipId = player?.clipId;

			// Resolved value in clipConfiguration (for rendering)
			expect((player?.clipConfiguration.asset as { src?: string }).src).toBe("https://cdn.example.com/image.jpg");

			// Binding stored in document for export
			const binding = clipId ? document?.getClipBinding(clipId, "asset.src") : undefined;
			expect(binding?.placeholder).toBe("{{ IMAGE_URL }}");
			expect(binding?.resolvedValue).toBe("https://cdn.example.com/image.jpg");

			// Export via toJSON restores placeholder
			const exported = document?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect((exportedClip?.asset as { src?: string }).src).toBe("{{ IMAGE_URL }}");
		});

		it("video source with merge field preserves placeholder for export", async () => {
			// Load edit with video merge field
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "video", src: "{{ VIDEO_URL }}", transcode: false }, start: 0, length: 5, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "VIDEO_URL", replace: "https://cdn.example.com/video.mp4" }]
			});

			const player = edit.getPlayerClip(0, 0);
			const document = edit.getDocument();
			const clipId = player?.clipId;

			// Resolved value in clipConfiguration (for rendering)
			expect((player?.clipConfiguration.asset as { src?: string }).src).toBe("https://cdn.example.com/video.mp4");

			// Binding stored in document (source of truth) for export
			const binding = clipId ? document?.getClipBinding(clipId, "asset.src") : undefined;
			expect(binding?.placeholder).toBe("{{ VIDEO_URL }}");

			// Export via toJSON restores placeholder
			const exported = document?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect((exportedClip?.asset as { src?: string }).src).toBe("{{ VIDEO_URL }}");
		});

		it("changing source to different URL while binding exists updates export correctly", async () => {
			// Load edit with merge field
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "{{ IMAGE_URL }}" }, start: 0, length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "IMAGE_URL", replace: "https://cdn.example.com/original.jpg" }]
			});

			const player = edit.getPlayerClip(0, 0);

			// Simulate toolbar changing source to a completely different URL
			const newSrc = "https://different-cdn.example.com/new-image.jpg";

			// Update clip with new source (toolbar would do this)
			edit.updateClip(0, 0, { asset: { type: "image", src: newSrc } });

			// Canvas should show new URL
			expect((player?.clipConfiguration.asset as { src?: string }).src).toBe(newSrc);

			// Export should show new URL (not placeholder) since value changed
			const exported = player?.getExportableClip();
			expect((exported?.asset as { src?: string }).src).toBe(newSrc);
		});

		it("removing merge field binding from source exports literal URL", async () => {
			// Load edit with merge field
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "{{ IMAGE_URL }}" }, start: 0, length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "IMAGE_URL", replace: "https://cdn.example.com/image.jpg" }]
			});

			const player = edit.getPlayerClip(0, 0);
			const document = edit.getDocument();
			const clipId = player?.clipId;

			// Initially has binding
			expect(clipId && document?.getClipBinding(clipId, "asset.src")).toBeDefined();

			// Remove merge field via API (updates document data AND removes binding)
			await edit.removeMergeField(clipId!, "asset.src", "https://cdn.example.com/image.jpg");

			// No binding should exist
			expect(clipId && document?.getClipBinding(clipId, "asset.src")).toBeUndefined();

			// Export via toJSON should show literal URL (no placeholder to restore)
			const exported = document?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect((exportedClip?.asset as { src?: string }).src).toBe("https://cdn.example.com/image.jpg");
		});
	});

	describe("undo/redo sequences", () => {
		it("undo then redo preserves merge field state", async () => {
			const clip = createImageClip(0, 3, "https://original.example.com/image.jpg");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			const newValue = "https://new.example.com/image.jpg";
			edit.applyMergeField(clipId, "asset.src", "SEQUENCE_TEST", newValue);

			// Verify applied
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("SEQUENCE_TEST");

			// Undo
			await edit.undo();
			await Promise.resolve();
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBeNull();

			// Redo
			await edit.redo();
			await Promise.resolve();
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("SEQUENCE_TEST");
		});

		it("undoing a bind takes out the field it added, and keeps a field the edit had", async () => {
			await edit.addClip(0, createImageClip(0, 3, "https://original.example.com/a.jpg"));
			await edit.addClip(0, createImageClip(3, 3, "https://original.example.com/b.jpg"));
			const [first, second] = [getClipIdOrFail(edit, 0, 0), getClipIdOrFail(edit, 0, 1)];
			const has = () => (edit.getEdit().merge ?? []).some(({ find }) => find === "PHOTO");

			await edit.applyMergeField(first, "asset.src", "PHOTO", "https://new.example.com/image.jpg");
			await edit.applyMergeField(second, "asset.src", "PHOTO", "https://new.example.com/image.jpg");
			await edit.undo();
			const kept = has();
			await edit.undo();
			const removed = !has();
			await edit.redo();

			expect([kept, removed, has()]).toEqual([true, true, true]);
		});

		it.each<[string, object, string, string]>([
			["a property it didn't set", {}, "opacity", "0.5"],
			["a number", { opacity: 0.7 }, "opacity", "0.5"],
			["one value of a group it didn't set", {}, "offset.x", "0.1"],
			["one value of a group it set", { offset: { y: 0.2 } }, "offset.x", "0.1"],
			["a style two groups down", {}, "asset.font.color", "#ff0000"],
			["an automatic start", { start: "auto" }, "start", "3"],
			["an automatic length", { length: "auto" }, "length", "3"],
			["a length to the end", { length: "end" }, "length", "3"],
			["text that reads as a number", { asset: { type: "text", text: "5" } }, "asset.text", "Hello"],
			["keyframes", { scale: [{ from: 1, to: 2, start: 0, length: 1 }] }, "scale", "2"],
			["another field's placeholder", { opacity: "{{ OLD }}" }, "opacity", "0.8"]
		])("undoing a bind puts back %s, and redo binds it again", async (_, more, path, value) => {
			await edit.loadEdit({
				timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "One" }, start: 0, length: 1, ...more }] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "OLD", replace: 0.5 }]
			} as EditConfig);
			const before = edit.getEdit();

			await edit.applyMergeField(getClipIdOrFail(edit, 0, 0), path, "NEW", value);
			const bound = edit.getEdit();
			await edit.undo();
			const undone = edit.getEdit();
			await edit.redo();

			expect(undone).toStrictEqual(before);
			expect(EditSchema.safeParse(undone).success).toBe(true);
			expect(edit.getEdit()).toStrictEqual(bound);
		});

		it.each<[string, () => void, string]>([
			["as it was", () => {}, "auto"],
			["changed since", () => edit.updateMergeFieldValueLive("OLD", "2"), "2"]
		])("undoing a bind leaves the field it replaced with its own value, %s", async (_, change, value) => {
			await edit.loadEdit({
				timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "One" }, start: 0, length: "{{ OLD }}" }] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "OLD", replace: "auto" }]
			} as unknown as EditConfig);

			await edit.applyMergeField(getClipIdOrFail(edit, 0, 0), "length", "NEW", "4");
			change();
			await edit.undo();

			expect(edit.getEdit().merge).toEqual([{ find: "OLD", replace: value }]);
		});

		it("multiple merge field operations can be undone in sequence", async () => {
			const clip = createTextClip(0, 3, "Original");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Apply first merge field
			edit.applyMergeField(clipId, "asset.text", "FIELD_1", "Value 1");

			// Apply second merge field (replaces first)
			edit.applyMergeField(clipId, "asset.text", "FIELD_2", "Value 2");

			// Undo second
			await edit.undo();
			await Promise.resolve();
			expect(edit.getMergeFieldForProperty(clipId, "asset.text")).toBe("FIELD_1");

			// Undo first
			await edit.undo();
			await Promise.resolve();
			expect(edit.getMergeFieldForProperty(clipId, "asset.text")).toBeNull();
		});
	});

	describe("validateMergeFieldValue()", () => {
		it("returns null for valid color value", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "rich-text", text: "Hello", font: { color: "{{ COLOR }}" } },
									start: 0,
									length: 3
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "COLOR", replace: "#ff0000" }]
			});

			expect(edit.validateMergeFieldValue("COLOR", "#00ff00")).toBeNull();
		});

		it("returns error for invalid color value", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "rich-text", text: "Hello", font: { color: "{{ COLOR }}" } },
									start: 0,
									length: 3
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "COLOR", replace: "#ff0000" }]
			});

			const error = edit.validateMergeFieldValue("COLOR", "not-a-color");
			expect(error).toBeTruthy();
		});

		it("returns null for valid numeric value on start", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 5 }]
			});

			expect(edit.validateMergeFieldValue("START", "10")).toBeNull();
		});

		it("returns error for non-numeric value on start", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 5 }]
			});

			const error = edit.validateMergeFieldValue("START", "hello");
			expect(error).toBeTruthy();
		});

		it("returns null for unknown field", async () => {
			await edit.loadEdit({
				timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});

			// Field not bound to anything — should return null (no error)
			expect(edit.validateMergeFieldValue("UNKNOWN", "anything")).toBeNull();
		});

		it("still rejects invalid values after a successful updateMergeFieldValueLive (regression)", async () => {
			// Bug: After updateMergeFieldValueLive wrote the resolved value into the document
			// clip (e.g., start: "5" instead of "{{ START }}"), validateMergeFieldValue could
			// no longer substitute the candidate value and would pass through invalid input.
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 10 }]
			});

			// Step 1: Validation correctly rejects "fff" before any live update
			expect(edit.validateMergeFieldValue("START", "fff")).toBeTruthy();

			// Step 2: Successfully change to a valid numeric value
			expect(edit.validateMergeFieldValue("START", "5")).toBeNull();
			edit.updateMergeFieldValueLive("START", "5");

			// Step 3: After the live update, validation must still reject "fff"
			const error = edit.validateMergeFieldValue("START", "fff");
			expect(error).toBeTruthy();
		});
	});

	describe("clip-level merge fields", () => {
		it("applies merge field to start property", async () => {
			const clip = createImageClip(5, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "start", "START_TIME", "5");

			expect(edit.getMergeFieldForProperty(clipId, "start")).toBe("START_TIME");
			expect(mergeFieldsOf(edit).get("START_TIME")?.defaultValue).toBe("5");
		});

		it("applies merge field to opacity property", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "opacity", "CLIP_OPACITY", "0.5");

			expect(edit.getMergeFieldForProperty(clipId, "opacity")).toBe("CLIP_OPACITY");
			expect(mergeFieldsOf(edit).get("CLIP_OPACITY")?.defaultValue).toBe("0.5");
		});

		it.each(["MEDIA_SCALE", "SCALE", "SIZE"])("finds a scale bound under the field name %s by property path alone", async name => {
			await edit.addClip(0, createImageClip(0, 3));

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "scale", name, "0.5");

			expect(edit.getMergeFieldForProperty(clipId, "scale")).toBe(name);
			expect(edit.getResolvedClipById(clipId)?.scale).toBe(0.5);
			expect(edit.isValueCompatibleWithClipProperty(clipId, "scale", "1.5")).toBe(true);
			expect(edit.isValueCompatibleWithClipProperty(clipId, "scale", "big")).toBe(false);
		});

		it("coerces numeric values when applying to start", async () => {
			// Load edit with start as merge field to test coercion
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 10 }]
			});

			const player = edit.getPlayerClip(0, 0);
			// The resolved value in clipConfiguration should be a number, not a string
			expect(player?.clipConfiguration.start).toBe(10);
			expect(typeof player?.clipConfiguration.start).toBe("number");
		});

		it("removes merge field from start property", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 5 }]
			});

			const clipId = getClipIdOrFail(edit, 0, 0);
			expect(edit.getMergeFieldForProperty(clipId, "start")).toBe("START");

			await edit.removeMergeField(clipId, "start", "5");

			expect(edit.getMergeFieldForProperty(clipId, "start")).toBeNull();
		});

		it("undo restores merge field on start property", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			await edit.applyMergeField(clipId, "start", "START_TIME", "5");
			expect(edit.getMergeFieldForProperty(clipId, "start")).toBe("START_TIME");

			await edit.undo();
			await Promise.resolve();

			expect(edit.getMergeFieldForProperty(clipId, "start")).toBeNull();
		});
	});

	describe("updateMergeFieldValueLive() timeline update", () => {
		it("emits TimelineUpdated event after value change", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 0 }]
			});

			emitSpy.mockClear();

			edit.updateMergeFieldValueLive("START", "5");

			expect(emitSpy).toHaveBeenCalledWith("timeline:updated", expect.any(Object));
		});

		it("resolves scale as number after live update (regression)", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "image", src: "https://example.com/img.jpg" },
									start: 0,
									length: 3,
									fit: "crop",
									scale: "{{ SCALE }}" as unknown as number
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "SCALE", replace: 1 }]
			});

			const resolved = edit.getResolvedClip(0, 0);
			expect(resolved?.scale).toBe(1);

			edit.updateMergeFieldValueLive("SCALE", "1.5");

			const resolvedAfter = edit.getResolvedClip(0, 0);
			expect(resolvedAfter?.scale).toBe(1.5);
			expect(typeof resolvedAfter?.scale).toBe("number");
		});
	});

	describe("loadEdit with multiple merge field types", () => {
		it("resolves all merge field types simultaneously", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "image", src: "{{ URL }}" },
									start: "{{ START }}" as unknown as number,
									length: 3,
									fit: "crop",
									opacity: "{{ OPACITY }}" as unknown as number
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [
					{ find: "URL", replace: "https://example.com/img.jpg" },
					{ find: "START", replace: 2 },
					{ find: "OPACITY", replace: 0.8 }
				]
			});

			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { src: string }).src).toBe("https://example.com/img.jpg");
			expect(player?.clipConfiguration.start).toBe(2);
			expect(player?.clipConfiguration.opacity).toBe(0.8);

			// All three should be registered
			expect(mergeFieldsOf(edit).get("URL")).toBeDefined();
			expect(mergeFieldsOf(edit).get("START")).toBeDefined();
			expect(mergeFieldsOf(edit).get("OPACITY")).toBeDefined();

			// All three should have bindings
			const clipId = player?.clipId;
			const document = edit.getDocument();
			expect(clipId && document?.getClipBinding(clipId, "asset.src")).toBeDefined();
			expect(clipId && document?.getClipBinding(clipId, "start")).toBeDefined();
			expect(clipId && document?.getClipBinding(clipId, "opacity")).toBeDefined();
		});

		it("live-updating one field does not affect others", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "image", src: "{{ URL }}" },
									start: "{{ START }}" as unknown as number,
									length: 3,
									fit: "crop",
									opacity: "{{ OPACITY }}" as unknown as number
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [
					{ find: "URL", replace: "https://example.com/img.jpg" },
					{ find: "START", replace: 2 },
					{ find: "OPACITY", replace: 0.8 }
				]
			});

			// Update only OPACITY
			edit.updateMergeFieldValueLive("OPACITY", "0.5");

			const resolved = edit.getResolvedClip(0, 0);
			expect(resolved?.opacity).toBe(0.5);
			expect(resolved?.start).toBe(2);
			expect((resolved?.asset as { src: string }).src).toBe("https://example.com/img.jpg");
		});
	});

	describe("isValueCompatibleWithClipProperty()", () => {
		it("returns true for valid numeric value on opacity", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);
			const clipId = getClipIdOrFail(edit, 0, 0);

			expect(edit.isValueCompatibleWithClipProperty(clipId, "opacity", "0.5")).toBe(true);
		});

		it("returns false for non-numeric value on opacity", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);
			const clipId = getClipIdOrFail(edit, 0, 0);

			expect(edit.isValueCompatibleWithClipProperty(clipId, "opacity", "bright")).toBe(false);
		});

		it("returns false for non-numeric value on start", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);
			const clipId = getClipIdOrFail(edit, 0, 0);

			expect(edit.isValueCompatibleWithClipProperty(clipId, "start", "hello")).toBe(false);
		});

		it("returns true for valid string on asset.src", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);
			const clipId = getClipIdOrFail(edit, 0, 0);

			expect(edit.isValueCompatibleWithClipProperty(clipId, "asset.src", "https://example.com/new.jpg")).toBe(true);
		});

		it("returns true for non-existent clipId (graceful fallback)", async () => {
			expect(edit.isValueCompatibleWithClipProperty("nonexistent", "opacity", "0.5")).toBe(true);
		});

		it("returns true for valid color on rich-text font.color", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "rich-text", text: "Hello", font: { color: "#ff0000" } },
									start: 0,
									length: 3
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});

			const clipId = getClipIdOrFail(edit, 0, 0);
			expect(edit.isValueCompatibleWithClipProperty(clipId, "asset.font.color", "#00ff00")).toBe(true);
		});

		it("returns false for invalid color on rich-text font.color", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "rich-text", text: "Hello", font: { color: "#ff0000" } },
									start: 0,
									length: 3
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});

			const clipId = getClipIdOrFail(edit, 0, 0);
			expect(edit.isValueCompatibleWithClipProperty(clipId, "asset.font.color", "not-a-color")).toBe(false);
		});
	});

	describe("export round-trip with clip-level merge fields", () => {
		it("exports opacity placeholder back to template string", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "image", src: "https://example.com/img.jpg" },
									start: 0,
									length: 3,
									fit: "crop",
									opacity: "{{ OPACITY }}" as unknown as number
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "OPACITY", replace: 0.5 }]
			});

			// Resolved clip should have the number
			const resolved = edit.getResolvedClip(0, 0);
			expect(resolved?.opacity).toBe(0.5);

			// Export should restore the placeholder string
			const exported = edit.getDocument()?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect(exportedClip?.opacity).toBe("{{ OPACITY }}");
		});

		it("exports start placeholder back to template string", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "{{ START }}", length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "START", replace: 5 }]
			});

			const resolved = edit.getResolvedClip(0, 0);
			expect(resolved?.start).toBe(5);

			const exported = edit.getDocument()?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect(exportedClip?.start).toBe("{{ START }}");
		});

		it("exports placeholders correctly after live value update", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "image", src: "https://example.com/img.jpg" },
									start: 0,
									length: 3,
									fit: "crop",
									opacity: "{{ OPACITY }}" as unknown as number
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "OPACITY", replace: 0.5 }]
			});

			// Live update changes the resolved value
			edit.updateMergeFieldValueLive("OPACITY", "0.9");

			const resolved = edit.getResolvedClip(0, 0);
			expect(resolved?.opacity).toBe(0.9);

			// Export should still have the placeholder, not the resolved value
			const exported = edit.getDocument()?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			expect(exportedClip?.opacity).toBe("{{ OPACITY }}");
		});
	});

	describe("undo after updateMergeFieldValueLive", () => {
		it("undo of applyMergeField restores original state after live update", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);
			const originalSrc = "https://example.com/image.jpg";

			// Apply merge field (creates undo entry)
			await edit.applyMergeField(clipId, "asset.src", "MY_URL", "https://cdn.example.com/new.jpg");
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("MY_URL");

			// Live update (no undo entry)
			edit.updateMergeFieldValueLive("MY_URL", "https://cdn.example.com/updated.jpg");
			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { src: string }).src).toBe("https://cdn.example.com/updated.jpg");

			// Undo the apply — should fully restore pre-merge-field state
			await edit.undo();
			await Promise.resolve();

			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBeNull();
			expect((player?.clipConfiguration.asset as { src: string }).src).toBe(originalSrc);
		});

		it("undo of applyMergeField on numeric property restores original after live update", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Apply merge field to opacity
			await edit.applyMergeField(clipId, "opacity", "FADE", "0.5");
			expect(edit.getMergeFieldForProperty(clipId, "opacity")).toBe("FADE");

			// Live update
			edit.updateMergeFieldValueLive("FADE", "0.3");

			// Undo
			await edit.undo();
			await Promise.resolve();

			expect(edit.getMergeFieldForProperty(clipId, "opacity")).toBeNull();
		});
	});

	describe("numeric-first coercion edge cases", () => {
		it("coerces '0' to number 0 (not string)", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			await edit.applyMergeField(clipId, "opacity", "FADE", "1");
			edit.updateMergeFieldValueLive("FADE", "0");

			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.opacity).toBe(0);
			expect(typeof player?.clipConfiguration.opacity).toBe("number");
		});

		it("does NOT coerce empty string to 0 (preserves as string)", async () => {
			const clip = createTextClip(0, 3, "World");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			await edit.applyMergeField(clipId, "asset.text", "TITLE", "Hello");
			edit.updateMergeFieldValueLive("TITLE", "");

			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { text: string }).text).toBe("");
			expect(typeof (player?.clipConfiguration.asset as { text: string }).text).toBe("string");
		});

		it("does NOT coerce 'Infinity' to number (stays string)", async () => {
			const clip = createTextClip(0, 3, "Placeholder");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			await edit.applyMergeField(clipId, "asset.text", "VAL", "Placeholder");
			edit.updateMergeFieldValueLive("VAL", "Infinity");

			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { text: string }).text).toBe("Infinity");
			expect(typeof (player?.clipConfiguration.asset as { text: string }).text).toBe("string");
		});

		it("does NOT coerce 'NaN' to number (stays string)", async () => {
			const clip = createTextClip(0, 3, "Placeholder");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			await edit.applyMergeField(clipId, "asset.text", "VAL", "Placeholder");
			edit.updateMergeFieldValueLive("VAL", "NaN");

			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { text: string }).text).toBe("NaN");
			expect(typeof (player?.clipConfiguration.asset as { text: string }).text).toBe("string");
		});

		it("does NOT coerce a numeric string on a text property (stays string)", async () => {
			// Text/html content must stay a string even when it looks numeric — a
			// rich-text asset can't render a number, so coercing "-5" to -5 silently
			// blanks the clip. Numeric coercion for real numeric properties is covered
			// by the opacity test below.
			const clip = createTextClip(0, 3, "Placeholder");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			await edit.applyMergeField(clipId, "asset.text", "VAL", "99");
			edit.updateMergeFieldValueLive("VAL", "-5");

			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { text: string }).text).toBe("-5");
			expect(typeof (player?.clipConfiguration.asset as { text: string }).text).toBe("string");
		});

		it("coerces float string to number", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			await edit.applyMergeField(clipId, "opacity", "ALPHA", "1");
			edit.updateMergeFieldValueLive("ALPHA", "0.333");

			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.opacity).toBe(0.333);
			expect(typeof player?.clipConfiguration.opacity).toBe("number");
		});

		it("does NOT coerce whitespace-only string to 0", async () => {
			const clip = createTextClip(0, 3, "Placeholder");
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			await edit.applyMergeField(clipId, "asset.text", "VAL", "Hello");
			edit.updateMergeFieldValueLive("VAL", "   ");

			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { text: string }).text).toBe("   ");
			expect(typeof (player?.clipConfiguration.asset as { text: string }).text).toBe("string");
		});
	});

	describe("multiple fields on the same clip", () => {
		it("updating one field does not affect another field on the same clip", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Bind two different properties
			await edit.applyMergeField(clipId, "asset.src", "IMAGE_URL", "https://example.com/img.jpg");
			await edit.applyMergeField(clipId, "opacity", "FADE_LEVEL", "0.8");

			// Update only IMAGE_URL
			edit.updateMergeFieldValueLive("IMAGE_URL", "https://example.com/updated.jpg");

			// FADE_LEVEL should be unaffected
			const player = edit.getPlayerClip(0, 0);
			expect((player?.clipConfiguration.asset as { src: string }).src).toBe("https://example.com/updated.jpg");
			expect(edit.getMergeFieldForProperty(clipId, "opacity")).toBe("FADE_LEVEL");
		});

		it("removing one field does not remove another field on the same clip", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Bind two different properties
			await edit.applyMergeField(clipId, "asset.src", "IMAGE_URL", "https://example.com/img.jpg");
			await edit.applyMergeField(clipId, "opacity", "FADE_LEVEL", "0.8");

			// Delete only IMAGE_URL globally
			await edit.actions.run("merge.remove", { find: "IMAGE_URL" });

			// IMAGE_URL should be gone
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBeNull();
			expect(mergeFieldsOf(edit).get("IMAGE_URL")).toBeUndefined();

			// FADE_LEVEL should remain
			expect(edit.getMergeFieldForProperty(clipId, "opacity")).toBe("FADE_LEVEL");
			expect(mergeFieldsOf(edit).get("FADE_LEVEL")).toBeDefined();
		});

		it("undo of removing one field does not affect another field on the same clip", async () => {
			const clip = createImageClip(0, 3);
			await edit.addClip(0, clip);

			const clipId = getClipIdOrFail(edit, 0, 0);

			// Bind two properties
			await edit.applyMergeField(clipId, "asset.src", "IMAGE_URL", "https://example.com/img.jpg");
			await edit.applyMergeField(clipId, "opacity", "FADE_LEVEL", "0.8");

			// Remove IMAGE_URL via removeMergeField
			await edit.removeMergeField(clipId, "asset.src", "https://example.com/restored.jpg");
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBeNull();
			expect(edit.getMergeFieldForProperty(clipId, "opacity")).toBe("FADE_LEVEL");

			// Undo the remove
			await edit.undo();
			await Promise.resolve();

			// Both should be back
			expect(edit.getMergeFieldForProperty(clipId, "asset.src")).toBe("IMAGE_URL");
			expect(edit.getMergeFieldForProperty(clipId, "opacity")).toBe("FADE_LEVEL");
		});
	});

	// ─── Deep property paths (border/padding/shadow/style) ────────────────────
	// These properties are optional on rich-text assets and absent by default.
	// setNestedValue must auto-create intermediate objects for merge fields to work.

	describe("merge fields on deep property paths (border/padding/shadow)", () => {
		/** Load a rich-text clip with NO border/padding/shadow/style properties. */
		async function loadRichTextClip(): Promise<string> {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "rich-text", text: "Hello", font: { color: "#ffffff" } },
									start: 0,
									length: 3
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			return getClipIdOrFail(edit, 0, 0);
		}

		it("applies merge field on asset.border.width when border does not exist", async () => {
			const clipId = await loadRichTextClip();

			await edit.applyMergeField(clipId, "asset.border.width", "BORDER_W", "2");

			// Binding should be stored
			const binding = edit.getDocument()?.getClipBinding(clipId, "asset.border.width");
			expect(binding?.placeholder).toBe("{{ BORDER_W }}");
			expect(binding?.resolvedValue).toBe("2");

			// getMergeFieldForProperty should detect the bound field
			expect(edit.getMergeFieldForProperty(clipId, "asset.border.width")).toBe("BORDER_W");

			// Field should be in the registry
			expect(mergeFieldsOf(edit).get("BORDER_W")).toBeDefined();
		});

		it("applies merge field on asset.padding.top when padding does not exist", async () => {
			const clipId = await loadRichTextClip();

			await edit.applyMergeField(clipId, "asset.padding.top", "PAD_TOP", "10");

			expect(edit.getMergeFieldForProperty(clipId, "asset.padding.top")).toBe("PAD_TOP");
			expect(mergeFieldsOf(edit).get("PAD_TOP")?.defaultValue).toBe("10");
		});

		it("removes merge field from deep path and restores value", async () => {
			const clipId = await loadRichTextClip();

			await edit.applyMergeField(clipId, "asset.border.width", "BORDER_W", "2");
			expect(edit.getMergeFieldForProperty(clipId, "asset.border.width")).toBe("BORDER_W");

			await edit.removeMergeField(clipId, "asset.border.width", "2");

			// Field should no longer be bound
			expect(edit.getMergeFieldForProperty(clipId, "asset.border.width")).toBeNull();

			// Binding should be removed
			const binding = edit.getDocument()?.getClipBinding(clipId, "asset.border.width");
			expect(binding).toBeUndefined();
		});

		it("undo of apply on deep path removes the merge field", async () => {
			const clipId = await loadRichTextClip();

			await edit.applyMergeField(clipId, "asset.padding.left", "PAD_LEFT", "8");
			expect(edit.getMergeFieldForProperty(clipId, "asset.padding.left")).toBe("PAD_LEFT");

			await edit.undo();
			await Promise.resolve();

			expect(edit.getMergeFieldForProperty(clipId, "asset.padding.left")).toBeNull();
		});

		it("redo after undo re-applies deep path merge field", async () => {
			const clipId = await loadRichTextClip();

			await edit.applyMergeField(clipId, "asset.shadow.color", "SHADOW_CLR", "#000000");
			expect(edit.getMergeFieldForProperty(clipId, "asset.shadow.color")).toBe("SHADOW_CLR");

			await edit.undo();
			await Promise.resolve();
			expect(edit.getMergeFieldForProperty(clipId, "asset.shadow.color")).toBeNull();

			await edit.redo();
			await Promise.resolve();
			expect(edit.getMergeFieldForProperty(clipId, "asset.shadow.color")).toBe("SHADOW_CLR");
		});

		it("export round-trip preserves placeholder on deep path", async () => {
			const clipId = await loadRichTextClip();

			await edit.applyMergeField(clipId, "asset.padding.left", "PAD_LEFT", "16");

			const exported = edit.getDocument()?.toJSON();
			const exportedClip = exported?.timeline?.tracks?.[0]?.clips?.[0];
			const asset = exportedClip?.asset as Record<string, unknown>;
			const padding = asset["padding"] as Record<string, unknown>;
			expect(padding["left"]).toBe("{{ PAD_LEFT }}");
		});

		it("isValueCompatibleWithClipProperty works for deep path when intermediate absent", async () => {
			const clipId = await loadRichTextClip();

			// On a clip with no border, a numeric string should be valid for border.width
			expect(edit.isValueCompatibleWithClipProperty(clipId, "asset.border.width", "5")).toBe(true);
		});

		it("merge.remove removes deep-path merge field from all clips", async () => {
			await edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "rich-text", text: "Hello", font: { color: "#ffffff" } },
									start: 0,
									length: 3
								}
							]
						},
						{
							clips: [
								{
									asset: { type: "rich-text", text: "World", font: { color: "#000000" } },
									start: 0,
									length: 3
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});

			const clipId1 = getClipIdOrFail(edit, 0, 0);
			const clipId2 = getClipIdOrFail(edit, 1, 0);

			// Bind the same field to both clips on a deep path
			await edit.applyMergeField(clipId1, "asset.shadow.offsetX", "SHADOW_X", "4");
			await edit.applyMergeField(clipId2, "asset.shadow.offsetX", "SHADOW_X", "4");

			expect(edit.getMergeFieldForProperty(clipId1, "asset.shadow.offsetX")).toBe("SHADOW_X");
			expect(edit.getMergeFieldForProperty(clipId2, "asset.shadow.offsetX")).toBe("SHADOW_X");

			await edit.actions.run("merge.remove", { find: "SHADOW_X" });

			// Both clips should be unbound
			expect(edit.getMergeFieldForProperty(clipId1, "asset.shadow.offsetX")).toBeNull();
			expect(edit.getMergeFieldForProperty(clipId2, "asset.shadow.offsetX")).toBeNull();

			// Field should be removed from registry
			expect(mergeFieldsOf(edit).get("SHADOW_X")).toBeUndefined();
		});
	});

	describe("getMergeFieldClipLocation()", () => {
		it("returns the track/clip index of the clip bound to a field", async () => {
			const clip = createTextClip(0, 3);
			await edit.addClip(1, clip);
			const clipId = getClipIdOrFail(edit, 1, 0);
			await edit.applyMergeField(clipId, "asset.text", "HEADLINE", "New headline");

			expect(edit.getMergeFieldClipLocation("HEADLINE")).toEqual({ trackIndex: 1, clipIndex: 0 });
		});

		it("returns null for a field no clip references", () => {
			expect(edit.getMergeFieldClipLocation("NONEXISTENT")).toBeNull();
		});
	});

	describe("merge values in the edit's document", () => {
		const loadOpacity = () =>
			edit.loadEdit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "image", src: "https://example.com/img.jpg" },
									start: 0,
									length: 3,
									fit: "crop",
									opacity: "{{ OPACITY }}" as unknown as number
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "OPACITY", replace: 0.5 }]
			});

		it("exports a value with the JSON type it was loaded with", async () => {
			await loadOpacity();

			expect(edit.getEdit().merge).toEqual([{ find: "OPACITY", replace: 0.5 }]);
		});

		it("keeps a value's type through a check of another value", async () => {
			await loadOpacity();

			edit.validateMergeFieldValue("OPACITY", "2");

			expect(edit.getEdit().merge).toEqual([{ find: "OPACITY", replace: 0.5 }]);
		});

		it("keeps a value's type when another property takes the field", async () => {
			await loadOpacity();

			await edit.applyMergeField(getClipIdOrFail(edit, 0, 0), "scale", "OPACITY", "0.5");

			expect(edit.getEdit().merge).toEqual([{ find: "OPACITY", replace: 0.5 }]);
		});

		it("exports a value set live as the text it was given", async () => {
			await loadOpacity();

			edit.updateMergeFieldValueLive("OPACITY", "0.9");

			expect(edit.getEdit().merge).toEqual([{ find: "OPACITY", replace: "0.9" }]);
		});

		it("leaves the fields out of the export once the last one goes", async () => {
			await loadOpacity();

			mergeFieldsOf(edit).remove("OPACITY");

			expect(edit.getEdit().merge).toBeUndefined();
		});
	});
});
