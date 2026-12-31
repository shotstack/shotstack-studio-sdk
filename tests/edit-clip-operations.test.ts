import type { GenerationStatus, GenerationStatusProvider, GenerationStatusRequest } from "@core/generation/generation-status";
/**
 * Edit Class Clip Operations Tests
 *
 * Tests clip CRUD operations: addClip, deleteClip, updateClip, addSvgClip
 * These are the core editing operations that modify timeline content.
 */

import type { ActionWrapper } from "@core/actions";
import { DuckLevelService } from "@core/audio/duck-levels";
import { restoreAliasReferences } from "@core/commands/alias-reference-utils";
import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import { readSvgFromClipboardItems } from "@core/clipboard/svg-clipboard";
import { readSystemClipboardText } from "@core/clipboard/system-clipboard";
import { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import { PlayerType } from "@canvas/players/player";
import type { EventEmitter } from "@core/events/event-emitter";
import type { Clip, ResolvedClip } from "@schemas";
import { ms, sec } from "@core/timing/types";
import type { TransactionHooks } from "@core/transactions";

import lumaOf from "./helpers/luma-of";

import installGenerator from "./helpers/install-generator";

// Stub the DOM-dependent svg-clipboard helpers — sanitisation is unit-tested
// in svg-clipboard.test.ts. Here we verify addSvgClip's orchestration: clip
// shape, fit default, dispatch through insertClipWithOverlapPolicy.
// (jest.mock is hoisted by ts-jest, so placement after imports is fine.)
jest.mock("@core/clipboard/svg-clipboard", () => ({
	sanitiseSvg: jest.fn((markup: string) => markup.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/\son\w+="[^"]*"/gi, "")),
	parseSvgIntrinsicSize: jest.fn((markup: string) => {
		const w = markup.match(/\bwidth="(\d+)/i);
		const h = markup.match(/\bheight="(\d+)/i);
		return { width: w ? Number(w[1]) : undefined, height: h ? Number(h[1]) : undefined };
	}),
	readSvgFromClipboardItems: jest.fn().mockResolvedValue(null),
	looksLikeSvg: jest.fn((text: string) => /^\s*<svg/i.test(text))
}));

// Spy on writeSystemClipboardText so copyClip OS-mirroring can be asserted.
jest.mock("@core/clipboard/system-clipboard", () => ({
	readSystemClipboardText: jest.fn().mockResolvedValue(null),
	writeSystemClipboardText: jest.fn().mockResolvedValue(undefined)
}));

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

	// Calculate initial resolved values in SECONDS (not milliseconds)
	// The timing system now operates in seconds internally
	const startSec = typeof config.start === "number" ? config.start : 0;
	const lengthSec = typeof config.length === "number" ? config.length : 3;

	let resolvedTiming = { start: startSec, length: lengthSec };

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
		getExportableClip: () => {
			const exported = structuredClone(config);
			// Apply timing intent from document (matches real Player behavior)
			const intent = (mockPlayer["getTimingIntent"] as () => { start: unknown; length: unknown })();
			(exported as { start: unknown }).start = intent.start;
			(exported as { length: unknown }).length = intent.length;
			return exported;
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

jest.mock("@canvas/players/svg-player", () => ({
	SvgPlayer: jest.fn().mockImplementation((edit, config) => createMockPlayer(edit, config, PlayerType.Svg))
}));

/**
 * Helper to access private Edit state for testing.
 */
function getEditState(edit: Edit): {
	tracks: unknown[][];
	clips: unknown[];
	originalEdit: unknown;
} {
	const anyEdit = edit as unknown as {
		tracks: unknown[][];
		clips: unknown[];
		originalEdit: unknown;
	};
	return {
		tracks: anyEdit.tracks,
		clips: anyEdit.clips,
		originalEdit: anyEdit.originalEdit
	};
}

/**
 * Create a simple video clip config for testing.
 */
function createVideoClip(start: number, length: number): Clip {
	return {
		asset: { type: "video", src: "https://example.com/video.mp4", transcode: false },
		start,
		length,
		fit: "crop"
	};
}

/**
 * Create a simple image clip config for testing.
 */
function createImageClip(start: number, length: number): Clip {
	return {
		asset: { type: "image", src: "https://example.com/image.jpg" },
		start,
		length,
		fit: "crop"
	};
}

/**
 * Create a text clip config for testing.
 */
function createTextClip(start: number, length: number, text: string = "Hello"): Clip {
	return {
		asset: { type: "text", text },
		start,
		length,
		fit: "none"
	};
}

describe("Edit Clip Operations", () => {
	let edit: Edit;
	let events: EventEmitter;
	let emitSpy: jest.SpyInstance;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 0, length: 1 }] }]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();

		events = edit.getInternalEvents();
		emitSpy = jest.spyOn(events, "emit");
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	describe("addClip()", () => {
		it("adds clip to specified track", async () => {
			const clip = createVideoClip(0, 5);

			await edit.addClip(0, clip);

			const { tracks } = getEditState(edit);
			expect(tracks.length).toBeGreaterThanOrEqual(1);
			expect(tracks[0].length).toBe(2);
		});

		it("creates new track if trackIdx exceeds current tracks", async () => {
			const clip = createVideoClip(0, 5);

			await edit.addClip(2, clip); // Track index 2 when no tracks exist

			const { tracks } = getEditState(edit);
			expect(tracks.length).toBeGreaterThanOrEqual(3);
			expect(tracks[2].length).toBe(1);
		});

		it("emits clip:added event", async () => {
			const clip = createVideoClip(0, 5);
			emitSpy.mockClear();

			await edit.addClip(0, clip);

			expect(emitSpy).toHaveBeenCalledWith("clip:added", expect.anything());
		});

		it("updates totalDuration", async () => {
			expect(edit.totalDuration).toBe(1);

			await edit.addClip(0, createVideoClip(0, 5));

			expect(edit.totalDuration).toBe(5); // 5 seconds
		});

		it("adds multiple clips to same track", async () => {
			await edit.addClip(0, createVideoClip(0, 3));
			await edit.addClip(0, createVideoClip(3, 2));

			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(3);
			expect(edit.totalDuration).toBe(5);
		});

		it("is undoable - clip removed on undo", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			const { tracks: beforeUndo } = getEditState(edit);
			expect(beforeUndo[0].length).toBe(2);

			await edit.undo();

			// After undo, the clip should be queued for disposal
			// The actual removal happens on next update cycle
			edit.update(0, ms(0));

			const { tracks: afterUndo } = getEditState(edit);
			expect(afterUndo[0]?.length ?? 0).toBe(1);
		});

		it("takes back the track it made on undo, makes it again on redo, and tells of the clip alone", async () => {
			const before = edit.getEdit();
			const heard: string[] = [];
			[EditEvent.TrackAdded, EditEvent.TrackRemoved, EditEvent.ClipAdded, EditEvent.ClipDeleted].forEach(name =>
				events.on(name, () => heard.push(name))
			);

			await edit.addClip(1, createVideoClip(0, 5));
			const added = edit.getEdit();
			await edit.undo();
			const undone = edit.getEdit();
			const players = edit.getTracks().map(track => track.length);
			await edit.redo();

			expect(undone).toStrictEqual(before);
			expect(players).toEqual([1]);
			expect(edit.getEdit()).toStrictEqual(added);
			expect(heard).toEqual([EditEvent.ClipAdded, EditEvent.ClipDeleted, EditEvent.ClipAdded]);
		});

		it("takes back every track it made on undo, but not one that holds another clip since", async () => {
			await edit.addClip(3, createVideoClip(0, 5));
			edit.getDocument()!.addClip(2, createVideoClip(0, 5));

			await edit.undo();

			expect(edit.getEdit().timeline.tracks.map(({ clips }) => clips.length)).toEqual([1, 1]);
		});
	});

	describe("deleteClip()", () => {
		beforeEach(async () => {
			// Set up a track with a clip
			await edit.addClip(0, createVideoClip(0, 5));
		});

		it("removes clip from track", async () => {
			const { tracks: before } = getEditState(edit);
			expect(before[0].length).toBe(2);

			edit.deleteClip(0, 0);

			const { tracks: after } = getEditState(edit);
			expect(after[0].length).toBe(1);
		});

		it("emits clip:deleted event", async () => {
			emitSpy.mockClear();

			edit.deleteClip(0, 0);

			expect(emitSpy).toHaveBeenCalledWith("clip:deleted", expect.anything());
		});

		it("updates totalDuration after deletion", async () => {
			await edit.addClip(0, createVideoClip(5, 3)); // Add third clip
			expect(edit.totalDuration).toBe(8);

			edit.deleteClip(0, 2); // Delete third clip (video 5-8s)

			expect(edit.totalDuration).toBe(5);
		});

		it("is undoable - clip restored on undo", async () => {
			edit.deleteClip(0, 0);

			const { tracks: afterDelete } = getEditState(edit);
			expect(afterDelete[0].length).toBe(1);

			await edit.undo();
			// Flush microtask queue - undo is async internally due to DeleteTrackCommand
			await Promise.resolve();

			const { tracks: afterUndo } = getEditState(edit);
			expect(afterUndo[0].length).toBe(2);
		});

		it("prevents deletion of the last clip in the document", async () => {
			// Inner beforeEach added a video clip, so we have 2 clips.
			// Delete the video to leave only the initial image clip.
			edit.deleteClip(0, 1);

			const { tracks: before } = getEditState(edit);
			expect(before[0].length).toBe(1);

			// Attempt to delete the last remaining clip — should be prevented
			edit.deleteClip(0, 0);

			const { tracks: after } = getEditState(edit);
			expect(after[0].length).toBe(1);
		});

		it("handles non-existent track gracefully", async () => {
			expect(() => edit.deleteClip(99, 0)).not.toThrow();
		});

		it("handles non-existent clip gracefully", async () => {
			expect(() => edit.deleteClip(0, 99)).not.toThrow();
		});
	});

	describe("command results", () => {
		it("deleteClip resolves noop when deleting the only clip", async () => {
			// Only the initial image clip exists at this point
			const result = await edit.deleteClip(0, 0);

			expect(result).toEqual({ status: "noop", message: "Cannot delete the last clip" });
			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(1);
		});

		it("deleteClip resolves success when another clip remains", async () => {
			await edit.addClip(0, createVideoClip(0, 5));

			const result = await edit.deleteClip(0, 0);

			expect(result.status).toBe("success");
		});

		it("deleteClip resolves noop for a missing position", async () => {
			expect(await edit.deleteClip(99, 0)).toMatchObject({ status: "noop" });
			expect(await edit.deleteClip(0, 99)).toMatchObject({ status: "noop" });
		});

		it("deleteClipById resolves noop for an unknown id", async () => {
			const result = await edit.deleteClipById("not-a-real-clip-id");

			expect(result).toEqual({ status: "noop", message: "No clip with id not-a-real-clip-id" });
		});

		it("updateClipById resolves noop for an unknown id", async () => {
			const result = await edit.updateClipById("not-a-real-clip-id", {});

			expect(result).toMatchObject({ status: "noop" });
		});

		it("addClip resolves success", async () => {
			const result = await edit.addClip(0, createVideoClip(0, 5));

			expect(result.status).toBe("success");
		});

		it("deleteTrack resolves noop when deleting the last track", async () => {
			const result = await edit.deleteTrack(0);

			expect(result).toEqual({ status: "noop", message: "Cannot delete the last track" });
		});

		it("undo resolves noop when the history is empty", async () => {
			// load() builds the initial timeline without going through the command queue
			expect(await edit.undo()).toEqual({ status: "noop", message: "Nothing to undo" });
		});

		it("undo resolves the undone command's outcome", async () => {
			await edit.addClip(0, createVideoClip(0, 5));

			expect((await edit.undo()).status).toBe("success");
			expect(await edit.undo()).toEqual({ status: "noop", message: "Nothing to undo" });
		});

		it("redo resolves noop when there is nothing to redo", async () => {
			const result = await edit.redo();

			expect(result).toEqual({ status: "noop", message: "Nothing to redo" });
		});

		it("redo resolves the re-applied command's outcome", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			await edit.undo();

			expect((await edit.redo()).status).toBe("success");
			expect(await edit.redo()).toEqual({ status: "noop", message: "Nothing to redo" });
		});

		it("moveClipById resolves noop for an unknown id", async () => {
			const result = await edit.moveClipById("not-a-real-clip-id", 0);

			expect(result).toEqual({ status: "noop", message: "No clip with id not-a-real-clip-id" });
		});

		it("deleteClipById resolves success for a real clip", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			const doc = (edit as unknown as { document: { getClipId(t: number, c: number): string | null } }).document;
			const id = doc.getClipId(0, 1);
			expect(id).toBeTruthy();

			expect((await edit.deleteClipById(id as string)).status).toBe("success");
		});

		it("moves a legacy text-to-speech merge binding through generation, undo and redo", async () => {
			const mergedEdit = new Edit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "text-to-speech", text: "Hello {{ NAME }}", voice: "Matthew" },
									start: 0,
									length: 1
								}
							]
						}
					]
				},
				merge: [{ find: "NAME", replace: "Derk" }],
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await mergedEdit.load();
			const clip = mergedEdit.getEdit({ includeIds: true }).timeline.tracks[0]?.clips[0] as Clip & { id: string };
			installGenerator(mergedEdit, async () => ({ url: "https://cdn.example.com/speech.mp3" }));

			await mergedEdit.generateClip(clip.id);
			expect(mergedEdit.getEdit().timeline.tracks[0]?.clips[0]?.asset).toMatchObject({
				type: "audio",
				prompt: "Hello {{ NAME }}"
			});
			expect(mergedEdit.getResolvedClip(0, 0)?.asset).toMatchObject({ prompt: "Hello Derk" });

			await mergedEdit.undo();
			expect(mergedEdit.getEdit().timeline.tracks[0]?.clips[0]?.asset).toMatchObject({
				type: "text-to-speech",
				text: "Hello {{ NAME }}"
			});

			await mergedEdit.redo();
			expect(mergedEdit.getEdit().timeline.tracks[0]?.clips[0]?.asset).toMatchObject({
				type: "audio",
				prompt: "Hello {{ NAME }}"
			});
			mergedEdit.dispose();
		});

		it("moves a legacy text-to-speech voice binding into options", async () => {
			const mergedEdit = new Edit({
				timeline: {
					tracks: [{ clips: [{ asset: { type: "text-to-speech", text: "Hello", voice: "{{ VOICE }}" }, start: 0, length: 1 }] }]
				},
				merge: [{ find: "VOICE", replace: "Joanna" }],
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await mergedEdit.load();
			const clip = mergedEdit.getEdit({ includeIds: true }).timeline.tracks[0]?.clips[0] as Clip & { id: string };
			installGenerator(mergedEdit, async () => ({ url: "https://cdn.example.com/speech.mp3" }));

			await mergedEdit.generateClip(clip.id);

			expect(mergedEdit.getEdit().timeline.tracks[0]?.clips[0]?.asset).toMatchObject({
				type: "audio",
				options: { voice: "{{ VOICE }}" }
			});
			expect(mergedEdit.getResolvedClip(0, 0)?.asset).toMatchObject({ options: { voice: "Joanna" } });
			expect(mergedEdit.getDocument()?.getClipBinding(clip.id, "asset.options.voice")?.placeholder).toBe("{{ VOICE }}");
			mergedEdit.dispose();
		});

		it("moves a legacy image-to-video src binding into options.inputSrc", async () => {
			const mergedEdit = new Edit({
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image-to-video", src: "{{ IMAGE }}", prompt: "orbit left" }, start: 0, length: 1 }]
						}
					]
				},
				merge: [{ find: "IMAGE", replace: "https://cdn.example.com/in.jpg" }],
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await mergedEdit.load();
			const clip = mergedEdit.getEdit({ includeIds: true }).timeline.tracks[0]?.clips[0] as Clip & { id: string };
			installGenerator(mergedEdit, async () => ({ url: "https://cdn.example.com/out.mp4" }));

			await mergedEdit.generateClip(clip.id);

			expect(mergedEdit.getEdit().timeline.tracks[0]?.clips[0]?.asset).toMatchObject({
				type: "video",
				src: "https://cdn.example.com/out.mp4",
				options: { inputSrc: "{{ IMAGE }}" }
			});
			expect(mergedEdit.getResolvedClip(0, 0)?.asset).toMatchObject({
				options: { inputSrc: "https://cdn.example.com/in.jpg" }
			});
			expect(mergedEdit.getDocument()?.getClipBinding(clip.id, "asset.options.inputSrc")?.placeholder).toBe("{{ IMAGE }}");
			mergedEdit.dispose();
		});

		it("reports a refused write as a failed generation", async () => {
			const refusedEdit = new Edit({
				timeline: { tracks: [{ clips: [{ asset: { type: "image", prompt: "a red apple" }, start: 0, length: 1 }] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			} as never);
			await refusedEdit.load();
			const clip = refusedEdit.getEdit({ includeIds: true }).timeline.tracks[0]?.clips[0] as Clip & { id: string };
			installGenerator(refusedEdit, async () => ({ url: "https://cdn.example.com/out.png" }));

			const completed: string[] = [];
			refusedEdit.getInternalEvents().on(EditEvent.ClipGenerationCompleted, ({ clipId }) => completed.push(clipId));
			refusedEdit.use({ name: "lock", setup: studio => studio.actions.onTransaction({ veto: () => "The edit is locked" }) });

			await refusedEdit.generateClip(clip.id);

			expect(refusedEdit.getClipGenerationState(clip.id)).toEqual({ status: "failed", error: "The edit is locked" });
			expect(completed).toEqual([]);
			refusedEdit.dispose();
		});

		it("aborts in-flight generation when the clip is deleted by position", async () => {
			await edit.addClip(0, { asset: { type: "image", prompt: "a red apple" }, start: 0, length: 5 } as never);
			let aborted = false;
			installGenerator(
				edit,
				({ signal }) =>
					new Promise((_resolve, reject) => {
						signal.addEventListener("abort", () => {
							aborted = true;
							reject(new Error("aborted"));
						});
					})
			);
			const doc = (edit as unknown as { document: { getClipId(t: number, c: number): string | null } }).document;
			const id = doc.getClipId(0, 1) as string;

			const pending = edit.generateClip(id);
			expect(edit.getClipGenerationState(id)?.status).toBe("generating");

			await edit.deleteClip(0, 1);
			await pending;

			expect(aborted).toBe(true);
			expect(edit.getClipGenerationState(id)).toBeUndefined();
		});

		it("updateClip resolves success and noop by position", async () => {
			expect((await edit.updateClip(0, 0, { fit: "contain" })).status).toBe("success");
			expect(await edit.updateClip(0, 99, {})).toMatchObject({ status: "noop" });
		});

		it("deleteTrack resolves success when another track remains", async () => {
			await edit.addTrack(1, { clips: [createVideoClip(0, 5)] });

			expect((await edit.deleteTrack(1)).status).toBe("success");
		});

		it("setOutputSize resolves a command outcome", async () => {
			expect((await edit.setOutputSize(1280, 720)).status).toBe("success");
		});

		it("deleteClip returns the requested clip's outcome when a luma matte shares the track", async () => {
			// Track 0: [image (initial), luma, video]
			await edit.addClip(0, { asset: { type: "luma", src: "https://example.com/matte.mp4" }, start: 0, length: 5 });
			await edit.addClip(0, createVideoClip(0, 5));

			// Deleting the video (a content clip) removes the track's luma first, then the video —
			// the resolved outcome is the video's
			const result = await edit.deleteClip(0, 2);

			expect(result.status).toBe("success");
			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(1);
		});

		it("deleteClip refuses atomically when the content clip with a luma is the last one", async () => {
			// Track 0: [image (initial), luma] — the image is the last content clip
			await edit.addClip(0, { asset: { type: "luma", src: "https://example.com/matte.mp4" }, start: 0, length: 5 });

			// The deletion is refused up front: the luma must NOT be deleted as a side
			// effect of a refused operation
			const result = await edit.deleteClip(0, 0);

			expect(result).toEqual({ status: "noop", message: "Cannot delete the last clip" });
			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(2);
		});

		describe("luma pairs on one track", () => {
			const luma = (start: number, length: number): Clip => ({ asset: { type: "luma", src: "https://example.com/matte.mp4" }, start, length });
			const clipIds = (trackIdx: number) => getEditState(edit).tracks[trackIdx].map(player => (player as { clipId: string }).clipId);
			/** Every event from here on */
			const hear = (): string[] => {
				const heard: string[] = [];
				Object.values(EditEvent).forEach(name => edit.events.on(name, () => heard.push(name)));
				return heard;
			};

			it("deleting a content clip removes only its own luma, by relation", async () => {
				// LB spans A and B equally, so only the relation says it belongs to B
				await edit.addTrack(1, { clips: [createImageClip(0, 2), luma(0, 2), createVideoClip(2, 2), luma(0, 4)] });
				const [a, la, b, lb] = clipIds(1);
				edit.setLumaContentRelationship(la, a);
				edit.setLumaContentRelationship(lb, b);

				const result = await edit.deleteClip(1, 2);

				expect(result.status).toBe("success");
				expect(clipIds(1)).toEqual([a, la]);
			});

			it("deleting a content clip removes only its own luma, by time overlap", async () => {
				await edit.addTrack(1, { clips: [createImageClip(0, 2), luma(0, 2), createVideoClip(2, 2), luma(2, 2)] });
				const [a, la] = clipIds(1);

				await edit.deleteClip(1, 2);

				expect(clipIds(1)).toEqual([a, la]);
			});

			// The matte spans both clips equally, so only the relation says it belongs to the second
			describe.each([
				["before", 1, 2],
				["after", 2, 1]
			])("a matte %s its clip on the track", (_, matteAt, clipAt) => {
				let ids: { clip: string; matte: string };
				let heard: string[];
				const state = () => ({ edit: edit.getEdit({ includeIds: true }), attached: lumaOf(edit, ids.clip) });

				beforeEach(async () => {
					const pair = [createVideoClip(2, 2), luma(0, 4)];
					await edit.addTrack(1, { clips: [createImageClip(0, 2), ...(matteAt < clipAt ? pair.reverse() : pair)] });
					ids = { clip: clipIds(1)[clipAt], matte: clipIds(1)[matteAt] };
					edit.setLumaContentRelationship(ids.matte, ids.clip);
					heard = [];
					edit.events.on(EditEvent.ClipDeleted, () => heard.push("deleted"));
					edit.events.on(EditEvent.EditChanged, ({ source }) => heard.push(source));
				});

				it("goes with it as one step, and comes back attached", async () => {
					const before = state();

					expect(await edit.deleteClip(1, clipAt)).toEqual({ status: "success" });
					const after = state();
					expect([clipIds(1).length, heard]).toEqual([1, ["deleted", "deleted", "deleteClip"]]);
					expect(after.attached).toBeNull();

					await edit.undo();
					expect(state()).toEqual(before);
					await edit.redo();
					expect(state()).toEqual(after);
					await edit.undo();
					expect(state()).toEqual(before);
				});

				it.each(["clip", "matte"] as const)("stays with it when a plugin keeps the %s", async kept => {
					edit.use({
						name: "keeper",
						setup: context =>
							context.actions.onTransaction({
								veto: ({ clips }) => (clips.some(({ id, after }) => id === ids[kept] && !after) ? "Kept" : undefined)
							})
					});
					const before = state();

					expect(await edit.deleteClip(1, clipAt)).toEqual({ status: "noop", message: expect.stringContaining("Kept") });

					expect(state()).toEqual(before);
					expect(heard).toEqual([]);
					// The last step is still the one before it
					await edit.undo();
					expect(edit.getEdit().timeline.tracks).toHaveLength(1);
				});
			});

			it("a matte stays with its clip when the clip can't go", async () => {
				// The matte ends last, so the edit is shorter once it's gone
				const linked = [createImageClip(0, 2), createVideoClip(2, 2), luma(0, 9), createImageClip(0, 1)];
				Object.assign(linked[0], { alias: "first", length: "alias://last" });
				Object.assign(linked[3], { alias: "last", start: "auto" });
				await edit.addTrack(1, { clips: linked });
				const [, clip, matte] = clipIds(1);
				edit.setLumaContentRelationship(matte, clip);
				const { clipErrors } = edit as unknown as { clipErrors: Map<string, unknown> };
				clipErrors.set("1-3", { error: "It has no picture", assetType: "image" });
				const before = edit.getEdit({ includeIds: true });
				const heard = hear();

				await expect(edit.deleteClip(1, 1)).rejects.toThrow("Circular alias reference");

				expect(edit.getEdit({ includeIds: true })).toEqual(before);
				expect(lumaOf(edit, clip)).toBe(matte);
				expect([edit.totalDuration, [...clipErrors.keys()]]).toEqual([9, ["1-3"]]);
				// The duration is told as it changes, and the matte's new player is a stand-in that can't load
				expect(heard.filter(name => name !== EditEvent.DurationChanged && name !== EditEvent.ClipLoadFailed)).toEqual([]);
			});

			describe("deleted from a busy queue", () => {
				const fade = () => edit.updateClip(0, 0, { opacity: 0.5 });
				const last = { status: "noop", message: "Cannot delete the last clip" };

				it("a clip whose neighbour goes first stays, with its matte, as the last one", async () => {
					await edit.loadEdit({
						...edit.getEdit(),
						timeline: { tracks: [{ clips: [createImageClip(0, 2), luma(0, 2), createVideoClip(2, 2)] }] }
					});
					const [clip, matte] = clipIds(0);
					const heard = hear();

					const results = await Promise.all([fade(), edit.deleteClip(0, 2), edit.deleteClip(0, 0)]);

					expect(results).toEqual([{ status: "success" }, { status: "success" }, last]);
					expect([clipIds(0), edit.getEdit().timeline.tracks[0]!.clips[0]!.opacity]).toEqual([[clip, matte], 0.5]);
					expect(heard.filter(name => name !== EditEvent.DurationChanged)).toEqual([
						EditEvent.ClipUpdated,
						EditEvent.EditChanged,
						EditEvent.ClipDeleted,
						EditEvent.EditChanged
					]);
					await edit.undo();
					await edit.undo();
					expect([clipIds(0).length, edit.canUndo]).toEqual([3, false]);
				});

				it("a clip stays when it's a transaction hook that deletes it", async () => {
					await edit.addClip(0, createImageClip(1, 1));
					const deletes: Promise<unknown>[] = [];
					edit.use({
						name: "acme",
						setup: context =>
							context.actions.onTransaction({
								veto: () => {
									deletes.push(edit.deleteClip(0, 1).catch(String));
								}
							})
					});
					await fade();

					expect(await Promise.all(deletes)).toEqual([expect.stringContaining("A transaction hook can't change the edit")]);
					expect(clipIds(0)).toHaveLength(2);
				});

				it("a clip deleted twice goes once, with its matte", async () => {
					await edit.loadEdit({
						...edit.getEdit(),
						timeline: { tracks: [{ clips: [createImageClip(0, 9)] }, { clips: [createImageClip(0, 2), luma(0, 2)] }] }
					});
					const heard = hear();

					const results = await Promise.all([fade(), edit.deleteClip(1, 0), edit.deleteClip(1, 0)]);

					expect(results).toEqual([{ status: "success" }, { status: "success" }, { status: "noop", message: "No track at index 1" }]);
					expect(edit.getEdit().timeline.tracks.map(({ clips }) => clips.length)).toEqual([1]);
					expect(heard).toEqual([
						EditEvent.ClipUpdated,
						EditEvent.EditChanged,
						EditEvent.ClipDeleted,
						EditEvent.TrackRemoved,
						EditEvent.ClipDeleted,
						EditEvent.EditChanged
					]);
					await edit.undo();
					await edit.undo();
					expect([edit.getEdit().timeline.tracks.length, edit.canUndo]).toEqual([2, false]);
				});
			});

			it("a matte that was another kind of clip for a while masks the clip it's over", async () => {
				await edit.addTrack(1, { clips: [createImageClip(0, 2), luma(0, 2), createVideoClip(2, 2)] });
				const [first, matte, second] = clipIds(1);
				edit.setLumaContentRelationship(matte, first);

				await edit.updateClip(1, 1, { asset: { type: "image", src: "https://example.com/image.jpg" } });
				await edit.updateClip(1, 1, { start: 2 });
				const { trackIndex, clipIndex } = edit.getClipPositionById(matte)!;
				await edit.updateClip(trackIndex, clipIndex, { asset: { type: "luma", src: "https://example.com/matte.mp4" } });
				expect([lumaOf(edit, first), lumaOf(edit, second)]).toEqual([null, matte]);

				await edit.deleteClip(1, clipIds(1).indexOf(second));

				expect(clipIds(1)).toEqual([first]);
			});

			it.each<[string, (id: string) => TransactionHooks]>([
				["a plugin", () => ({ veto: () => "Kept" })],
				["the edit, for what a plugin adds,", id => ({ append: () => [{ id, updates: { start: "alias://nope" } as object }] })]
			])("a matte that %s keeps from being another kind of clip stays with its own", async (_, hooks) => {
				await edit.addTrack(1, { clips: [createImageClip(0, 2), createVideoClip(2, 2), luma(0, 4)] });
				const [, clip, matte] = clipIds(1);
				edit.setLumaContentRelationship(matte, clip);
				edit.use({ name: "keeper", setup: studio => studio.actions.onTransaction(hooks(clip)) });

				await edit.updateClip(1, 2, { asset: { type: "image", src: "https://example.com/image.jpg" } }).catch(() => {});

				expect([edit.getClip(1, 2)?.asset.type, lumaOf(edit, clip)]).toEqual(["luma", matte]);
			});

			it("a matte turned into another kind of clip isn't one", async () => {
				await edit.addTrack(1, { clips: [createImageClip(0, 2), luma(0, 2)] });
				const [clip, matte] = clipIds(1);
				edit.setLumaContentRelationship(matte, clip);

				await edit.updateClip(1, 1, { asset: { type: "image", src: "https://example.com/image.jpg" } });

				expect(lumaOf(edit, clip)).toBeNull();
			});
		});
	});

	describe("asset generation", () => {
		it("notifies internal UI when generator configuration changes", () => {
			const changed = jest.fn();
			edit.getInternalEvents().on(InternalEvent.AssetGeneratorChanged, changed);

			installGenerator(edit, async () => ({ url: "https://cdn.example.com/out.png" }), {
				models: [
					{
						model: "flux-schnell",
						type: "image",
						options: { type: "object", properties: {}, additionalProperties: false }
					}
				]
			});

			expect(changed).toHaveBeenCalledTimes(1);
		});

		type DocLookup = { document: { getClipId(t: number, c: number): string | null } };
		const clipIdAt = (target: Edit, t: number, c: number) => (target as unknown as DocLookup).document.getClipId(t, c) as string;

		const PROMPT_CLIP = { asset: { type: "image", prompt: "a red apple" }, start: 0, length: 5 };

		/** Registers a handler that only ever settles by being aborted. */
		function blockingGenerator(target: Edit) {
			const seen = { aborted: false };
			installGenerator(
				target,
				({ signal }) =>
					new Promise((_resolve, reject) => {
						signal.addEventListener("abort", () => {
							seen.aborted = true;
							reject(new Error("aborted"));
						});
					})
			);
			return seen;
		}

		it("drops generation when the whole track is deleted", async () => {
			await edit.addClip(1, PROMPT_CLIP as never);
			const seen = blockingGenerator(edit);
			const id = clipIdAt(edit, 1, 0);

			const pending = edit.generateClip(id);
			expect(edit.getClipGenerationState(id)?.status).toBe("generating");

			await edit.deleteTrack(1);
			await pending;

			expect(seen.aborted).toBe(true);
			expect(edit.getClipGenerationState(id)).toBeUndefined();
		});

		it("drops generation when the clip's addition is undone", async () => {
			await edit.addClip(0, PROMPT_CLIP as never);
			const seen = blockingGenerator(edit);
			const id = clipIdAt(edit, 0, 1);

			const pending = edit.generateClip(id);
			expect(edit.getClipGenerationState(id)?.status).toBe("generating");

			await edit.undo();
			await pending;

			expect(seen.aborted).toBe(true);
			expect(edit.getClipGenerationState(id)).toBeUndefined();
		});

		it("drops generation when the edit is reloaded", async () => {
			await edit.addClip(0, PROMPT_CLIP as never);
			const seen = blockingGenerator(edit);
			const id = clipIdAt(edit, 0, 1);

			const pending = edit.generateClip(id);
			expect(edit.getClipGenerationState(id)?.status).toBe("generating");

			await edit.loadEdit({
				timeline: {
					tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/other.jpg" }, start: 0, length: 2 }] }]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			} as never);
			await pending;

			expect(seen.aborted).toBe(true);
			expect(edit.getClipGenerationState(id)).toBeUndefined();
		});

		it("keeps generation running when the deletion is refused", async () => {
			const solo = new Edit({
				timeline: { tracks: [{ clips: [PROMPT_CLIP] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			} as never);
			await solo.load();
			const seen = blockingGenerator(solo);
			const id = clipIdAt(solo, 0, 0);

			const pending = solo.generateClip(id);
			expect((await solo.deleteClip(0, 0)).status).toBe("noop");

			expect(seen.aborted).toBe(false);
			expect(solo.getClipGenerationState(id)?.status).toBe("generating");

			solo.dispose();
			await pending;
		});

		it("hands the generator a prompt with merge fields resolved", async () => {
			const templated = new Edit({
				timeline: {
					tracks: [{ clips: [{ asset: { type: "image", prompt: "an illustration of {{ SUBJECT }}" }, start: 0, length: 1 }] }]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "SUBJECT", replace: "a red apple" }]
			} as never);
			await templated.load();

			let received: string | undefined;
			installGenerator(templated, async ({ asset }) => {
				received = (asset as { prompt?: string }).prompt;
				return { url: "https://cdn/out.png" };
			});

			const doc = (templated as unknown as { document: { getClipId(t: number, c: number): string | null } }).document;
			await templated.generateClip(doc.getClipId(0, 0) as string);

			expect(received).toBe("an illustration of a red apple");
			templated.dispose();
		});
	});

	describe("updateClip()", () => {
		beforeEach(async () => {
			await edit.addClip(0, createTextClip(0, 5, "Original"));
		});

		it("merges partial updates with existing config", async () => {
			const clipBefore = edit.getClip(0, 1);
			expect((clipBefore?.asset as { text: string }).text).toBe("Original");

			edit.updateClip(0, 1, {
				asset: { type: "text", text: "Updated" }
			});

			const clipAfter = edit.getClip(0, 1);
			expect((clipAfter?.asset as { text: string }).text).toBe("Updated");
		});

		it("emits clip:updated event with previous/current", async () => {
			emitSpy.mockClear();

			edit.updateClip(0, 1, {
				opacity: 0.5
			});

			expect(emitSpy).toHaveBeenCalledWith(
				"clip:updated",
				expect.objectContaining({
					previous: expect.anything(),
					current: expect.anything()
				})
			);
		});

		it("gives a clip an asset of another type, without what only the old type holds", async () => {
			const video = { type: "video", src: "https://example.com/beach.mp4", trim: 2 } as const;
			await edit.addClip(0, { ...createVideoClip(5, 2), asset: video });
			const id = edit.getClipId(0, 2)!;
			const words = { type: "text", text: "Hello" } as const;

			expect(await edit.updateClipById(id, { asset: words })).toEqual({ status: "success" });
			expect(edit.getClipById(id)?.asset).toEqual(words);

			await edit.undo();
			expect(edit.getClipById(id)?.asset).toEqual(video);
			await edit.updateClipById(id, { asset: { type: "luma" } } as object);
			expect(edit.getClipById(id)?.asset).toEqual({ ...video, type: "luma" });
		});

		it("says so when nothing changed, and adds no undo step", async () => {
			const id = edit.getClipId(0, 1)!;
			await edit.updateClipById(id, { opacity: 0.5 });

			expect(await edit.updateClipById(id, { opacity: 0.5, transition: undefined })).toEqual({ status: "noop", message: "Nothing changed" });

			await edit.undo();
			expect(edit.getClipById(id)?.opacity).toBeUndefined();
		});

		it("rejects a value the clip can't take, and leaves the clip as it was", async () => {
			const id = edit.getClipId(0, 1)!;
			const failed = jest.fn();

			await edit.updateClipById(id, { opacity: "loud" } as object).catch(failed);

			expect(failed).toHaveBeenCalledTimes(1);
			expect(edit.getClipById(id)?.opacity).toBeUndefined();
		});

		it("is undoable - restores original config on undo", async () => {
			edit.updateClip(0, 1, {
				asset: { type: "text", text: "Changed" }
			});

			const clipChanged = edit.getClip(0, 1);
			expect((clipChanged?.asset as { text: string }).text).toBe("Changed");

			await edit.undo();

			const clipRestored = edit.getClip(0, 1);
			expect((clipRestored?.asset as { text: string }).text).toBe("Original");
		});

		it("handles position updates", async () => {
			edit.updateClip(0, 1, {
				position: "topLeft"
			});

			const clip = edit.getClip(0, 1);
			expect(clip?.position).toBe("topLeft");
		});

		it("handles offset updates", async () => {
			edit.updateClip(0, 1, {
				offset: { x: 0.1, y: -0.2 }
			});

			const clip = edit.getClip(0, 1);
			expect(clip?.offset?.x).toBe(0.1);
			expect(clip?.offset?.y).toBe(-0.2);
		});

		it("warns for non-existent clip", async () => {
			const warnSpy = jest.spyOn(console, "warn").mockImplementation();

			edit.updateClip(99, 99, { opacity: 0.5 });

			expect(warnSpy).toHaveBeenCalled();
			warnSpy.mockRestore();
		});
	});

	describe("track management", () => {
		beforeEach(async () => {
			await edit.addClip(0, createVideoClip(0, 3));
			await edit.addClip(0, createImageClip(3, 2));
			await edit.addClip(1, createTextClip(0, 4, "Track 2"));
		});

		it("getClip returns correct clip configuration", async () => {
			const clip = edit.getClip(0, 1);
			expect(clip?.asset?.type).toBe("video");

			const clip2 = edit.getClip(0, 2);
			expect(clip2?.asset?.type).toBe("image");

			const clip3 = edit.getClip(1, 0);
			expect(clip3?.asset?.type).toBe("text");
		});

		it("getClip returns null for invalid indices", async () => {
			expect(edit.getClip(-1, 0)).toBeNull();
			expect(edit.getClip(0, -1)).toBeNull();
			expect(edit.getClip(99, 0)).toBeNull();
			expect(edit.getClip(0, 99)).toBeNull();
		});

		it("getPlayerClip returns player instance", async () => {
			const player = edit.getPlayerClip(0, 1);
			expect(player).not.toBeNull();
			expect(player?.clipConfiguration.asset?.type).toBe("video");
		});

		it("getTrack returns track configuration", async () => {
			const track = edit.getTrack(0);
			expect(track).not.toBeNull();
			expect(track?.clips.length).toBe(3);
		});

		it("getTrack returns null for invalid index", async () => {
			expect(edit.getTrack(99)).toBeNull();
		});
	});

	describe("defensive copies from public getters", () => {
		it("getClipById returns a copy — freezing it does not break in-place document updates", () => {
			const clipId = edit.getClipId(0, 0);
			expect(clipId).not.toBeNull();

			// Hosts may store returned clips in state that deep-freezes (e.g. immer autoFreeze).
			// A transaction writes the stored clip in place (the canvas resize/drag path),
			// so a leaked live reference would make this throw "object is not extensible".
			Object.freeze(edit.getClipById(clipId!));

			expect(() => edit.beginTransaction().update(clipId!, { width: 100, height: 100 })).not.toThrow();
			expect(edit.getClipById(clipId!)?.width).toBe(100);
		});

		it("getClip returns a copy detached from live player state", () => {
			const copy = edit.getClip(0, 0);
			expect(copy).not.toBeNull();
			(copy as { start?: number }).start = 999;

			expect(edit.getClip(0, 0)?.start).not.toBe(999);
		});

		it("getTrack returns copies of clip configurations", () => {
			const track = edit.getTrack(0);
			expect(track).not.toBeNull();
			(track!.clips[0] as { start?: number }).start = 999;

			expect(edit.getTrack(0)?.clips[0]?.start).not.toBe(999);
		});
	});

	describe("mute", () => {
		it("keeps a clip's mute through load and export", async () => {
			const mutedEdit = new Edit({
				timeline: {
					tracks: [
						{
							clips: [
								{
									asset: { type: "audio", src: "https://example.com/voice.mp3", mute: { words: ["bob"], sound: "bleep" } },
									start: 0,
									length: 5
								}
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await mutedEdit.load();

			expect(mutedEdit.getEdit().timeline.tracks[0]?.clips[0]?.asset).toMatchObject({
				mute: { words: ["bob"], sound: "bleep" }
			});
			mutedEdit.dispose();
		});
	});

	describe("clip operations undo integration", () => {
		it("addClip undo removes the added clip", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			expect(edit.getClip(0, 1)).not.toBeNull();

			await edit.undo();
			edit.update(0, ms(0)); // Process disposal

			expect(edit.getClip(0, 1)).toBeNull();
		});

		it("deleteClip undo restores clip", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			edit.deleteClip(0, 1);
			expect(edit.getClip(0, 1)).toBeNull();

			await edit.undo();
			// Flush microtask queue - undo is async internally due to DeleteTrackCommand
			await Promise.resolve();

			expect(edit.getClip(0, 1)).not.toBeNull();
		});

		it("updateClip undo restores original configuration", async () => {
			await edit.addClip(0, createTextClip(0, 5, "Before"));

			edit.updateClip(0, 1, {
				asset: { type: "text", text: "After" }
			});
			expect((edit.getClip(0, 1)?.asset as { text: string }).text).toBe("After");

			await edit.undo();

			expect((edit.getClip(0, 1)?.asset as { text: string }).text).toBe("Before");
		});

		it("multiple operations can be undone in sequence", async () => {
			await edit.addClip(0, createVideoClip(0, 3));
			await edit.addClip(0, createImageClip(3, 2));

			const { tracks: withThree } = getEditState(edit);
			expect(withThree[0].length).toBe(3);

			await edit.undo(); // Undo second add
			edit.update(0, ms(0));

			const { tracks: withTwo } = getEditState(edit);
			expect(withTwo[0].length).toBe(2);

			await edit.undo(); // Undo first add
			edit.update(0, ms(0));

			const { tracks: withOne } = getEditState(edit);
			expect(withOne[0].length).toBe(1);
		});

		it("redo re-applies undone operations", async () => {
			await edit.addClip(0, createVideoClip(0, 5));

			await edit.undo();
			edit.update(0, ms(0));
			expect(edit.getClip(0, 1)).toBeNull();

			await edit.redo();

			expect(edit.getClip(0, 1)).not.toBeNull();
		});
	});

	describe("copy/paste operations", () => {
		beforeEach(async () => {
			await edit.addClip(0, createVideoClip(0, 5));
		});

		it("copyClip stores clip configuration", async () => {
			expect(edit.hasCopiedClip()).toBe(false);

			edit.copyClip(0, 0);

			expect(edit.hasCopiedClip()).toBe(true);
		});

		it("copyClip mirrors the clip to the OS clipboard as JSON", async () => {
			// eslint-disable-next-line @typescript-eslint/no-require-imports, global-require
			const { writeSystemClipboardText } = require("@core/clipboard/system-clipboard") as { writeSystemClipboardText: jest.Mock };
			writeSystemClipboardText.mockClear();

			// Index 1 = the video clip added in the inner beforeEach (index 0 is the image from the outer beforeEach).
			edit.copyClip(0, 1);

			expect(writeSystemClipboardText).toHaveBeenCalledTimes(1);
			const written = writeSystemClipboardText.mock.calls[0][0] as string;
			const parsed = JSON.parse(written);
			expect(parsed.asset.type).toBe("video");
			// id must be stripped — pasted clip will get a fresh one.
			expect(parsed.id).toBeUndefined();
		});

		it("copyClip emits clip:copied event", async () => {
			emitSpy.mockClear();

			edit.copyClip(0, 0);

			expect(emitSpy).toHaveBeenCalledWith(
				"clip:copied",
				expect.objectContaining({
					trackIndex: 0,
					clipIndex: 0
				})
			);
		});

		it("pasteClip adds clip at playhead position", async () => {
			edit.copyClip(0, 0);
			edit.playbackTime = sec(5); // 5 seconds

			await edit.pasteClip();

			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(3);

			// The pasted clip should start at playhead time
			const pastedClip = edit.getClip(0, 2);
			expect(pastedClip?.start).toBe(5); // 5 seconds
		});

		it("pasteClip does nothing without copied clip", async () => {
			const { tracks: before } = getEditState(edit);
			const countBefore = before[0].length;

			edit.pasteClip(); // No copied clip

			const { tracks: after } = getEditState(edit);
			expect(after[0].length).toBe(countBefore);
		});

		it("pasteClip lands on a new top track when paste would overlap on the source track", async () => {
			edit.copyClip(0, 0);
			edit.playbackTime = sec(2); // overlaps with the video clip at 0-5

			const { tracks: before } = getEditState(edit);
			const trackCountBefore = before.length;
			const sourceCountBefore = before[0].length;

			await edit.pasteClip();

			const { tracks: after } = getEditState(edit);
			// New track inserted at the top (index 0); original tracks shift down.
			expect(after.length).toBe(trackCountBefore + 1);
			// New top track holds only the pasted clip.
			expect(after[0].length).toBe(1);
			// Original track is now at index 1, untouched.
			expect(after[1].length).toBe(sourceCountBefore);
		});

		it("undoing a paste that created a new track reverses both as one atomic step", async () => {
			edit.copyClip(0, 0);
			edit.playbackTime = sec(2); // forces overlap → insert-track path

			const { tracks: beforePaste } = getEditState(edit);
			const trackCountBeforePaste = beforePaste.length;

			await edit.pasteClip();
			expect(getEditState(edit).tracks.length).toBe(trackCountBeforePaste + 1);

			// Single undo should reverse both the track creation and the clip add.
			await edit.undo();

			const { tracks: afterUndo } = getEditState(edit);
			expect(afterUndo.length).toBe(trackCountBeforePaste);
			expect(afterUndo[0].length).toBe(beforePaste[0].length);
		});

		it("undoing a paste clears the selection if the pasted clip was selected", async () => {
			edit.copyClip(0, 0);
			edit.playbackTime = sec(5); // non-overlap path; pastes onto same track
			await edit.pasteClip();

			const pastedIdx = getEditState(edit).tracks[0].length - 1;
			edit.selectClip(0, pastedIdx);
			expect(edit.isClipSelected(0, pastedIdx)).toBe(true);

			await edit.undo();

			// Without the fix, selection would still reference the disposed player
			// and the canvas selection handles would linger over the gone clip.
			expect(edit.getSelectedClipInfo()).toBeNull();
		});

		it("pasteClip stays on the source track when there is no overlap", async () => {
			edit.copyClip(0, 0);
			edit.playbackTime = sec(5); // touches end of original; non-overlapping

			const { tracks: before } = getEditState(edit);
			const trackCountBefore = before.length;
			const sourceCountBefore = before[0].length;

			await edit.pasteClip();

			const { tracks: after } = getEditState(edit);
			expect(after.length).toBe(trackCountBefore);
			expect(after[0].length).toBe(sourceCountBefore + 1);
		});

		describe("duplicateClip", () => {
			const lengths = () => getEditState(edit).tracks.map(track => track.length);

			it("copies the clip to straight after its end, on its own track, as a new clip", async () => {
				await edit.duplicateClip(0, 1);

				expect(lengths()).toEqual([3]);
				expect(edit.getClip(0, 2)).toMatchObject({ start: 5, length: 5, asset: { type: "video" } });
				expect(edit.getDocumentClip(0, 2)).not.toMatchObject({ id: (edit.getDocumentClip(0, 1) as { id?: string }).id });
			});

			it("lands on a new top track when the copy would overlap, as one undo step", async () => {
				await edit.duplicateClip(0, 0);

				expect(lengths()).toEqual([1, 2]);
				expect(edit.getClip(0, 0)).toMatchObject({ start: 1, length: 1, asset: { type: "image" } });

				await edit.undo();
				expect(lengths()).toEqual([2]);
			});

			it("leaves the copied clip, and the OS clipboard, alone", async () => {
				// eslint-disable-next-line @typescript-eslint/no-require-imports, global-require
				const { writeSystemClipboardText } = require("@core/clipboard/system-clipboard") as { writeSystemClipboardText: jest.Mock };
				writeSystemClipboardText.mockClear();
				expect(edit.hasCopiedClip()).toBe(false);

				await edit.duplicateClip(0, 1);
				expect(edit.hasCopiedClip()).toBe(false);

				edit.copyClip(0, 0);
				writeSystemClipboardText.mockClear();
				await edit.duplicateClip(0, 2);
				expect(writeSystemClipboardText).not.toHaveBeenCalled();
				edit.playbackTime = sec(20);
				await edit.pasteClip();
				expect(edit.getClip(0, 4)).toMatchObject({ start: 20, asset: { type: "image" } });
			});

			it("does not copy the clip's luma matte", async () => {
				await edit.addClip(0, { asset: { type: "luma", src: "https://example.com/matte.mp4" }, start: 0, length: 5 });

				await edit.duplicateClip(0, 1);

				const mattes = getEditState(edit)
					.tracks.flat()
					.filter(player => (player as { playerType: PlayerType }).playerType === PlayerType.Luma);
				expect(mattes).toHaveLength(1);
			});

			it("does nothing for a clip that isn't there", async () => {
				await expect(edit.duplicateClip(3, 0)).resolves.toBeUndefined();

				expect(lengths()).toEqual([2]);
			});
		});

		it("pasteClip remints alias so resolve does not throw Duplicate alias", async () => {
			// Index 1 = video from inner beforeEach
			await edit.updateClip(0, 1, { alias: "VOICEOVER" } as Partial<Clip>);
			edit.copyClip(0, 1);
			edit.playbackTime = sec(5);

			await expect(edit.pasteClip()).resolves.toEqual({ status: "success" });

			const original = edit.getDocumentClip(0, 1) as { alias?: string } | null;
			expect(original?.alias).toBe("VOICEOVER");

			const pasted = edit.getDocumentClip(0, 2) as { alias?: string; id?: string } | null;
			expect(pasted).not.toBeNull();
			expect(pasted?.alias).toBeDefined();
			expect(pasted?.alias).not.toBe("VOICEOVER");
			expect(pasted?.alias).toMatch(/^source_[\da-f]{8}$/i);
		});

		it("addClipFromJson remints alias that would collide with an existing clip", async () => {
			await edit.updateClip(0, 1, { alias: "VOICEOVER" } as Partial<Clip>);
			const source = edit.getDocumentClip(0, 1) as Clip;
			const payload = structuredClone(source) as Clip & { id?: string; alias?: string };
			payload.alias = "VOICEOVER";
			payload.id = "should-be-stripped";
			payload.start = 5;

			await expect(edit.addClipFromJson(payload)).resolves.toEqual({ status: "success" });

			const original = edit.getDocumentClip(0, 1) as { alias?: string } | null;
			expect(original?.alias).toBe("VOICEOVER");

			const pasted = edit.getDocumentClip(0, 2) as { alias?: string } | null;
			expect(pasted?.alias).toBeDefined();
			expect(pasted?.alias).not.toBe("VOICEOVER");
		});
	});

	describe("addSvgClip()", () => {
		const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 16 16"><path d="M0 0L16 16"/></svg>';

		it("inserts an svg-typed clip at the playhead with fit:contain by default", async () => {
			edit.playbackTime = sec(3);
			await edit.addSvgClip(ICON_SVG);

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			expect(clip?.asset?.type).toBe("svg");
			expect(clip?.fit).toBe("contain");
			expect(clip?.start).toBe(3);
			expect(clip?.length).toBe(5);
		});

		it("populates clip width/height from the SVG's intrinsic dimensions", async () => {
			await edit.addSvgClip(ICON_SVG);

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			expect(clip?.width).toBe(100);
			expect(clip?.height).toBe(100);
		});

		it("strips <script> elements from the SVG before insertion", async () => {
			const dirty = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect/></svg>';
			await edit.addSvgClip(dirty);

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			const src = (clip?.asset as { src?: string } | undefined)?.src ?? "";
			expect(src).not.toMatch(/<script/i);
			expect(src).toMatch(/<rect/);
		});

		it("strips on* event-handler attributes from the SVG before insertion", async () => {
			const dirty = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><rect onclick="evil()"/></svg>';
			await edit.addSvgClip(dirty);

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			const src = (clip?.asset as { src?: string } | undefined)?.src ?? "";
			expect(src).not.toMatch(/onload=/i);
			expect(src).not.toMatch(/onclick=/i);
		});

		it("honours opts.trackIndex, opts.start, and opts.length overrides", async () => {
			await edit.addSvgClip(ICON_SVG, {
				trackIndex: 1,
				start: sec(7),
				length: sec(2)
			});

			const tracks = edit.getTracks();
			expect(tracks.length).toBeGreaterThanOrEqual(2);
			const clip = edit.getClip(1, tracks[1].length - 1);
			expect(clip?.start).toBe(7);
			expect(clip?.length).toBe(2);
		});

		it("falls back to a new top track when the playhead-time range overlaps an existing clip", async () => {
			await edit.addClip(0, createVideoClip(0, 10));

			const trackCountBefore = edit.getTracks().length;
			edit.playbackTime = sec(2); // overlaps with [0, 10]

			await edit.addSvgClip(ICON_SVG);

			const after = edit.getTracks();
			expect(after.length).toBe(trackCountBefore + 1);
			// New top track holds the SVG; original track shifted down.
			expect(after[0].length).toBe(1);
		});

		it("undoing an SVG paste that created a new track reverses both as one atomic step", async () => {
			await edit.addClip(0, createVideoClip(0, 10));
			edit.playbackTime = sec(2); // forces overlap → insert-track path

			const trackCountBefore = edit.getTracks().length;
			await edit.addSvgClip(ICON_SVG);
			expect(edit.getTracks().length).toBe(trackCountBefore + 1);

			await edit.undo();

			expect(edit.getTracks().length).toBe(trackCountBefore);
		});
	});

	describe("addClipFromJson()", () => {
		const validClip = {
			asset: { type: "image" as const, src: "https://example.com/x.jpg" },
			start: 0,
			length: 4,
			fit: "contain" as const
		};

		it("inserts a clip from a Clip object, stripping id", async () => {
			await edit.addClipFromJson({ ...validClip, id: "should-be-stripped" } as unknown as Parameters<typeof edit.addClipFromJson>[0]);

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			expect(clip?.asset?.type).toBe("image");
			// Document assigns a fresh id different from the input one.
			expect((clip as { id?: string }).id).not.toBe("should-be-stripped");
		});

		it("inserts a clip from a JSON string", async () => {
			await edit.addClipFromJson(JSON.stringify(validClip));

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			expect(clip?.asset?.type).toBe("image");
			expect(clip?.length).toBe(4);
		});

		it("rejects when the JSON string is invalid clip JSON", async () => {
			await expect(edit.addClipFromJson("{ not valid json")).rejects.toThrow(/invalid clip JSON/i);
			await expect(edit.addClipFromJson('{"foo": "bar"}')).rejects.toThrow(/invalid clip JSON/i);
		});

		it("respects the JSON's start by default", async () => {
			edit.playbackTime = sec(99);
			await edit.addClipFromJson({ ...validClip, start: 3 } as unknown as Parameters<typeof edit.addClipFromJson>[0]);

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			expect(clip?.start).toBe(3);
		});

		it("opts.start overrides the JSON's start (paste-flow behaviour)", async () => {
			await edit.addClipFromJson(validClip as unknown as Parameters<typeof edit.addClipFromJson>[0], { start: sec(7) });

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			expect(clip?.start).toBe(7);
		});

		it("falls back to a new top track when paste would overlap", async () => {
			await edit.addClip(0, createVideoClip(0, 10));
			const trackCountBefore = edit.getTracks().length;

			await edit.addClipFromJson({ ...validClip, start: 2, length: 3 } as unknown as Parameters<typeof edit.addClipFromJson>[0]);

			expect(edit.getTracks().length).toBe(trackCountBefore + 1);
			expect(edit.getTracks()[0].length).toBe(1);
		});

		it("sanitises embedded SVG src for parity with addSvgClip", async () => {
			const svgClipJson = {
				asset: { type: "svg" as const, src: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect/></svg>' },
				start: 0,
				length: 3,
				fit: "contain" as const
			};

			await edit.addClipFromJson(svgClipJson as unknown as Parameters<typeof edit.addClipFromJson>[0]);

			const clip = edit.getClip(0, edit.getTracks()[0].length - 1);
			const src = (clip?.asset as { src?: string } | undefined)?.src ?? "";
			expect(src).not.toMatch(/<script/i);
		});
	});

	describe("addTracksFromJson()", () => {
		const multiClipTrack = {
			clips: [
				{ asset: { type: "image" as const, src: "https://example.com/a.jpg" }, start: 0, length: 4 },
				{ asset: { type: "image" as const, src: "https://example.com/b.jpg" }, start: 4, length: 3 }
			]
		};

		it("inserts a single multi-clip track as one new top track at the playhead", async () => {
			edit.playbackTime = sec(10);
			const trackCountBefore = edit.getTracks().length;

			await edit.addTracksFromJson(JSON.stringify(multiClipTrack));

			const after = edit.getTracks();
			expect(after.length).toBe(trackCountBefore + 1);
			// New top track holds both clips of the source.
			expect(after[0].length).toBe(2);
			// Earliest source clip anchors at playhead 10; second offset by +4 → 14.
			const starts = after[0].map(p => p.getStart()).sort((a, b) => a - b);
			expect(starts).toEqual([10, 14]);
		});

		it("inserts multiple tracks as multiple new top tracks, source order preserved", async () => {
			const trackA = { clips: [{ asset: { type: "image" as const, src: "x" }, start: 0, length: 5 }] };
			const trackB = { clips: [{ asset: { type: "image" as const, src: "y" }, start: 0, length: 3 }] };
			edit.playbackTime = sec(0);
			const trackCountBefore = edit.getTracks().length;

			await edit.addTracksFromJson(JSON.stringify([trackA, trackB]));

			const after = edit.getTracks();
			expect(after.length).toBe(trackCountBefore + 2);
			// Source order: trackA → after[0], trackB → after[1].
			expect((after[0][0].clipConfiguration.asset as { src?: string }).src).toBe("x");
			expect((after[1][0].clipConfiguration.asset as { src?: string }).src).toBe("y");
		});

		it("accepts comma-separated track fragments by auto-wrapping in [...]", async () => {
			const trackA = JSON.stringify({ clips: [{ asset: { type: "image" as const, src: "x" }, start: 0, length: 5 }] });
			const trackB = JSON.stringify({ clips: [{ asset: { type: "image" as const, src: "y" }, start: 0, length: 3 }] });
			edit.playbackTime = sec(0);
			const trackCountBefore = edit.getTracks().length;

			// User-pasted comma fragment from a tracks array.
			await edit.addTracksFromJson(`${trackA},${trackB}`);

			expect(edit.getTracks().length).toBe(trackCountBefore + 2);
		});

		it("preserves relative timing across multiple tracks (global earliest anchors at playhead)", async () => {
			const trackA = { clips: [{ asset: { type: "image" as const, src: "x" }, start: 2, length: 3 }] };
			const trackB = { clips: [{ asset: { type: "image" as const, src: "y" }, start: 7, length: 2 }] };
			edit.playbackTime = sec(20);

			await edit.addTracksFromJson(JSON.stringify([trackA, trackB]));

			// Global min start was 2 → anchored at 20 (offset +18). Other clip at 7 → 25.
			const after = edit.getTracks();
			const newTrackClips = [...after[0], ...after[1]];
			const starts = newTrackClips.map(p => p.getStart()).sort((a, b) => a - b);
			expect(starts).toEqual([20, 25]);
		});

		it("works for the user-reported single-clip track shape", async () => {
			const richTextTrack = {
				clips: [
					{
						asset: {
							type: "rich-text" as const,
							text: "Roboto w100",
							font: { family: "Roboto", weight: 100, size: 22, color: "#000088" }
						},
						start: 0,
						length: 5,
						width: 540,
						height: 60,
						offset: { x: -0.3, y: -0.44 }
					}
				]
			};

			await edit.addTracksFromJson(JSON.stringify(richTextTrack));

			const richTextClips = edit
				.getTracks()
				.flat()
				.filter(p => p.clipConfiguration.asset?.type === "rich-text");
			expect(richTextClips).toHaveLength(1);
		});

		it("works for the user-reported two-track comma fragment", async () => {
			const fragment = `{
				"clips": [{
					"asset": { "type": "rich-text", "text": "Roboto w100", "font": { "family": "Roboto", "weight": 100, "size": 22, "color": "#000088" } },
					"start": 0, "length": 5, "width": 540, "height": 60, "offset": { "x": -0.30, "y": -0.44 }
				}]
			},
			{
				"clips": [{
					"asset": { "type": "rich-text", "text": "Roboto w200", "font": { "family": "Roboto", "weight": 200, "size": 22, "color": "#000088" } },
					"start": 0, "length": 5, "width": 540, "height": 60, "offset": { "x": -0.30, "y": -0.37 }
				}]
			}`;
			const trackCountBefore = edit.getTracks().length;

			await edit.addTracksFromJson(fragment);

			expect(edit.getTracks().length).toBe(trackCountBefore + 2);
		});

		it("works for the user-reported two-track comma fragment WITH a trailing comma", async () => {
			// User copied two tracks out of a `tracks: [...]` array; the trailing
			// comma after the last `}` is the separator that came along.
			const fragment = `{
				"clips": [{
					"asset": { "type": "rich-text", "text": "Roboto w100", "font": { "family": "Roboto", "weight": 100, "size": 22, "color": "#000088" } },
					"start": 0, "length": 5, "width": 540, "height": 60, "offset": { "x": -0.30, "y": -0.44 }
				}]
			},
			{
				"clips": [{
					"asset": { "type": "rich-text", "text": "Roboto w200", "font": { "family": "Roboto", "weight": 200, "size": 22, "color": "#000088" } },
					"start": 0, "length": 5, "width": 540, "height": 60, "offset": { "x": -0.30, "y": -0.37 }
				}]
			},`;
			const trackCountBefore = edit.getTracks().length;

			await edit.addTracksFromJson(fragment);

			expect(edit.getTracks().length).toBe(trackCountBefore + 2);
		});

		it("undo reverses a multi-track paste atomically in ONE step", async () => {
			const trackA = { clips: [{ asset: { type: "image" as const, src: "x" }, start: 0, length: 5 }] };
			const trackB = { clips: [{ asset: { type: "image" as const, src: "y" }, start: 0, length: 3 }] };
			const trackCountBefore = edit.getTracks().length;

			await edit.addTracksFromJson(JSON.stringify([trackA, trackB]));
			expect(edit.getTracks().length).toBe(trackCountBefore + 2);

			// Single undo must remove BOTH pasted tracks.
			await edit.undo();

			expect(edit.getTracks().length).toBe(trackCountBefore);
		});

		it("undo reverses a multi-track multi-clip paste atomically in ONE step", async () => {
			const trackA = {
				clips: [
					{ asset: { type: "image" as const, src: "x1" }, start: 0, length: 2 },
					{ asset: { type: "image" as const, src: "x2" }, start: 2, length: 2 }
				]
			};
			const trackB = {
				clips: [
					{ asset: { type: "image" as const, src: "y1" }, start: 0, length: 3 },
					{ asset: { type: "image" as const, src: "y2" }, start: 3, length: 1 },
					{ asset: { type: "image" as const, src: "y3" }, start: 4, length: 2 }
				]
			};
			const trackCountBefore = edit.getTracks().length;

			await edit.addTracksFromJson(JSON.stringify([trackA, trackB]));
			expect(edit.getTracks().length).toBe(trackCountBefore + 2);

			// Single undo removes BOTH tracks and ALL 5 clips.
			await edit.undo();

			expect(edit.getTracks().length).toBe(trackCountBefore);
		});

		it("rejects when the input is not a valid tracks JSON", async () => {
			await expect(edit.addTracksFromJson("{ not valid json")).rejects.toThrow(/invalid tracks JSON/i);
			await expect(edit.addTracksFromJson('{"foo": "bar"}')).rejects.toThrow(/invalid tracks JSON/i);
			// Clip-shaped JSON must also reject.
			await expect(edit.addTracksFromJson('{"asset":{"type":"image","src":"x"},"start":0,"length":5}')).rejects.toThrow(/invalid tracks JSON/i);
		});
	});

	describe("pasting from the clipboard while playing", () => {
		const image = { asset: { type: "image", src: "https://example.com/x.jpg" }, start: 0, length: 1 };

		// The read waits on the system Paste prompt while playback runs on
		const readLate = (read: () => Promise<string | null>, value: string | null): void => {
			jest.mocked(read).mockImplementationOnce(async () => {
				edit.playbackTime = sec(9);
				return value;
			});
		};

		beforeEach(() => {
			edit.playbackTime = sec(3);
		});

		it("lands clip JSON where Paste was pressed", async () => {
			readLate(readSystemClipboardText, JSON.stringify(image));
			await pasteFromClipboard(edit, () => false);
			expect(edit.getClip(0, 1)?.start).toBe(3);
		});

		it("lands tracks JSON where Paste was pressed", async () => {
			readLate(readSystemClipboardText, JSON.stringify([{ clips: [image] }]));
			await pasteFromClipboard(edit, () => false);
			expect(edit.getClip(0, 0)?.start).toBe(3);
		});

		it("lands an SVG where Paste was pressed", async () => {
			readLate(readSvgFromClipboardItems, '<svg xmlns="http://www.w3.org/2000/svg"/>');
			await pasteFromClipboard(edit, () => false);
			expect(edit.getClip(0, 1)?.start).toBe(3);
		});

		it("lands the copied clip where Paste was pressed", async () => {
			edit.copyClip(0, 0);
			const paste = jest.spyOn(edit, "pasteClip");
			readLate(readSystemClipboardText, null);
			await pasteFromClipboard(edit, () => false);
			await paste.mock.results[0].value;
			expect(edit.getClip(0, 1)?.start).toBe(3);
		});

		it.each<[string, () => void]>([
			["clip JSON", () => readLate(readSystemClipboardText, JSON.stringify(image))],
			[
				"clip JSON over another clip",
				() => {
					edit.playbackTime = sec(0);
					readLate(readSystemClipboardText, JSON.stringify(image));
				}
			],
			["tracks JSON", () => readLate(readSystemClipboardText, JSON.stringify([{ clips: [image] }]))],
			["an SVG", () => readLate(readSvgFromClipboardItems, '<svg xmlns="http://www.w3.org/2000/svg"/>')],
			["the copied clip", () => edit.copyClip(0, 0)]
		])("says why a plugin refused %s", async (_, copy) => {
			copy();
			edit.use({ name: "acme", setup: studio => studio.actions.onTransaction({ veto: () => "Locked by Acme" }) });

			expect(await pasteFromClipboard(edit, () => false)).toEqual({ status: "noop", message: "Locked by Acme" });
		});

		const wrapAdd = (wrapper: ActionWrapper<{ clip: Clip }>): void => {
			readLate(readSystemClipboardText, JSON.stringify(image));
			edit.use({ name: "acme", setup: studio => studio.actions.wrap("clip.add", wrapper) });
		};

		it("a wrap of clip.add changes a pasted clip, in one undo step", async () => {
			const before = edit.getEdit();
			wrapAdd(add => ({ ...add, run: payload => add.run({ ...payload, clip: { ...payload.clip, opacity: 0.5 } }) }));
			const refused = await edit.actions.run("clip.paste", undefined);
			const [, pasted] = edit.getEdit().timeline.tracks[0].clips;
			await edit.undo();

			expect([refused, pasted, edit.getEdit(), edit.canUndo]).toEqual([undefined, { ...image, start: 3, opacity: 0.5 }, before, false]);
		});

		it("a wrap of clip.add refuses a pasted clip with its own reason", async () => {
			wrapAdd(add => ({ ...add, can: () => "Only photos of ours" }));

			expect(await edit.actions.run("clip.paste", undefined)).toBe("Only photos of ours");
		});
	});

	describe("selection operations", () => {
		beforeEach(async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			await edit.addClip(1, createImageClip(0, 3));
		});

		it("selectClip updates selected clip", async () => {
			expect(edit.isClipSelected(0, 0)).toBe(false);

			edit.selectClip(0, 0);

			expect(edit.isClipSelected(0, 0)).toBe(true);
			expect(edit.isClipSelected(1, 0)).toBe(false);
		});

		it("selectClip deselects previous selection", async () => {
			edit.selectClip(0, 0);
			expect(edit.isClipSelected(0, 0)).toBe(true);

			edit.selectClip(1, 0);

			expect(edit.isClipSelected(0, 0)).toBe(false);
			expect(edit.isClipSelected(1, 0)).toBe(true);
		});

		it("clearSelection clears selected clip", async () => {
			edit.selectClip(0, 0);
			expect(edit.isClipSelected(0, 0)).toBe(true);

			edit.clearSelection();

			expect(edit.isClipSelected(0, 0)).toBe(false);
		});

		it("getSelectedClipInfo returns correct info", async () => {
			expect(edit.getSelectedClipInfo()).toBeNull();

			edit.selectClip(1, 0);

			const info = edit.getSelectedClipInfo();
			expect(info).not.toBeNull();
			expect(info?.trackIndex).toBe(1);
			expect(info?.clipIndex).toBe(0);
		});
	});

	describe("duration calculations", () => {
		it("totalDuration reflects longest track", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			await edit.addClip(1, createImageClip(0, 8));

			expect(edit.totalDuration).toBe(8);
		});

		it("duration updates when clips change", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			expect(edit.totalDuration).toBe(5);

			await edit.addClip(0, createVideoClip(5, 3));
			expect(edit.totalDuration).toBe(8);

			edit.deleteClip(0, 2); // Delete longest clip (video 5-8s)
			expect(edit.totalDuration).toBe(5);
		});

		it("duration reflects initial clip", async () => {
			expect(edit.totalDuration).toBe(1);
		});
	});

	describe("AddClipCommand export state sync", () => {
		// Note: The tests below call loadEdit which starts with this clip,
		// then add more clips on top. Test assertions account for this.
		const baseEdit = {
			timeline: {
				tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/base.jpg" }, start: 0, length: 1 }] }] as { clips: ResolvedClip[] }[]
			},
			output: { format: "mp4" as const, fps: 25 as const, size: { width: 1920, height: 1080 } }
		};

		it("tracks clip state after addClip", async () => {
			// Load an initial edit (has 1 base image clip)
			await edit.loadEdit(baseEdit);

			const clip = createVideoClip(1, 5); // Start after base clip
			await edit.addClip(0, clip);

			// Verify added clip is tracked (appended at index 1)
			const player = edit.getPlayerClip(0, 1);
			expect(player).not.toBeNull();
			expect(player?.clipConfiguration.asset?.type).toBe("video");
		});

		it("removes clip state on undo", async () => {
			// Load an initial edit (has 1 base image clip)
			await edit.loadEdit(baseEdit);

			const clip = createVideoClip(1, 5);
			await edit.addClip(0, clip);

			// Verify added clip exists (appended at index 1)
			expect(edit.getPlayerClip(0, 1)).not.toBeNull();

			await edit.undo();
			edit.update(0, ms(0)); // Process disposal

			// Verify added clip is removed (base clip still at index 0)
			expect(edit.getPlayerClip(0, 1)).toBeNull();
			// Base clip should still exist
			expect(edit.getPlayerClip(0, 0)).not.toBeNull();
		});

		it("tracks multiple clips after addClip", async () => {
			await edit.loadEdit(baseEdit); // 1 base clip

			await edit.addClip(0, createVideoClip(1, 3));
			await edit.addClip(0, createImageClip(4, 2));

			// Verify all 3 clips are tracked (1 base + 2 added)
			const { tracks } = getEditState(edit);
			expect(tracks[0]).toHaveLength(3);
		});

		it("maintains state across multiple undo operations", async () => {
			await edit.loadEdit(baseEdit); // 1 base clip

			await edit.addClip(0, createVideoClip(1, 3));
			await edit.addClip(0, createImageClip(4, 2));

			const { tracks: withThree } = getEditState(edit);
			expect(withThree[0]).toHaveLength(3); // 1 base + 2 added

			await edit.undo(); // Undo second add
			edit.update(0, ms(0));

			const { tracks: withTwo } = getEditState(edit);
			expect(withTwo[0]).toHaveLength(2); // 1 base + 1 added

			await edit.undo(); // Undo first add
			edit.update(0, ms(0));

			const { tracks: withOne } = getEditState(edit);
			expect(withOne[0]).toHaveLength(1); // Just base clip
		});
	});

	describe("edge cases", () => {
		it("handles rapid add/delete cycles", async () => {
			for (let i = 0; i < 5; i += 1) {
				await edit.addClip(0, createVideoClip(i, 1)); // eslint-disable-line no-await-in-loop -- Sequential adds are intentional for this test
			}

			const { tracks: withSix } = getEditState(edit);
			expect(withSix[0].length).toBe(6);

			for (let i = 4; i >= 0; i -= 1) {
				await edit.deleteClip(0, i); // eslint-disable-line no-await-in-loop -- Sequential deletes are intentional for this test
			}

			// One clip remains (guard prevents deleting last clip)
			const { tracks: withOne } = getEditState(edit);
			expect(withOne[0].length).toBe(1);
		});

		it("handles updates to deleted clips gracefully", async () => {
			await edit.addClip(0, createVideoClip(0, 5));
			edit.deleteClip(0, 1);

			// Should not throw when updating a non-existent clip index
			const warnSpy = jest.spyOn(console, "warn").mockImplementation();
			edit.updateClip(0, 1, { opacity: 0.5 });
			warnSpy.mockRestore();
		});

		it("maintains track integrity across operations", async () => {
			await edit.addClip(0, createVideoClip(0, 2));
			await edit.addClip(0, createImageClip(2, 2));
			await edit.addClip(0, createTextClip(4, 2, "Test"));

			// Delete middle added clip (image at index 2)
			edit.deleteClip(0, 2);

			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(3);

			// Initial image clip at index 0
			expect(edit.getClip(0, 0)?.asset?.type).toBe("image");
			// Added video clip at index 1
			expect(edit.getClip(0, 1)?.asset?.type).toBe("video");
			// Text clip shifted from index 3 to index 2
			expect(edit.getClip(0, 2)?.asset?.type).toBe("text");
		});
	});

	describe("generation status", () => {
		type Provider = jest.Mock<ReturnType<GenerationStatusProvider>, [GenerationStatusRequest]>;

		const promptEdit = async (clip: Record<string, unknown>, merge: { find: string; replace: string }[] = []) => {
			const e = new Edit({
				timeline: { tracks: [{ clips: [{ start: 0, length: 4, ...clip }] }] },
				...(merge.length ? { merge } : {}),
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			} as never);
			await e.load();
			const status: Provider = jest.fn();
			e.registerGenerationStatus(status);
			return { e, status };
		};

		const configs = (status: Provider) => status.mock.calls.map(([{ signal: _signal, ...config }]) => config);
		const flush = () =>
			new Promise<void>(resolve => {
				setTimeout(resolve, 0);
			});

		it("describes the selected clip's configuration on selection", async () => {
			const { e, status } = await promptEdit({
				asset: { type: "audio", prompt: "hello", model: "polly-neural", options: { voice: "Matthew" } }
			});
			e.selectClip(0, 0);
			expect(configs(status)).toEqual([
				{
					asset: expect.objectContaining({ type: "audio", prompt: "hello", model: "polly-neural", options: { voice: "Matthew" } }),
					clipId: e.getClipId(0, 0),
					type: "audio",
					model: "polly-neural",
					options: { voice: "Matthew" },
					length: 4,
					prompt: "hello"
				}
			]);
		});

		it("passes the complete resolved asset for quoting and refreshes legacy voice changes", async () => {
			const { e, status } = await promptEdit({ asset: { type: "text-to-speech", text: "{{ WORDS }}", voice: "Joanna" } }, [
				{ find: "WORDS", replace: "hello" }
			]);
			e.selectClip(0, 0);
			const clipId = e.getClipId(0, 0)!;
			expect(status.mock.calls.at(-1)?.[0]).toMatchObject({ asset: { type: "text-to-speech", text: "hello", voice: "Joanna" } });
			const previous = status.mock.calls.at(-1)![0];
			await e.updateClipById(clipId, { asset: { type: "text-to-speech", text: "{{ WORDS }}", voice: "Matthew" } } as never);
			expect(previous.signal.aborted).toBe(true);
			expect(status.mock.calls.at(-1)?.[0]).toMatchObject({ asset: { voice: "Matthew", text: "hello" } });
		});

		it("resolves merge fields in the prompt", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a {{ THING }}" } }, [{ find: "THING", replace: "cat" }]);
			e.selectClip(0, 0);
			expect(configs(status)[0]).toMatchObject({ prompt: "a cat" });
		});

		it("reads a text-to-speech prompt from the text field and reports audio", async () => {
			const { e, status } = await promptEdit({ asset: { type: "text-to-speech", text: "say this", voice: "Matthew" } });
			e.selectClip(0, 0);
			expect(configs(status)[0]).toMatchObject({ type: "audio", prompt: "say this" });
		});

		it("omits model when the clip has none and reports empty options", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			e.selectClip(0, 0);
			const [config] = configs(status);
			expect(config).not.toHaveProperty("model");
			expect(config.options).toEqual({});
		});

		it("reports undefined length for auto", async () => {
			const { e, status } = await promptEdit({ asset: { type: "video", prompt: "pan" }, length: "auto" });
			e.selectClip(0, 0);
			expect(configs(status)[0]).toHaveProperty("length", undefined);
		});

		it("reports resolved seconds for end", async () => {
			const e = new Edit({
				timeline: {
					tracks: [
						{ clips: [{ asset: { type: "video", prompt: "pan" }, start: 2, length: "end" }] },
						{ clips: [{ asset: { type: "image", src: "https://cdn/x.png" }, start: 0, length: 10 }] }
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			} as never);
			await e.load();
			const status: Provider = jest.fn();
			e.registerGenerationStatus(status);
			e.selectClip(0, 0);
			expect(configs(status)[0].length).toBe(8);
		});

		it("asks again when the selected clip's option changes and not otherwise", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat", model: "m", options: { resolution: "1K" } } });
			e.selectClip(0, 0);
			await e.updateClip(0, 0, { asset: { options: { resolution: "2K" } } } as never);
			await e.updateClip(0, 0, { start: 1 } as never); // no config field touched
			expect(configs(status).map(c => c.options)).toEqual([{ resolution: "1K" }, { resolution: "2K" }]);
		});

		it("asks nothing for a clip without a prompt", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", src: "https://cdn/x.png" } });
			e.selectClip(0, 0);
			expect(configs(status)).toHaveLength(0);
		});

		it("asks nothing after the selection is cleared", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			e.selectClip(0, 0);
			e.clearSelection();
			await e.updateClip(0, 0, { asset: { prompt: "a dog" } } as never);
			expect(configs(status)).toHaveLength(1);
		});

		it("asks again when the clip is re-selected", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			e.selectClip(0, 0);
			e.clearSelection();
			e.selectClip(0, 0);
			expect(configs(status).map(c => c.prompt)).toEqual(["a cat", "a cat"]);
		});

		it("asks again when a live merge field value edit changes the prompt", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a {{ THING }}" } }, [{ find: "THING", replace: "cat" }]);
			e.selectClip(0, 0);
			e.updateMergeFieldValueLive("THING", "dog");
			expect(configs(status).map(c => c.prompt)).toEqual(["a cat", "a dog"]);
		});

		it("describes the selection immediately when the internal hook is registered", async () => {
			const e = new Edit({
				timeline: { tracks: [{ clips: [{ asset: { type: "image", prompt: "a cat" }, start: 0, length: 4 }] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			} as never);
			await e.load();
			e.selectClip(0, 0);
			const status: Provider = jest.fn();
			e.registerGenerationStatus(status);
			expect(configs(status).map(c => c.prompt)).toEqual(["a cat"]);
		});

		it("shows the provider's answer for the selected clip and announces it", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			status.mockReturnValue({ text: "0.5 credits" });
			const spy = jest.spyOn(e.getInternalEvents(), "emit");
			e.selectClip(0, 0);
			const clipId = e.getClipId(0, 0) ?? "";
			expect(e.getGenerationStatus(clipId)).toEqual({ text: "0.5 credits" });
			expect(spy).toHaveBeenCalledWith(InternalEvent.GenerationStatusChanged, { clipId });
		});

		it("awaits an asynchronous answer", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			status.mockResolvedValue({ text: "later" });
			e.selectClip(0, 0);
			expect(e.getGenerationStatus(e.getClipId(0, 0) ?? "")).toMatchObject({ pending: true });
			await flush();
			expect(e.getGenerationStatus(e.getClipId(0, 0) ?? "")).toEqual({ text: "later" });
		});

		it("discards an answer that arrives after the configuration changed", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			let resolveFirst!: (value: GenerationStatus) => void;
			status
				.mockImplementationOnce(
					() =>
						new Promise<GenerationStatus>(resolve => {
							resolveFirst = resolve;
						})
				)
				.mockReturnValueOnce({ text: "second" });
			e.selectClip(0, 0);
			await e.updateClip(0, 0, { asset: { prompt: "a dog" } } as never);
			resolveFirst({ text: "first" });
			await flush();
			expect(e.getGenerationStatus(e.getClipId(0, 0) ?? "")).toEqual({ text: "second" });
			expect(status.mock.calls[0][0].signal.aborted).toBe(true);
		});

		it("clears the line for undefined and on deselection", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			status.mockReturnValueOnce({ text: "shown" }).mockReturnValueOnce(undefined);
			e.selectClip(0, 0);
			const clipId = e.getClipId(0, 0) ?? "";
			expect(e.getGenerationStatus(clipId)).toEqual({ text: "shown" });
			await e.updateClip(0, 0, { asset: { prompt: "a dog" } } as never);
			expect(e.getGenerationStatus(clipId)).toBeUndefined();
			status.mockReturnValue({ text: "again" });
			e.clearSelection();
			e.selectClip(0, 0);
			expect(e.getGenerationStatus(clipId)).toEqual({ text: "again" });
			e.clearSelection();
			expect(e.getGenerationStatus(clipId)).toBeUndefined();
		});

		it("treats a throwing provider as no answer", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			status.mockImplementation(() => {
				throw new Error("boom");
			});
			e.selectClip(0, 0);
			expect(e.getGenerationStatus(e.getClipId(0, 0) ?? "")).toBeUndefined();
			expect(warn).toHaveBeenCalledWith("Generation status: boom");
			warn.mockRestore();
		});

		it("ignores stale cleanup and clears the current provider on removal", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			e.selectClip(0, 0);
			const removeOld = e.registerGenerationStatus(status);
			const replacement = jest.fn(() => ({ text: "new" }));
			const remove = e.registerGenerationStatus(replacement);
			removeOld();
			const clipId = e.getClipId(0, 0) ?? "";
			expect(e.getGenerationStatus(clipId)).toEqual({ text: "new" });
			remove();
			expect(e.getGenerationStatus(clipId)).toBeUndefined();
			await e.updateClip(0, 0, { asset: { prompt: "changed" } } as never);
			expect(replacement).toHaveBeenCalledTimes(1);
		});

		it("isolates generated options from status provider mutations", async () => {
			const { e, status } = await promptEdit({
				asset: { type: "image", prompt: "a cat", options: { resolution: "1K", imageUrls: ["https://cdn/reference.png"] } }
			});
			status.mockImplementation(({ options }) => {
				Object.assign(options, { resolution: "4K" });
				(options["imageUrls"] as string[]).push("https://cdn/extra.png");
				return { text: "estimated" };
			});
			let generatedOptions: unknown;
			installGenerator(e, async ({ asset }) => {
				generatedOptions = asset["options"];
				return { url: "https://cdn/out.png" };
			});
			e.selectClip(0, 0);
			await e.generateClip(e.getClipId(0, 0)!);
			expect(generatedOptions).toEqual({ resolution: "1K", imageUrls: ["https://cdn/reference.png"] });
			e.dispose();
		});

		it("aborts a pending answer on dispose", async () => {
			const { e, status } = await promptEdit({ asset: { type: "image", prompt: "a cat" } });
			status.mockImplementation(() => new Promise<GenerationStatus>(() => {}));
			e.selectClip(0, 0);
			e.dispose();
			expect(status.mock.calls[0][0].signal.aborted).toBe(true);
		});
	});
});

// A ducking clip's `duck.under` must only name aliases that exist. Deleting the clips it ducks under, or pasting it
// somewhere they are missing, has to prune those references, and undo has to put the original `duck` back.
describe("duck references", () => {
	const VOICE = "https://example.com/voice.mp3";
	const PASTED = "https://example.com/pasted.mp3";

	const audio = (src: string, extra: Record<string, unknown> = {}) => ({ type: "audio" as const, src, ...extra });
	const image = (start: number): Clip => ({ asset: { type: "image", src: "https://example.com/i.jpg" }, start, length: 1 }) as Clip;
	const voice = (alias: string, src = VOICE): Clip => ({ alias, asset: audio(src), start: 0, length: 5 }) as Clip;
	const bed = (src: string, duck: unknown, start: number | string = 0): Clip =>
		({ asset: audio(src, { volume: 0.8, duck }), start, length: 10 }) as Clip;

	let edit: Edit;

	async function load(...tracks: Clip[][]): Promise<void> {
		edit = new Edit({
			timeline: { tracks: tracks.map(clips => ({ clips })) },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	}

	/** The document's clips, which is the model the server validates. */
	const docClips = (): Clip[] =>
		edit
			.getDocument()!
			.getTimeline()
			.tracks.flatMap(track => track.clips);
	const byAsset = (src: string): Clip => docClips().find(clip => (clip.asset as { src?: string }).src === src)!;
	const duckOf = (src: string): unknown => (byAsset(src).asset as { duck?: unknown }).duck;

	beforeEach(() => {
		// The level service would try to fetch and decode the example URLs.
		jest.spyOn(DuckLevelService.prototype, "refresh").mockImplementation(() => undefined);
	});

	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	describe("deleting clips that are ducked under", () => {
		// Track 0 keeps an image so deleting the voice leaves the track, and the edit, alive.
		const MUSIC_A = "https://example.com/a.mp3";
		const MUSIC_B = "https://example.com/b.mp3";

		it("removes the deleted alias from every duck.under", async () => {
			await load(
				[voice("voice"), image(5)],
				[bed(MUSIC_A, { under: ["alias://voice", "alias://other"] })],
				[bed(MUSIC_B, { under: ["alias://other", "alias://voice"], volume: 0.2 })],
				[voice("other", "https://example.com/other.mp3")]
			);

			await edit.deleteClip(0, 0);

			expect(duckOf(MUSIC_A)).toEqual({ under: ["alias://other"] });
			expect(duckOf(MUSIC_B)).toEqual({ under: ["alias://other"], volume: 0.2 });
		});

		it("drops duck when the last reference goes", async () => {
			await load([voice("voice"), image(5)], [bed(MUSIC_A, { under: "alias://voice", volume: 0.2 })]);

			await edit.deleteClip(0, 0);

			const { asset } = byAsset(MUSIC_A);
			expect("duck" in asset).toBe(false);
			expect(asset).toMatchObject({ type: "audio", src: MUSIC_A, volume: 0.8 });
		});

		it("undo restores the whole duck object", async () => {
			const kept = { under: ["alias://voice", "alias://other"], volume: 0.2 };
			const dropped = { under: "alias://voice", volume: 0.3 };
			await load([voice("voice"), image(5)], [bed(MUSIC_A, kept)], [bed(MUSIC_B, dropped)], [voice("other", "https://example.com/other.mp3")]);

			await edit.deleteClip(0, 0);
			expect(duckOf(MUSIC_A)).toEqual({ under: ["alias://other"], volume: 0.2 });
			expect(duckOf(MUSIC_B)).toBeUndefined();

			await edit.undo();

			expect(duckOf(MUSIC_A)).toEqual(kept);
			expect(duckOf(MUSIC_B)).toEqual(dropped);
		});

		it("undo restores a bed that starts with its voice exactly", async () => {
			await load([voice("voice"), image(5)], [bed(MUSIC_A, { under: "alias://voice", volume: 0.2 }, "alias://voice")]);
			const before = structuredClone(byAsset(MUSIC_A));

			await edit.deleteClip(0, 0);
			expect(byAsset(MUSIC_A).start).toBe(0);
			expect(duckOf(MUSIC_A)).toBeUndefined();

			await edit.undo();

			expect(byAsset(MUSIC_A)).toEqual(before);
		});

		it("leaves ducking clips that do not name the deleted alias alone", async () => {
			await load([voice("voice"), image(5)], [bed(MUSIC_A, { under: "alias://other" })], [voice("other", "https://example.com/other.mp3")]);

			await edit.deleteClip(0, 0);

			expect(duckOf(MUSIC_A)).toEqual({ under: "alias://other" });
		});
	});

	describe("restoreAliasReferences", () => {
		it("gives the document its own copy of the stored duck", async () => {
			await load([voice("voice"), image(5)], [bed("https://example.com/a.mp3", { under: "alias://voice" })]);
			const document = edit.getDocument()!;
			const bedId = (document.getClip(1, 0) as { id: string }).id;
			const duck = { under: ["alias://voice", "alias://other"], volume: 0.3 };

			restoreAliasReferences(document, new Map([[bedId, { duck }]]));

			const restored = (document.getClip(1, 0)!.asset as { duck?: unknown }).duck;
			expect(restored).toEqual(duck);
			expect(restored).not.toBe(duck);
			expect((restored as typeof duck).under).not.toBe(duck.under);
		});
	});

	describe("deleting a track", () => {
		const MUSIC = "https://example.com/music.mp3";
		const OUTSIDE_BED = "https://example.com/outside.mp3";
		const OTHER_VOICE = "https://example.com/other.mp3";

		it("removes the references to both of its referenced clips", async () => {
			await load(
				[voice("voice")],
				[voice("narrator", OTHER_VOICE), voice("host", "https://example.com/host.mp3")],
				[bed(MUSIC, { under: ["alias://voice", "alias://narrator", "alias://host"] })]
			);

			await edit.deleteTrack(1);

			expect(duckOf(MUSIC)).toEqual({ under: ["alias://voice"] });
		});

		it("restores the references when the deletion is undone", async () => {
			const duck = { under: ["alias://voice", "alias://narrator", "alias://host"], volume: 0.25 };
			await load([voice("voice")], [voice("narrator", OTHER_VOICE), voice("host", "https://example.com/host.mp3")], [bed(MUSIC, duck)]);

			await edit.deleteTrack(1);
			await edit.undo();

			expect(duckOf(MUSIC)).toEqual(duck);
		});

		it("restores both clips exactly when the track holds the voice and the bed ducking under it", async () => {
			await load(
				[image(0)],
				[voice("voice"), bed(MUSIC, { under: "alias://voice", volume: 0.2 }, 5)],
				[bed(OUTSIDE_BED, { under: "alias://voice" })]
			);
			const before = structuredClone(edit.getDocument()!.getTimeline());

			await edit.deleteTrack(1);
			expect(duckOf(OUTSIDE_BED)).toBeUndefined();

			await edit.undo();

			expect(edit.getDocument()!.getTimeline()).toEqual(before);
		});
	});

	describe("pasting a ducking clip", () => {
		const UNKNOWN = { under: ["alias://voice", "alias://gone"], volume: 0.2 };

		it("pasteClip drops references to aliases the edit no longer has", async () => {
			await load(
				[voice("voice"), image(5)],
				[bed(PASTED, { under: ["alias://voice", "alias://other"], volume: 0.2 })],
				[voice("other", "https://example.com/o.mp3")]
			);
			edit.copyClip(1, 0);
			await edit.deleteClip(2, 0);

			await edit.pasteClip();

			const pasted = docClips().filter(clip => (clip.asset as { src?: string }).src === PASTED);
			expect(pasted).toHaveLength(2);
			// Both the original (pruned by the delete) and the copy (pruned on paste) end up the same.
			expect(pasted.map(clip => (clip.asset as { duck?: unknown }).duck)).toEqual([
				{ under: ["alias://voice"], volume: 0.2 },
				{ under: ["alias://voice"], volume: 0.2 }
			]);
		});

		it("pasteClip drops duck when none of its targets remain", async () => {
			await load([voice("voice"), image(5)], [bed(PASTED, { under: "alias://voice" })]);
			edit.copyClip(1, 0);
			await edit.deleteClip(0, 0);

			await edit.pasteClip();

			const pasted = docClips().filter(clip => (clip.asset as { src?: string }).src === PASTED);
			expect(pasted).toHaveLength(2);
			expect(pasted.map(clip => "duck" in clip.asset)).toEqual([false, false]);
		});

		it("addClipFromJson keeps the references whose targets exist and drops the rest", async () => {
			await load([voice("voice"), image(5)]);

			await edit.addClipFromJson(bed(PASTED, UNKNOWN));

			expect(duckOf(PASTED)).toEqual({ under: ["alias://voice"], volume: 0.2 });
		});

		it("addClipFromJson drops duck when none of its targets exist", async () => {
			await load([voice("voice"), image(5)]);

			await edit.addClipFromJson(JSON.stringify(bed(PASTED, { under: "alias://gone", volume: 0.2 })));

			expect("duck" in byAsset(PASTED).asset).toBe(false);
		});

		it("addTracksFromJson prunes every clip in the pasted tracks", async () => {
			await load([voice("voice"), image(5)]);

			await edit.addTracksFromJson([{ clips: [bed(PASTED, UNKNOWN)] }, { clips: [bed("https://example.com/b.mp3", { under: "alias://gone" })] }]);

			expect(duckOf(PASTED)).toEqual({ under: ["alias://voice"], volume: 0.2 });
			expect("duck" in byAsset("https://example.com/b.mp3").asset).toBe(false);
		});
	});
});

describe("rich text stroke", () => {
	const stroke = { width: 3, color: "#112233", opacity: 1 };
	type RichAsset = { stroke?: unknown; font?: { stroke?: unknown } };

	it("swaps a font stroke for the asset stroke in one update that undo reverses", async () => {
		const e = new Edit({
			timeline: {
				tracks: [{ clips: [{ start: 0, length: 4, asset: { type: "rich-text", text: "Hi", font: { family: "Open Sans", size: 32, stroke } } }] }]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		} as never);
		await e.load();

		await e.updateClip(0, 0, { asset: { stroke: { ...stroke, width: 8 }, font: { stroke: undefined } } } as never);

		let asset = e.getClip(0, 0)?.asset as RichAsset;
		expect(asset.stroke).toEqual({ ...stroke, width: 8 });
		expect(asset.font?.stroke).toBeUndefined();

		await e.undo();

		asset = e.getClip(0, 0)?.asset as RichAsset;
		expect(asset.font?.stroke).toEqual(stroke);
		expect(asset.stroke).toBeUndefined();
		e.dispose();
	});
});
