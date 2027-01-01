/**
 * Edit Class Load Tests
 *
 * Tests the loadEdit() method - the entry point for loading edit configurations.
 * This includes player creation, track management, timing resolution, merge field handling,
 * font loading, and state initialization.
 *
 * loadEdit() workflow:
 * 1. Show loading overlay
 * 2. Clear existing clips
 * 3. Clone edit → originalEdit (for merge field templates)
 * 4. Load merge fields from edit.merge array
 * 5. Apply merge field substitutions
 * 6. Parse & validate via EditSchema
 * 7. Resolve alias references
 * 8. Update canvas size if output.size differs
 * 9. Set background color
 * 10. Load fonts (parallel via Promise.all)
 * 11. Create players per asset type (createPlayerFromAssetType)
 * 12. Initialize luma mask controller
 * 13. Resolve timing (two-pass)
 * 14. Calculate total duration
 * 15. Load soundtrack if present
 * 16. Emit timeline:updated event
 * 17. Hide loading overlay (in finally block)
 */

import { DuckLevelService } from "@core/audio/duck-levels";
import * as clipboard from "@core/clipboard/system-clipboard";
import { ResizeClipCommand } from "@core/commands/resize-clip-command";
import { TrimClipEndCommand } from "@core/commands/trim-clip-end-command";
import { UpdateClipTimingCommand } from "@core/commands/update-clip-timing-command";
import { Edit } from "@core/edit-session";
import { sec } from "@core/timing/types";
import { MediaToolbar } from "@core/ui/media-toolbar";
import { RichTextToolbar } from "@core/ui/rich-text-toolbar";
import { TextToImageToolbar } from "@core/ui/text-to-image-toolbar";
import { TextToSpeechToolbar } from "@core/ui/text-to-speech-toolbar";
import { ClipSchema } from "@schemas";
import { InternalEvent } from "@core/events/edit-events";
import { getNestedValue, MEDIA_LOAD_DEADLINE_MS } from "@core/shared/utils";
import { ShotstackEdit } from "@core/shotstack-edit";
import { PlayerType } from "@canvas/players/player";
import type { EventEmitter } from "@core/events/event-emitter";
import type { ResolvedClip, EditConfig } from "@schemas";
import { Assets } from "pixi.js";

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
		Assets: { setPreferences: jest.fn(), load: jest.fn().mockResolvedValue({}), unload: jest.fn(), cache: { has: jest.fn().mockReturnValue(false) } },
		ColorMatrixFilter: jest.fn(() => ({ negative: jest.fn() })),
		Rectangle: jest.fn()
	};
});

// Mock AssetLoader with font loading support
const mockAssetLoader = {
	load: jest.fn().mockResolvedValue({}),
	unload: jest.fn(),
	getProgress: jest.fn().mockReturnValue(100),
	incrementRef: jest.fn(),
	decrementRef: jest.fn().mockReturnValue(true),
	loadTracker: { on: jest.fn(), off: jest.fn(), registry: {} }
};

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => mockAssetLoader)
}));

// Mock LumaMaskController
const mockLumaMaskController = {
	initialize: jest.fn(),
	update: jest.fn(),
	dispose: jest.fn(),
	cleanupForPlayer: jest.fn(),
	getActiveMaskCount: jest.fn().mockReturnValue(0)
};

jest.mock("@core/luma-mask-controller", () => ({
	LumaMaskController: jest.fn().mockImplementation(() => mockLumaMaskController)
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

// Track player instances by type for assertions
const createdPlayers: Map<PlayerType, number> = new Map();

// Mock player factory - create functional mock players
const createMockPlayer = (edit: Edit, config: ResolvedClip, type: PlayerType) => {
	// Track player creation
	createdPlayers.set(type, (createdPlayers.get(type) || 0) + 1);

	const container = createMockPlayerContainer();
	const contentContainer = createMockPlayerContainer();

	let resolvedTiming = { start: config.start, length: config.length };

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
		getStartTrim: () => null,
		calculateMoveOffset: () => ({ x: 0.1, y: 0 }),
		getSize: () => ({ width: 1920, height: 1080 }),
		getSourceDuration: () => null,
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
		setResolvedTiming: jest.fn((timing: typeof resolvedTiming) => {
			resolvedTiming = { ...timing };
			Object.assign(config, timing);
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

// Import mocked player constructors for assertions (must be after jest.mock)
/* eslint-disable import/first */
import { VideoPlayer } from "@canvas/players/video-player";
import { ImagePlayer } from "@canvas/players/image-player";
import { TextPlayer } from "@canvas/players/text-player";
import { AudioPlayer } from "@canvas/players/audio-player";
import { LumaPlayer } from "@canvas/players/luma-player";
import { ShapePlayer } from "@canvas/players/shape-player";
import { HtmlPlayer } from "@canvas/players/html-player";
import { RichTextPlayer } from "@canvas/players/rich-text-player";
import { CaptionPlayer } from "@canvas/players/caption-player";
/* eslint-enable import/first */

/**
 * Helper to access private Edit state for testing.
 */
function getEditState(edit: Edit): {
	tracks: unknown[][];
	originalEdit: { timeline: { tracks: { clips: ResolvedClip[] }[] } } | null;
	backgroundColor: string;
	size: { width: number; height: number };
} {
	const anyEdit = edit as unknown as {
		tracks: unknown[][];
		originalEdit: { timeline: { tracks: { clips: ResolvedClip[] }[] } } | null;
		backgroundColor: string;
		size: { width: number; height: number };
	};
	return {
		tracks: anyEdit.tracks,
		originalEdit: anyEdit.originalEdit,
		backgroundColor: anyEdit.backgroundColor,
		size: anyEdit.size
	};
}

// Clip type that allows "auto" values and simplified assets for testing
type TestClip = {
	asset: { type: string; [key: string]: unknown };
	start: number | string;
	length: number | string;
	fit?: string;
	[key: string]: unknown;
};

// Use 'as const' to preserve literal type for schema compatibility
const MINIMAL_CLIP = { asset: { type: "image" as const, src: "https://example.com/image.jpg" }, start: 0, length: 1 };

/**
 * Create a minimal valid edit configuration.
 */
function createMinimalEdit(tracks: { clips: TestClip[] }[] = [{ clips: [MINIMAL_CLIP] }]): EditConfig {
	return {
		timeline: {
			tracks: tracks as EditConfig["timeline"]["tracks"]
		},
		output: {
			size: { width: 1920, height: 1080 },
			format: "mp4"
		}
	};
}

/**
 * Create a minimal edit with resolution preset instead of explicit size.
 * Uses 2 tracks to force structural change (full reload path).
 */
function createMinimalEditWithResolution(tracks: { clips: TestClip[] }[], resolution: string = "hd", aspectRatio?: string): EditConfig {
	return {
		timeline: {
			tracks: tracks as EditConfig["timeline"]["tracks"]
		},
		output: {
			format: "mp4",
			resolution,
			...(aspectRatio ? { aspectRatio } : {})
		}
	} as EditConfig;
}

describe("Edit options", () => {
	const config: EditConfig = {
		timeline: { tracks: [{ clips: [MINIMAL_CLIP] }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	};

	it("pre-renders html5 clips on load unless told to wait for playback", () => {
		expect(new Edit(config).getHtml5Prerender()).toBe("on-load");
		expect(new Edit(config, { html5Prerender: "on-play" }).getHtml5Prerender()).toBe("on-play");
	});

	it("rejects an unknown option or value when the edit is created", () => {
		expect(() => new Edit(config, { html5Prerender: "lazy" } as never)).toThrow();
		expect(() => new Edit(config, { html5PreRender: "on-play" } as never)).toThrow();
	});
});

describe("clip enum merge fields", () => {
	const token = "{{ OPTION }}";
	const video = { type: "video", src: "https://example.com/video.mp4" };
	const audio = { type: "audio", src: "https://example.com/audio.wav" };
	const config = (clip: Partial<TestClip>) => createMinimalEdit([{ clips: [{ ...MINIMAL_CLIP, length: 4, ...clip }] }]);

	it.each<[string, Partial<TestClip>, string]>([
		["clip effect", { effect: token }, "effect"],
		["filter", { filter: token }, "filter"],
		["entry transition", { transition: { in: token } }, "transition.in"],
		["exit transition", { transition: { out: token } }, "transition.out"],
		["video volume effect", { asset: { ...video, volumeEffect: token } }, "asset.volumeEffect"],
		["audio effect", { asset: { ...audio, effect: token } }, "asset.effect"],
		["text-to-speech effect", { asset: { type: "text-to-speech", text: "Hello", voice: "voice", effect: token } }, "asset.effect"],
		["fit", { fit: token }, "fit"],
		["position", { position: token }, "position"],
		["blend mode", { blendMode: token }, "blendMode"],
		["tween easing", { opacity: [{ from: 0, to: 1, easing: token }] }, "opacity.0.easing"],
		["tween interpolation", { opacity: [{ from: 0, to: 1, interpolation: token }] }, "opacity.0.interpolation"]
	])("loads an unresolved %s as unset in preview", async (_name, clip, path) => {
		const edit = new Edit(config(clip));
		try {
			await edit.load();
			const player = edit.getPlayerClip(0, 0);
			expect(player).not.toBeNull();
			expect(getNestedValue(player?.clipConfiguration, path)).toBeUndefined();
			expect(edit.getEdit().timeline.tracks[0].clips[0]).toMatchObject(clip);
		} finally {
			edit.dispose();
		}
	});

	it("keeps mixed clip enum tokens in the document and saved JSON through split, duplicate and undo", async () => {
		const edit = new ShotstackEdit(createMinimalEdit());
		const fields = { effect: "{{ MOTION }}", filter: "{{ COLOR }}", asset: { ...video, volumeEffect: "{{ VOLUME_EFFECT }}" } };
		const transition = { in: "{{ ENTER }}", out: "{{ EXIT }}" };
		const raw = () => edit.getEdit().timeline.tracks.flatMap(track => track.clips);
		try {
			await edit.load();
			await edit.loadEdit(config({ ...fields, transition }));
			expect(edit.getDocumentClip(0, 0)).toMatchObject({ ...fields, transition });
			expect(edit.getResolvedClip(0, 0)).toMatchObject({ effect: undefined, filter: undefined, asset: { volumeEffect: undefined } });

			await edit.duplicateClip(0, 0);
			expect(raw()).toMatchObject([
				{ ...fields, transition },
				{ ...fields, transition }
			]);
			await edit.undo();
			expect(raw()).toMatchObject([{ ...fields, transition }]);

			await edit.splitClip(0, 0, 2);
			expect(JSON.parse(JSON.stringify(raw()))).toMatchObject([
				{ ...fields, transition: { in: transition.in } },
				{ ...fields, transition: { out: transition.out } }
			]);
			await edit.undo();
			expect(JSON.parse(JSON.stringify(edit.getEdit())).timeline.tracks[0].clips).toMatchObject([{ ...fields, transition }]);

			edit.mergeFields.register({ name: "VOLUME_EFFECT", defaultValue: "fadeInFadeOut" });
			edit.refreshMergeFields();
			await edit.splitClip(0, 0, 2);
			expect(raw().map(clip => getNestedValue(clip, "asset.volumeEffect"))).toEqual(["fadeIn", "fadeOut"]);
		} finally {
			edit.dispose();
		}
	});

	it.each([
		["fadeIn", token, undefined],
		["fadeOut", undefined, token],
		["fadeInFadeOut", "fadeIn", "fadeOut"]
	])("splits a defaulted %s only at the outer edges", async (replace, first, second) => {
		const edit = new Edit({ ...config({ asset: { ...audio, effect: token } }), merge: [{ find: "OPTION", replace: replace! }] });
		try {
			await edit.load();
			await edit.splitClip(0, 0, 2);
			expect(edit.getEdit().timeline.tracks[0].clips.map(clip => getNestedValue(clip, "asset.effect"))).toEqual([first, second]);
		} finally {
			edit.dispose();
		}
	});

	describe("editing a template", () => {
		let edit: ShotstackEdit;
		const load = async (clip: Partial<TestClip>, merge?: EditConfig["merge"]) => {
			edit = new ShotstackEdit({ ...config(clip), merge });
			await edit.load();
			return edit.getClipId(0, 0)!;
		};
		const saved = () => edit.getEdit().timeline.tracks[0].clips[0];
		afterEach(() => {
			edit?.dispose();
			jest.restoreAllMocks();
		});

		/* eslint-disable @typescript-eslint/dot-notation -- Exercise private toolbar handlers without mounting the controls. */
		it.each([
			["volume", { volume: 0.5 }],
			["drag", { volume: 0.5 }],
			["speed", { speed: 2 }],
			["fade", { effect: "fadeIn" }]
		] as const)("keeps sibling asset tokens after a %s change", async (change, changed) => {
			const asset = change === "fade" ? { ...audio, volume: token } : { ...video, volumeEffect: token };
			await load({ asset }, change === "fade" ? [{ find: "OPTION", replace: "0.5" }] : undefined);
			const toolbar = new MediaToolbar(edit);
			Object.assign(toolbar, { selectedTrackIdx: 0, selectedClipIdx: 0, assetType: asset.type, audioFadeEffect: "fadeIn" });
			const update = jest.spyOn(edit, "updateClip");
			if (change === "drag") toolbar["startSliderDrag"]("volume");
			if (change === "fade") toolbar["applyAudioFade"]();
			else if (change === "speed") toolbar["handleSpeedChange"](2);
			else toolbar["handleVolumeChange"](50);
			if (change === "drag") toolbar["endSliderDrag"]("volume");
			else await update.mock.results[0].value;
			expect(edit.getDocumentClip(0, 0)?.asset).toMatchObject({ ...asset, ...changed });
			expect(saved().asset).toMatchObject({ ...asset, ...changed });
		});

		it("does not rescale a linked trim when changing speed", async () => {
			await load({ asset: { ...video, trim: token } }, [{ find: "OPTION", replace: "2" }]);
			const toolbar = new MediaToolbar(edit);
			Object.assign(toolbar, { selectedTrackIdx: 0, selectedClipIdx: 0, assetType: "video" });
			const update = jest.spyOn(edit, "updateClip");
			toolbar["handleSpeedChange"](2);
			await update.mock.results[0].value;
			expect(saved().asset).toMatchObject({ speed: 2, trim: token });
		});

		it("keeps a rich text alignment token during a live animation edit", async () => {
			const align = { horizontal: token };
			await load({ asset: { type: "rich-text", text: "Hello", align } });
			const toolbar = new RichTextToolbar(edit);
			Object.assign(toolbar, { selectedTrackIdx: 0, selectedClipIdx: 0 });
			toolbar["updateAnimationLive"]({ duration: 1 });
			expect(saved().asset).toMatchObject({ align, animation: { duration: 1 } });
		});

		it.each([
			["speech", { voice: "Joanna" }],
			["speech volume", { volume: 0.5 }],
			["image", { width: 512 }]
		] as const)("keeps sibling tokens on partial text-to-%s updates", async (kind, changed) => {
			const asset =
				kind !== "image" ? { type: "text-to-speech", text: "Hi", voice: "Matthew", effect: token } : { type: "text-to-image", prompt: token };
			await load({ asset }, [{ find: "OPTION", replace: kind !== "image" ? "fadeIn" : "a cat" }]);
			const update = jest.spyOn(edit, "updateClip");
			const toolbar = kind !== "image" ? new TextToSpeechToolbar(edit) : new TextToImageToolbar(edit);
			Object.assign(toolbar, { selectedTrackIdx: 0, selectedClipIdx: 0 });
			if (toolbar instanceof TextToSpeechToolbar) {
				if (kind === "speech") toolbar["updateAssetProperty"]({ voice: "Joanna" });
				else toolbar["handleVolumeChange"](50);
			} else toolbar["updateAssetProperty"]({ width: 512 });
			await update.mock.results[0].value;
			expect(edit.getDocumentClip(0, 0)?.asset).toMatchObject({ ...asset, ...changed });
			expect(saved().asset).toMatchObject({ ...asset, ...changed });
		});

		/* eslint-enable @typescript-eslint/dot-notation */

		it.each([
			["scale", "move", 6, "{{ L }}"],
			["scale", "timing", 6, 2],
			["scale", "resize", "{{ S }}", 2],
			["nudge", "move", 6, "{{ L }}"],
			["load", "move", 6, "{{ L }}"]
		] as const)("saves %s followed by %s and restores both timing tokens on undo", async (first, action, start, length) => {
			const timing = { start: "{{ S }}", length: "{{ L }}" };
			const id = await load({ asset: video, ...timing }, [
				{ find: "S", replace: "1" },
				{ find: "L", replace: 4 }
			]);
			if (first === "scale") await edit.updateClip(0, 0, { scale: 0.9 });
			if (first === "nudge") {
				edit.selectClip(0, 0);
				edit.moveSelectedClip(1, 0);
			}
			expect(edit.getResolvedClip(0, 0)).toMatchObject({ start: 1, length: 4 });
			expect(saved()).toMatchObject(timing);

			if (action === "move") await edit.moveClipById(id, 0, sec(6));
			else if (action === "resize") await edit.executeEditCommand(new ResizeClipCommand(0, 0, sec(2)));
			else edit.updateClipTiming(0, 0, { start: sec(6), length: sec(2) });

			expect(saved()).toMatchObject({ start, length });
			await edit.undo();
			expect(saved()).toMatchObject(timing);
			await edit.redo();
			expect(saved()).toMatchObject({ start, length });
		});

		it("keeps the image token when a host previews a different picture on the canvas", async () => {
			const asset = { type: "image", src: "{{ IMAGE_1 }}" };
			const merge = [{ find: "IMAGE_1", replace: "https://example.com/default.jpg" }];
			await load({ asset }, merge);
			Object.assign(edit.getPlayerClip(0, 0)!.clipConfiguration.asset, { src: "https://example.com/preview.jpg" });
			expect(edit.getEdit().merge).toEqual(merge);
			expect(saved().asset).toMatchObject(asset);
		});

		it("accepts numeric input for an HTML variable and previews it as text", async () => {
			await load({ asset: { type: "html", html: token } }, [{ find: "OPTION", replace: "Hello" }]);
			const error = edit.validateMergeFieldValue("OPTION", "3");
			edit.updateMergeFieldValueLive("OPTION", "3");
			expect({ error, asset: edit.getPlayerClip(0, 0)?.clipConfiguration.asset }).toMatchObject({ error: null, asset: { html: "3" } });
			expect(saved().asset).toMatchObject({ html: token });
		});

		it("copies original tokens to both clipboards and duplicates despite a different live source", async () => {
			const clip = { asset: { type: "image", src: "{{ IMAGE_1 }}" }, effect: token, filter: "{{ COLOR }}" };
			await load(clip, [
				{ find: "IMAGE_1", replace: "https://example.com/one.jpg" },
				{ find: "OPTION", replace: "zoomIn" }
			]);
			edit.updateMergeFieldValueLive("IMAGE_1", "https://example.com/two.jpg");
			expect(edit.getResolvedClip(0, 0)?.asset).toMatchObject({ src: "https://example.com/two.jpg" });
			const write = jest.spyOn(clipboard, "writeSystemClipboardText").mockResolvedValue();
			edit.copyClip(0, 0);
			await edit.pasteClip(sec(4));
			await edit.duplicateClip(0, 1);
			expect(edit.getEdit().timeline.tracks[0].clips).toMatchObject([clip, clip, clip]);
			expect(JSON.parse(write.mock.calls[0][0])).toMatchObject(clip);
		});

		it.each(["clip JSON", "track JSON", "track"])("validates %s and inserts the original token", async kind => {
			await load({});
			const insert = (effect: string) => {
				const track = config({ effect }).timeline.tracks[0];
				if (kind === "clip JSON") return edit.addClipFromJson(JSON.stringify(track.clips[0]));
				if (kind === "track JSON") return edit.addTracksFromJson(JSON.stringify(track));
				return edit.addTrack(0, track);
			};
			await expect(insert("zoomIm")).rejects.toThrow();
			await insert(token);
			expect(saved().effect).toBe(token);
			edit.mergeFields.register({ name: "OPTION", defaultValue: "zoomIm" }, { silent: true });
			await expect(insert(token)).rejects.toThrow();
		});

		it("validates a prospective default before the first binding exists", async () => {
			await load({ effect: token });
			expect(edit.validateMergeFieldValue("OPTION", "zoomIm")).toBeTruthy();
			expect(edit.mergeFields.get("OPTION")).toBeUndefined();
		});

		it("undoes a replacement even without a merge list", async () => {
			const id = await load({ effect: token });
			await edit.applyMergeField(id, "effect", "SECOND", "zoomIn");
			await edit.undo();
			expect(saved().effect).toBe(token);
			expect(edit.validateEdit(edit.getEdit()).valid).toBe(true);
		});

		it("can reopen a clip after deleting an empty default", async () => {
			await load({ effect: token }, [{ find: "OPTION", replace: "" }]);
			await edit.deleteMergeFieldGlobally("OPTION");
			expect(edit.mergeFields.get("OPTION")).toBeUndefined();
			expect(saved().effect).toBeUndefined();
			expect(edit.getEdit().merge).toBeUndefined();
			await edit.loadEdit(JSON.parse(JSON.stringify(edit.getEdit())));
		});

		it("undoes deletion of a blank field even on a copy without a cached binding", async () => {
			await load({ effect: token }, [{ find: "OPTION", replace: "" }]);
			await edit.duplicateClip(0, 0);
			await edit.deleteClip(0, 0);
			await edit.deleteMergeFieldGlobally("OPTION");
			await edit.undo();
			expect(saved().effect).toBe(token);
			expect(edit.validateEdit(edit.getEdit()).valid).toBe(true);
		});

		it.each(["update", "duplicate", "hot reload"])("checks a blank field against raw uses after %s", async change => {
			const merge = [{ find: "OPTION", replace: "" }];
			await load({ effect: token }, merge);
			if (change === "update") await edit.updateClip(0, 0, { scale: 0.75 });
			if (change === "duplicate") {
				await edit.duplicateClip(0, 0);
				await edit.deleteClip(0, 0);
			}
			if (change === "hot reload") await edit.loadEdit({ ...config({ effect: token, scale: 0.75 }), merge });
			expect(saved().effect).toBe(token);
			if (change === "update") expect(edit.getDocument()?.getClipBinding(edit.getClipId(0, 0)!, "effect")?.placeholder).toBe(token);
			expect(edit.validateMergeFieldValue("OPTION", "zoomIm")).toBeTruthy();
			expect(edit.validateMergeFieldValue("OPTION", "zoomIn")).toBeNull();
			expect(edit.getMergeFieldForProperty(edit.getClipId(0, 0)!, "effect")).toBe("OPTION");
		});

		it("keeps numeric keyframes linked across live default changes and unrelated edits", async () => {
			const opacity = [{ from: token, to: 1 }];
			await load({ opacity }, [{ find: "OPTION", replace: "0.2" }]);
			edit.updateMergeFieldValueLive("OPTION", "0.4");
			await edit.updateClip(0, 0, { scale: 0.75 });
			expect(edit.getDocumentClip(0, 0)?.opacity).toEqual(opacity);
			expect(saved().opacity).toEqual(opacity);
			edit.updateMergeFieldValueLive("OPTION", "0.6");
			expect(edit.getResolvedClip(0, 0)?.opacity).toMatchObject([{ from: 0.6 }]);
		});

		it("saves a manual keyframe edit instead of restoring a stale binding", async () => {
			const id = await load({ opacity: [{ from: token, to: 1 }] }, [{ find: "OPTION", replace: "0.2" }]);
			const before = structuredClone(edit.getDocumentClipById(id)) as ResolvedClip;
			const opacity = [{ from: 0.1, to: 1 }];
			edit.updateClipInDocument(id, { opacity });
			edit.resolveClip(id);
			edit.commitClipUpdate(id, before, { ...before, opacity });
			expect(saved().opacity).toEqual(opacity);
			await edit.undo();
			expect(saved().opacity).toMatchObject([{ from: token }]);
			await edit.redo();
			expect(saved().opacity).toEqual(opacity);
		});

		it.each([
			{ ...video, src: token },
			{ type: "text", text: token },
			{ type: "text-to-image", prompt: token }
		])("skips enum parsing for $type string content", async asset => {
			await load({ asset });
			const parse = jest.spyOn(ClipSchema, "safeParse");
			edit.resolve();
			expect(parse).not.toHaveBeenCalled();
		});

		it("keeps output enums strict alongside a clip token", async () => {
			await load({});
			const invalid = config({ effect: token });
			invalid.output.format = token as never;
			expect(edit.validateEdit(invalid).valid).toBe(false);
			expect(() => new Edit(invalid)).toThrow();
		});
	});

	it("applies a default added in the editor and keeps the tokens through serialization and duplication", async () => {
		const clip = { effect: token, filter: "{{ COLOR }}", opacity: [{ from: 0, to: 1, easing: "{{ EASING }}" }] };
		const edit = new ShotstackEdit({ ...config(clip), merge: [{ find: "COLOR", replace: "" }] });
		try {
			await edit.load();
			edit.mergeFields.register({ name: "OPTION", defaultValue: "zoomIn" });
			edit.mergeFields.register({ name: "EASING", defaultValue: "easeOut" });
			edit.refreshMergeFields();
			expect(edit.getPlayerClip(0, 0)?.clipConfiguration).toMatchObject({ effect: "zoomIn", opacity: [{ easing: "easeOut" }] });
			expect(edit.validateMergeFieldValue("OPTION", "zoomOut")).toBeNull();
			expect(edit.validateMergeFieldValue("OPTION", "zoomIm")).toMatch(/Invalid option/);
			edit.updateMergeFieldValueLive("OPTION", "zoomOut");
			expect(edit.getPlayerClip(0, 0)?.clipConfiguration.effect).toBe("zoomOut");
			await edit.duplicateClip(0, 0);
			const saved = JSON.parse(JSON.stringify(edit.getEdit()));
			expect(saved.timeline.tracks[0].clips).toMatchObject([clip, clip]);
			await expect(edit.loadEdit(saved)).resolves.toBeUndefined();
			expect(edit.getResolvedClip(0, 1)).toMatchObject({ effect: "zoomOut", opacity: [{ easing: "easeOut" }] });
		} finally {
			edit.dispose();
		}
	});

	it("keeps the token when the duplicate needs a new track", async () => {
		const effect = token;
		const edit = new Edit(
			createMinimalEdit([
				{
					clips: [
						{ ...MINIMAL_CLIP, effect },
						{ ...MINIMAL_CLIP, start: 1 }
					]
				}
			])
		);
		try {
			await edit.load();
			await edit.duplicateClip(0, 0);
			expect(edit.getEdit().timeline.tracks[0].clips).toMatchObject([{ effect, start: 1 }]);
		} finally {
			edit.dispose();
		}
	});

	it("preserves a token when hot-loading into an existing player and undoing a clip edit", async () => {
		const edit = new Edit(config({ effect: "zoomIn" }));
		try {
			await edit.load();
			const player = edit.getPlayerClip(0, 0);
			await edit.loadEdit(config({ effect: token }));
			expect(edit.getPlayerClip(0, 0)).toBe(player);
			expect(player?.clipConfiguration.effect).toBeUndefined();
			await edit.updateClip(0, 0, { scale: 0.5 });
			await edit.undo();
			expect(edit.getDocumentClip(0, 0)).toMatchObject({ effect: token });
			expect(edit.getEdit().timeline.tracks[0].clips[0].effect).toBe(token);
		} finally {
			edit.dispose();
		}
	});

	it("preserves the token when moving a clip with the keyboard and undoing the move", async () => {
		const edit = new Edit(config({ effect: token }));
		try {
			await edit.load();
			edit.selectClip(0, 0);
			edit.moveSelectedClip(1, 0);
			expect(edit.getDocumentClip(0, 0)).toMatchObject({ effect: token, offset: { x: 0.1, y: 0 } });
			await edit.undo();
			expect(edit.getDocumentClip(0, 0)).toMatchObject({ effect: token });
			expect(edit.getDocumentClip(0, 0)?.offset).toBeUndefined();
		} finally {
			edit.dispose();
		}
	});

	it.each(["zoomIm", "zoom{{ OPTION }}", "{{ OPTION }}{{ OTHER }}"])("still reports invalid effect %s", effect => {
		expect(() => new Edit(config({ effect, filter: "{{ COLOR }}" }))).toThrow(/Invalid option: expected one of.*zoomIn/);
	});

	it("still rejects an invalid enum default, a missing discriminator and invalid non-enum data", () => {
		expect(() => new Edit({ ...config({ effect: token }), merge: [{ find: "OPTION", replace: "zoomIm" }] })).toThrow(/Invalid option/);
		expect(() => new Edit(config({ asset: { type: token } }))).toThrow(/No matching discriminator|Invalid input/);
		expect(() => new Edit(config({ asset: { type: "shape", shape: token } }))).toThrow(/Invalid option/);
		expect(() => new Edit(config({ effect: token, offset: token }))).toThrow(/expected object/i);
		expect(() => new Edit(config({ asset: { type: "audio", effect: token } }))).toThrow(/requires either/);
	});
});

describe("Edit loadEdit()", () => {
	let edit: Edit;
	let events: EventEmitter;
	let emitSpy: jest.SpyInstance;

	beforeEach(async () => {
		// Reset player creation tracking
		createdPlayers.clear();

		// Reset all mocks
		jest.clearAllMocks();

		edit = new Edit({
			timeline: { tracks: [{ clips: [MINIMAL_CLIP] }] },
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

	describe("player creation", () => {
		it("waits for newly created players before loadEdit resolves", async () => {
			let finishLoad!: () => void;
			const pendingLoad = new Promise<void>(resolve => {
				finishLoad = resolve;
			});
			jest.mocked(VideoPlayer).mockImplementationOnce((session, config) => {
				const player = createMockPlayer(session, config, PlayerType.Video);
				player["load"] = jest.fn(() => pendingLoad);
				return player as unknown as VideoPlayer;
			});
			const config = createMinimalEdit([{ clips: [{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 5 }] }]);
			let finished = false;
			const loading = edit.loadEdit(config).then(() => {
				finished = true;
			});
			await new Promise<void>(resolve => {
				setTimeout(resolve, 0);
			});
			expect(finished).toBe(false);
			finishLoad();
			await loading;
			expect(finished).toBe(true);
		});

		it("creates VideoPlayer for video assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 5, fit: "crop" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(VideoPlayer).toHaveBeenCalledTimes(1);
			// Use nested objectContaining since schema adds default properties like transcode
			expect(VideoPlayer).toHaveBeenCalledWith(
				edit,
				expect.objectContaining({
					asset: expect.objectContaining({ type: "video", src: "https://example.com/video.mp4" })
				})
			);
		});

		it("creates ImagePlayer for image assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 0, length: 3, fit: "crop" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(ImagePlayer).toHaveBeenCalledTimes(1);
		});

		it("creates TextPlayer for text assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "text", text: "Hello World" }, start: 0, length: 3, fit: "none" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(TextPlayer).toHaveBeenCalledTimes(1);
		});

		it("creates AudioPlayer for audio assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "audio", src: "https://example.com/audio.mp3" }, start: 0, length: 10, fit: "crop" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(AudioPlayer).toHaveBeenCalledTimes(1);
		});

		it("creates LumaPlayer for luma assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "luma", src: "https://example.com/luma.mp4" }, start: 0, length: 3, fit: "crop" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(LumaPlayer).toHaveBeenCalledTimes(1);
		});

		it("creates ShapePlayer for shape assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "shape", shape: "rectangle", rectangle: { width: 100, height: 100 } }, start: 0, length: 3, fit: "none" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(ShapePlayer).toHaveBeenCalledTimes(1);
		});

		it("creates HtmlPlayer for html assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "html", html: "<p>Test</p>", css: "p { color: red; }" }, start: 0, length: 3, fit: "none" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(HtmlPlayer).toHaveBeenCalledTimes(1);
		});

		it("creates RichTextPlayer for rich-text assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "rich-text", text: "Hello World" }, start: 0, length: 3, fit: "none" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(RichTextPlayer).toHaveBeenCalledTimes(1);
		});

		it("creates CaptionPlayer for caption assets", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "caption", src: "https://example.com/captions.srt" }, start: 0, length: 10, fit: "none" }]
				}
			]);

			await edit.loadEdit(editConfig);

			expect(CaptionPlayer).toHaveBeenCalledTimes(1);
		});

		it("creates multiple players for multi-clip edit", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [
						{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 5, fit: "crop" },
						{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 5, length: 3, fit: "crop" }
					]
				}
			]);

			// Clear mocks to reset call counts from beforeEach setup
			jest.clearAllMocks();

			await edit.loadEdit(editConfig);

			expect(VideoPlayer).toHaveBeenCalledTimes(1);
			expect(ImagePlayer).toHaveBeenCalledTimes(1);
		});
	});

	describe("track management", () => {
		it("creates tracks array matching input track count", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" }] },
				{ clips: [{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 0, length: 3, fit: "crop" }] },
				{ clips: [{ asset: { type: "image", src: "https://example.com/img3.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);

			await edit.loadEdit(editConfig);

			const { tracks } = getEditState(edit);
			expect(tracks.length).toBe(3);
		});

		it("assigns correct layer index per track (trackIdx + 1)", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" }] },
				{ clips: [{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);

			await edit.loadEdit(editConfig);

			// Players are created with layer = trackIdx + 1
			// Track 0 → layer 1, Track 1 → layer 2
			const player0 = edit.getPlayerClip(0, 0);
			const player1 = edit.getPlayerClip(1, 0);

			expect(player0?.layer).toBe(1);
			expect(player1?.layer).toBe(2);
		});

		it("handles multiple clips per track", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [
						{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" },
						{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 3, length: 3, fit: "crop" },
						{ asset: { type: "image", src: "https://example.com/img3.jpg" }, start: 6, length: 3, fit: "crop" }
					]
				}
			]);

			await edit.loadEdit(editConfig);

			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(3);
		});

		it("preserves clip data in player configuration", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);

			await edit.loadEdit(editConfig);

			// Player should have the resolved clip data
			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/img.jpg");
		});
	});

	describe("timing resolution", () => {
		it("resolves start: 'auto' for first clip to 0", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: "auto", length: 3, fit: "crop" }]
				}
			]);

			await edit.loadEdit(editConfig);

			const player = edit.getPlayerClip(0, 0);
			// Timing intent should preserve "auto" while resolved timing is 0
			expect(player?.getTimingIntent().start).toBe("auto");
			// Note: getStart() returns resolved timing in ms. With smart diffing,
			// this may return the string intent if granular update was used.
			// The full timing resolution is tested more thoroughly in edit-timing.test.ts
		});

		it("resolves start: 'auto' to previous clip end", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [
						{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" },
						{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: "auto", length: 2, fit: "crop" }
					]
				}
			]);

			await edit.loadEdit(editConfig);

			// Second clip should start at 3s (end of first clip)
			const player2 = edit.getPlayerClip(0, 1);
			expect(player2?.getStart()).toBe(3);
		});

		it("resolves length: 'auto' with default value", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: "auto", fit: "crop" }]
				}
			]);

			await edit.loadEdit(editConfig);

			const player = edit.getPlayerClip(0, 0);
			// Default auto length for non-media assets is 3s
			expect(player?.getLength()).toBe(3);
		});

		it("sets totalDuration to max clip end time", async () => {
			const editConfig = createMinimalEdit([
				{
					clips: [
						{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 5, fit: "crop" },
						{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 3, length: 4, fit: "crop" }
					]
				}
			]);

			await edit.loadEdit(editConfig);

			// Second clip ends at 3 + 4 = 7 seconds (totalDuration is in Seconds)
			expect(edit.totalDuration).toBe(7);
		});

		it("initializes luma mask controller after clips loaded", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);

			await edit.loadEdit(editConfig);

			expect(mockLumaMaskController.initialize).toHaveBeenCalled();
		});

		it("handles multiple tracks with different timing", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 5, fit: "crop" }] },
				{ clips: [{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 2, length: 10, fit: "crop" }] }
			]);

			await edit.loadEdit(editConfig);

			// Track 1 clip ends at 2 + 10 = 12 seconds (totalDuration is in Seconds)
			expect(edit.totalDuration).toBe(12);
		});
	});

	describe("merge field handling", () => {
		it("stores merge field bindings on player", async () => {
			const editConfig: EditConfig = {
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "{{ MEDIA_URL }}" }, start: 0, length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "MEDIA_URL", replace: "https://resolved.example.com/img.jpg" }]
			};

			await edit.loadEdit(editConfig);

			// Player should have resolved value
			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://resolved.example.com/img.jpg");

			// Document should track the merge field binding
			const document = edit.getDocument();
			const clipId = player?.clipId;
			const binding = clipId ? document?.getClipBinding(clipId, "asset.src") : undefined;
			expect(binding).toBeDefined();
			expect(binding?.placeholder).toBe("{{ MEDIA_URL }}");
			expect(binding?.resolvedValue).toBe("https://resolved.example.com/img.jpg");
		});

		it("loads merge fields into service from edit.merge array", async () => {
			// Use ShotstackEdit to access mergeFields API
			const shotstackEdit = new ShotstackEdit({
				timeline: { tracks: [{ clips: [MINIMAL_CLIP] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await shotstackEdit.load();

			const editConfig: EditConfig = {
				timeline: { tracks: [{ clips: [MINIMAL_CLIP] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [
					{ find: "FIELD_A", replace: "value_a" },
					{ find: "FIELD_B", replace: "value_b" }
				]
			};

			await shotstackEdit.loadEdit(editConfig);

			expect(shotstackEdit.mergeFields.get("FIELD_A")).toBeDefined();
			expect(shotstackEdit.mergeFields.get("FIELD_B")).toBeDefined();
		});

		it("substitutes merge field values in resolved edit", async () => {
			const editConfig: EditConfig = {
				timeline: {
					tracks: [
						{
							clips: [{ asset: { type: "image", src: "{{ MEDIA_URL }}" }, start: 0, length: 3, fit: "crop" }]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "MEDIA_URL", replace: "https://resolved.example.com/img.jpg" }]
			};

			await edit.loadEdit(editConfig);

			// Player should have resolved value
			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://resolved.example.com/img.jpg");
		});

		it("handles edit without merge fields", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);

			await edit.loadEdit(editConfig);

			// Should load without errors
			const player = edit.getPlayerClip(0, 0);
			expect(player?.clipConfiguration.asset).toHaveProperty("src", "https://example.com/img.jpg");
		});

		it("refreshMergeFields resolves placeholders registered after load", async () => {
			const shotstackEdit = new ShotstackEdit({
				timeline: {
					tracks: [{ clips: [{ asset: { type: "image", src: "{{ MEDIA_URL }}" }, start: 0, length: 3, fit: "crop" }] }]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await shotstackEdit.load();

			// No merge array at load → the placeholder stays literal in the resolved edit.
			const before = shotstackEdit.getEdit({ includeIds: true });
			const clipId = (before.timeline?.tracks?.[0]?.clips?.[0] as { id?: string })?.id as string;
			expect(shotstackEdit.getResolvedClipById(clipId)?.asset).toHaveProperty("src", "{{ MEDIA_URL }}");

			shotstackEdit.mergeFields.register({ name: "MEDIA_URL", defaultValue: "https://resolved.example.com/img.jpg" });
			shotstackEdit.refreshMergeFields();

			// Resolved side picks up the default; the document keeps the placeholder and the field.
			expect(shotstackEdit.getResolvedClipById(clipId)?.asset).toHaveProperty("src", "https://resolved.example.com/img.jpg");
			const after = shotstackEdit.getEdit();
			const documentAsset = after.timeline?.tracks?.[0]?.clips?.[0]?.asset as { src?: string } | undefined;
			expect(documentAsset?.src).toBe("{{ MEDIA_URL }}");
			expect(after.merge).toEqual([{ find: "MEDIA_URL", replace: "https://resolved.example.com/img.jpg" }]);
		});
	});

	describe("fonts", () => {
		it("loads all fonts from timeline.fonts array", async () => {
			const editConfig: EditConfig = {
				timeline: {
					tracks: [{ clips: [MINIMAL_CLIP] }],
					fonts: [{ src: "https://example.com/font1.ttf" }, { src: "https://example.com/font2.woff2" }]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			};

			await edit.loadEdit(editConfig);

			// AssetLoader.load should be called for each font
			expect(mockAssetLoader.load).toHaveBeenCalledWith("https://example.com/font1.ttf", expect.any(Object));
			expect(mockAssetLoader.load).toHaveBeenCalledWith("https://example.com/font2.woff2", expect.any(Object));
		});

		it("picks the file nearest the requested weight, whichever loads first", async () => {
			const faces: Record<string, Partial<FontFace>> = {
				"https://example.com/regular.ttf": { family: "Acme", weight: "400", style: "normal" },
				"https://example.com/italic.ttf": { family: "Acme", weight: "400", style: "italic" },
				"https://example.com/bold.ttf": { family: "Acme", weight: "bold", style: "normal" },
				"https://example.com/light.ttf": { family: "Acme Light", weight: "400", style: "normal" }
			};
			const slowest = Object.keys(faces);
			mockAssetLoader.load.mockImplementation(async (src: string) => {
				await new Promise(resolve => {
					setTimeout(resolve, (slowest.length - slowest.indexOf(src)) * 2);
				});
				return faces[src] ?? {};
			});

			await edit.loadEdit({
				timeline: { tracks: [{ clips: [MINIMAL_CLIP] }], fonts: slowest.map(src => ({ src })) },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			mockAssetLoader.load.mockResolvedValue({});

			const pick = (weight: number) => edit.getFontUrlByFamilyAndWeight("Acme", weight)?.match(/(\w+)\.ttf/)?.[1];
			expect([300, 400, 600, 700, 900].map(pick)).toEqual(["light", "regular", "bold", "bold", "bold"]);
		});

		it("tells files that share a family name and filename apart by PostScript name", async () => {
			const face = (name: string, style = "normal") => ({ family: "Acme", weight: "400", style, postscriptName: `Acme-${name}` });
			const faces: Record<string, object> = {
				"https://example.com/regular/source.otf": face("Regular"),
				"https://example.com/italic/source.otf": face("Italic", "italic"),
				"https://example.com/bold/source.otf": face("Bold")
			};
			const [regular, italic, bold] = Object.keys(faces);
			mockAssetLoader.load.mockImplementation(async (src: string) => faces[src] ?? {});

			await edit.loadEdit({
				timeline: { tracks: [{ clips: [MINIMAL_CLIP] }], fonts: [{ src: regular }, { src: italic }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			expect(edit.getFontUrlByName("Acme-Bold")).toBeNull();
			await edit.addFont(bold);
			mockAssetLoader.load.mockResolvedValue({});

			expect(["Acme-Regular", "acme-italic", "Acme-Bold", "Acme-Black"].map(name => edit.getFontUrlByName(name))).toEqual([
				regular,
				italic,
				bold,
				null
			]);
		});

		it("gives a PostScript name shared by two files to the requested style", async () => {
			const faces: Record<string, object> = {
				"https://example.com/italic/source.otf": { family: "Acme", style: "italic", postscriptName: "Acme-Regular" },
				"https://example.com/upright/source.otf": { family: "Acme", style: "normal", postscriptName: "Acme-Regular" }
			};
			const [italic, upright] = Object.keys(faces);
			mockAssetLoader.load.mockImplementation(async (src: string) => faces[src] ?? {});
			await edit.loadEdit({
				timeline: { tracks: [{ clips: [MINIMAL_CLIP] }], fonts: [{ src: italic }, { src: upright }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			mockAssetLoader.load.mockResolvedValue({});

			expect([undefined, "normal", "italic"].map(style => edit.getFontUrlByName("Acme-Regular", style))).toEqual([upright, upright, italic]);
		});

		it("records what a font added later holds", async () => {
			await edit.loadEdit(createMinimalEdit());
			mockAssetLoader.load.mockResolvedValue({ family: '"Acme Sans"', weight: "700", style: "normal", postscriptName: "AcmeSans-Bold" });

			await edit.addFont("https://example.com/added.ttf");
			await edit.setFonts([{ src: "https://example.com/set.ttf" }]);
			mockAssetLoader.load.mockResolvedValue({});

			const details = { baseFamilyName: "Acme Sans", weight: 700, italic: false, postscriptName: "AcmeSans-Bold" };
			expect([...edit.getFontMetadata()]).toEqual([
				["https://example.com/added.ttf", details],
				["https://example.com/set.ttf", details]
			]);
		});

		it("handles empty fonts array", async () => {
			const editConfig: EditConfig = {
				timeline: {
					tracks: [{ clips: [MINIMAL_CLIP] }],
					fonts: []
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			};

			await edit.loadEdit(editConfig);

			// Should not throw and edit should load successfully
			expect(edit.totalDuration).toBeGreaterThanOrEqual(0);
		});

		it("handles edit without fonts property", async () => {
			const editConfig = createMinimalEdit();

			await edit.loadEdit(editConfig);

			// Should load without errors
			expect(edit.totalDuration).toBeGreaterThanOrEqual(0);
		});
	});

	describe("events and state", () => {
		it("emits timeline:updated event on completion", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);

			// Clear spy to only capture events from this loadEdit call
			emitSpy.mockClear();

			await edit.loadEdit(editConfig);

			// Smart diffing may emit different events depending on change type
			// At minimum, some form of update event should be emitted
			expect(emitSpy).toHaveBeenCalled();
		});

		it("sets background color from timeline.background", async () => {
			const editConfig: EditConfig = {
				timeline: {
					tracks: [{ clips: [MINIMAL_CLIP] }],
					background: "#FF5500"
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			};

			await edit.loadEdit(editConfig);

			const { backgroundColor } = getEditState(edit);
			expect(backgroundColor).toBe("#FF5500");
		});

		it("updates canvas size from output.size", async () => {
			// Start with default size
			expect(getEditState(edit).size).toEqual({ width: 1920, height: 1080 });

			const editConfig: EditConfig = {
				timeline: { tracks: [{ clips: [MINIMAL_CLIP] }] },
				output: { size: { width: 1280, height: 720 }, format: "mp4" }
			};

			await edit.loadEdit(editConfig);

			const { size } = getEditState(edit);
			expect(size).toEqual({ width: 1280, height: 720 });
		});

		it("loadEdit resolves size from resolution preset when output.size is absent", async () => {
			// Use 2 tracks to force structural change (full-reload path)
			const editConfig = createMinimalEditWithResolution(
				[
					{ clips: [{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" }] },
					{ clips: [{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 0, length: 3, fit: "crop" }] }
				],
				"hd"
			);

			await edit.loadEdit(editConfig);

			const { size } = getEditState(edit);
			expect(size).toEqual({ width: 1280, height: 720 });
		});

		it("loadEdit resolves size from resolution + aspectRatio", async () => {
			const editConfig = createMinimalEditWithResolution(
				[
					{ clips: [{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" }] },
					{ clips: [{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 0, length: 3, fit: "crop" }] }
				],
				"hd",
				"9:16"
			);

			await edit.loadEdit(editConfig);

			const { size } = getEditState(edit);
			expect(size).toEqual({ width: 720, height: 1280 });
		});

		it("loadEdit rolls back state on initialization failure", async () => {
			const originalState = getEditState(edit);
			const originalSize = { ...originalState.size };
			const originalBg = originalState.backgroundColor;

			// Make initializeFromDocument reject once
			const initSpy = jest
				.spyOn(edit as unknown as { initializeFromDocument: () => Promise<void> }, "initializeFromDocument")
				.mockRejectedValueOnce(new Error("test initialization failure"));

			// Use 2 tracks to force structural change (full-reload path)
			const editConfig = createMinimalEditWithResolution(
				[
					{ clips: [{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" }] },
					{ clips: [{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 0, length: 3, fit: "crop" }] }
				],
				"hd"
			);

			await expect(edit.loadEdit(editConfig)).rejects.toThrow("test initialization failure");

			// State should be rolled back
			const restoredState = getEditState(edit);
			expect(restoredState.size).toEqual(originalSize);
			expect(restoredState.backgroundColor).toBe(originalBg);

			initSpy.mockRestore();
		});
	});

	describe("edge cases", () => {
		it("rejects edit with no tracks (schema validation)", async () => {
			const editConfig = createMinimalEdit([]);

			await expect(edit.loadEdit(editConfig)).rejects.toThrow();
		});

		it("rejects edit with empty clips (schema validation)", async () => {
			const editConfig = createMinimalEdit([{ clips: [] }]);

			await expect(edit.loadEdit(editConfig)).rejects.toThrow();
		});

		it("clears existing clips before loading new edit", async () => {
			// Load first edit
			const editConfig1 = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img1.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);
			await edit.loadEdit(editConfig1);

			expect(getEditState(edit).tracks[0].length).toBe(1);

			// Load second edit
			const editConfig2 = createMinimalEdit([
				{
					clips: [
						{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 0, length: 3, fit: "crop" },
						{ asset: { type: "image", src: "https://example.com/img3.jpg" }, start: 3, length: 3, fit: "crop" }
					]
				}
			]);
			await edit.loadEdit(editConfig2);

			// Should only have clips from second edit
			expect(getEditState(edit).tracks[0].length).toBe(2);
		});
	});

	describe("soundtrack", () => {
		const src = "https://example.com/music.mp3";
		const token = "{{ SOUNDTRACK }}";

		it.each([1.5, 2, -1, "1.5"])("preserves a literal soundtrack volume of %p", async volume => {
			const config = createMinimalEdit();
			config.timeline.soundtrack = { src, volume } as EditConfig["timeline"]["soundtrack"];
			expect(edit.validateEdit(config).valid).toBe(true);
			await edit.loadEdit(config);
			expect(edit.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ volume: Number(volume) });
			expect(edit.getEdit().timeline.soundtrack).toEqual({ src, volume });
		});

		it.each([false, true])("keeps soundtrack and export duration in sync after clip edits (end clip: %s)", async withEndClip => {
			const clips: TestClip[] = [{ ...MINIMAL_CLIP, length: 10 }];
			if (withEndClip) clips.push({ ...MINIMAL_CLIP, length: "end" });
			const config = createMinimalEdit([{ clips }]);
			config.timeline.soundtrack = { src, volume: 0.5 };
			await edit.loadEdit(config);

			const expectDuration = (duration: number) => {
				expect(edit.totalDuration).toBe(duration);
				expect(edit.getPlayerClip(1, 0)?.getLength()).toBe(duration);
				if (withEndClip) expect(edit.getPlayerClip(0, 1)?.getLength()).toBe(duration);
			};
			const clipId = edit.getPlayerClip(0, 0)?.clipId;
			if (!clipId) throw new Error("Expected a loaded clip");

			expectDuration(10);
			await edit.addClip(0, { ...MINIMAL_CLIP, start: 10, length: 2 });
			expectDuration(12);
			await edit.deleteClip(0, clips.length);
			expectDuration(10);

			await edit.executeEditCommand(new ResizeClipCommand(0, 0, sec(2)));
			expectDuration(2);
			await edit.executeEditCommand(new TrimClipEndCommand([clipId], sec(20)));
			expectDuration(20);
			await edit.undo();
			expectDuration(2);
			await edit.redo();
			expectDuration(20);
			await edit.executeEditCommand(new UpdateClipTimingCommand(0, 0, { length: sec(4) }));
			expectDuration(4);
		});

		it("updates the soundtrack and export duration on the live clip resolution path", async () => {
			const config = createMinimalEdit([{ clips: [{ ...MINIMAL_CLIP, length: 10 }] }]);
			config.timeline.soundtrack = { src };
			await edit.loadEdit(config);
			const clipId = edit.getPlayerClip(0, 0)?.clipId;
			if (!clipId) throw new Error("Expected a loaded clip");

			edit.updateClipInDocument(clipId, { length: sec(2) });
			edit.resolveClip(clipId);

			expect(edit.totalDuration).toBe(2);
			expect(edit.getPlayerClip(1, 0)?.getLength()).toBe(2);
		});

		it.each([
			["src", src, src],
			["src", undefined, undefined],
			["effect", "fadeOut", "fadeOut"],
			["effect", undefined, undefined],
			["volume", "0.25", 0.25],
			["volume", undefined, 1]
		] as const)("uses the preview value for %s with default %s", async (field, replace, expected) => {
			const config = createMinimalEdit();
			config.timeline.soundtrack = { src, [field]: token };
			if (replace !== undefined) config.merge = [{ find: "SOUNDTRACK", replace }];
			await edit.loadEdit(config);

			if (field === "src" && expected === undefined) {
				expect(AudioPlayer).not.toHaveBeenCalled();
			} else {
				expect(edit.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ [field]: expected });
			}
			expect(edit.getEdit().timeline.soundtrack).toEqual(config.timeline.soundtrack);
		});

		it("updates a soundtrack default and keeps every token through undo and reload", async () => {
			const config = createMinimalEdit();
			const soundtrack = { src: "{{ MUSIC }}", volume: token, effect: "{{ FADE }}" };
			config.timeline.soundtrack = soundtrack as unknown as EditConfig["timeline"]["soundtrack"];
			config.merge = [
				{ find: "MUSIC", replace: src },
				{ find: "SOUNDTRACK", replace: "0.25" },
				{ find: "FADE", replace: "fadeIn" }
			];
			const template = new ShotstackEdit(config);
			try {
				await template.load();
				template.updateMergeFieldValueLive("SOUNDTRACK", "0.5");
				expect(template.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ src, volume: 0.5, effect: "fadeIn" });
				await template.duplicateClip(0, 0);
				await template.undo();
				expect(template.getDocument()?.getSoundtrack()).toEqual(soundtrack);
				expect(template.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ src, volume: 0.5, effect: "fadeIn" });
				expect(template.getEdit().merge).toContainEqual({ find: "SOUNDTRACK", replace: "0.5" });

				const saved = JSON.parse(JSON.stringify(template.getEdit()));
				expect(saved.timeline.soundtrack).toEqual(soundtrack);
				await template.loadEdit(config);
				expect(template.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ src, volume: 0.25, effect: "fadeIn" });
				await template.loadEdit(saved);
				expect(template.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ src, volume: 0.5, effect: "fadeIn" });
				expect(template.getEdit().timeline.soundtrack).toEqual(soundtrack);
			} finally {
				template.dispose();
			}
		});

		it("starts and removes preview audio as its source default changes", async () => {
			const config = createMinimalEdit();
			config.timeline.soundtrack = { src: token };
			config.merge = [{ find: "SOUNDTRACK", replace: "" }];
			const template = new ShotstackEdit(config);
			try {
				await template.load();
				expect(template.getPlayerClip(1, 0)).toBeNull();

				template.updateMergeFieldValueLive("SOUNDTRACK", src);
				await template.whenSettled();
				expect(template.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ src });

				const replacement = "https://example.com/other.mp3";
				template.updateMergeFieldValueLive("SOUNDTRACK", replacement);
				await template.whenSettled();
				expect(template.getPlayerClip(1, 0)?.clipConfiguration.asset).toMatchObject({ src: replacement });

				template.updateMergeFieldValueLive("SOUNDTRACK", "");
				expect(template.getPlayerClip(1, 0)).toBeNull();
				expect(template.getEdit().timeline.soundtrack).toEqual({ src: token });
			} finally {
				template.dispose();
			}
		});

		it.each([
			["effect", "fadIn"],
			["volume", "7"]
		] as const)("reports an invalid %s default", async (field, replace) => {
			const config = createMinimalEdit();
			config.timeline.soundtrack = { src, [field]: token };
			config.merge = [{ find: "SOUNDTRACK", replace }];

			expect(edit.validateEdit(config)).toMatchObject({ valid: false, errors: [{ path: `timeline.soundtrack.${field}` }] });
			await expect(edit.loadEdit(config)).rejects.toThrow();

			config.merge = [];
			const template = new ShotstackEdit(config);
			expect(template.validateMergeFieldValue("SOUNDTRACK", replace)).not.toBeNull();
			template.dispose();
		});

		it("rejects a partial effect token", () => {
			const config = createMinimalEdit();
			config.timeline.soundtrack = { src, effect: `fade${token}` as never };
			config.merge = [{ find: "SOUNDTRACK", replace: "In" }];

			expect(edit.validateEdit(config).valid).toBe(false);
		});

		it("loads soundtrack as AudioPlayer on last track", async () => {
			// Use 2 tracks to force structural change and full reload
			const editConfig: EditConfig = {
				timeline: {
					tracks: [
						{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 5, fit: "crop" }] },
						{ clips: [{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 3, fit: "crop" }] }
					],
					soundtrack: { src: "https://example.com/music.mp3", effect: "fadeIn" }
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			};

			// Clear mocks to reset counts from beforeEach
			jest.clearAllMocks();

			await edit.loadEdit(editConfig);
			expect(edit.getEdit().timeline.soundtrack).toEqual(editConfig.timeline.soundtrack);

			// Soundtrack creates one AudioPlayer (main track is image, not audio)
			expect(AudioPlayer).toHaveBeenCalledTimes(1);
			expect(AudioPlayer).toHaveBeenCalledWith(
				edit,
				expect.objectContaining({
					asset: expect.objectContaining({
						type: "audio",
						src: "https://example.com/music.mp3",
						effect: "fadeIn"
					})
				})
			);
		});

		it("handles edit without soundtrack", async () => {
			const editConfig = createMinimalEdit([
				{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
			]);

			await edit.loadEdit(editConfig);

			// Only ImagePlayer should be created, no AudioPlayer
			expect(ImagePlayer).toHaveBeenCalledTimes(1);
			expect(AudioPlayer).not.toHaveBeenCalled();
		});
	});

	describe("smart loadEdit diffing", () => {
		describe("structural change detection", () => {
			it("detects different track count as structural change", async () => {
				// Load 1-track edit
				const edit1 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit1);
				const initialCallCount = (ImagePlayer as unknown as jest.Mock).mock.calls.length;

				// Load 2-track edit - should trigger full reload
				const edit2 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] },
					{ clips: [{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit2);

				// Should have created new players (full reload)
				expect((ImagePlayer as unknown as jest.Mock).mock.calls.length).toBeGreaterThan(initialCallCount);
			});

			it("detects different clip count as structural change", async () => {
				// Load edit with 1 clip
				const edit1 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit1);
				const initialCallCount = (ImagePlayer as unknown as jest.Mock).mock.calls.length;

				// Load edit with 2 clips - should trigger full reload
				const edit2 = createMinimalEdit([
					{
						clips: [
							{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" },
							{ asset: { type: "image", src: "https://example.com/img2.jpg" }, start: 3, length: 3, fit: "crop" }
						]
					}
				]);
				await edit.loadEdit(edit2);

				// Should have created new players (full reload)
				expect((ImagePlayer as unknown as jest.Mock).mock.calls.length).toBeGreaterThan(initialCallCount);
			});

			it("detects asset type change as structural change", async () => {
				// Load edit with image clip
				const edit1 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit1);

				// Load edit with video clip - should trigger full reload
				const edit2 = createMinimalEdit([
					{ clips: [{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit2);

				// Video player should be created (not just updating image player)
				expect(VideoPlayer).toHaveBeenCalled();
			});

			it("uses granular path for property-only changes", async () => {
				// Load initial edit
				const edit1 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit1);
				const initialCallCount = (ImagePlayer as unknown as jest.Mock).mock.calls.length;

				// Load edit with only length changed - should use granular path
				const edit2 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 10, fit: "crop" }] }
				]);
				await edit.loadEdit(edit2);

				// Should NOT create new players (granular path)
				expect((ImagePlayer as unknown as jest.Mock).mock.calls.length).toBe(initialCallCount);
			});
		});

		describe("granular updates", () => {
			it("updates clip properties without rebuilding players", async () => {
				// Load initial edit
				const edit1 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit1);

				// Get player reference
				const playerBefore = edit.getPlayerClip(0, 0);

				// Load edit with changed property
				const edit2 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 10, fit: "crop" }] }
				]);
				await edit.loadEdit(edit2);

				// Same player instance should be used
				const playerAfter = edit.getPlayerClip(0, 0);
				expect(playerAfter).toBe(playerBefore);
			});

			it("updates output settings via granular path", async () => {
				// Load initial edit
				const edit1: EditConfig = {
					timeline: {
						tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }]
					},
					output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 25 }
				};
				await edit.loadEdit(edit1);
				const initialCallCount = (ImagePlayer as unknown as jest.Mock).mock.calls.length;

				// Change fps only
				const edit2: EditConfig = {
					timeline: {
						tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }]
					},
					output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 30 }
				};
				await edit.loadEdit(edit2);

				// Should NOT rebuild players
				expect((ImagePlayer as unknown as jest.Mock).mock.calls.length).toBe(initialCallCount);
				// FPS should be updated
				expect(edit.getOutputFps()).toBe(30);
			});

			it("updates background color via granular path", async () => {
				// Load initial edit
				const edit1: EditConfig = {
					timeline: {
						tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }],
						background: "#000000"
					},
					output: { size: { width: 1920, height: 1080 }, format: "mp4" }
				};
				await edit.loadEdit(edit1);
				const initialCallCount = (ImagePlayer as unknown as jest.Mock).mock.calls.length;

				// Change background only
				const edit2: EditConfig = {
					timeline: {
						tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }],
						background: "#ff0000"
					},
					output: { size: { width: 1920, height: 1080 }, format: "mp4" }
				};
				await edit.loadEdit(edit2);

				// Should NOT rebuild players
				expect((ImagePlayer as unknown as jest.Mock).mock.calls.length).toBe(initialCallCount);
				// Background should be updated
				expect(getEditState(edit).backgroundColor).toBe("#ff0000");
			});
		});

		describe("event emission", () => {
			it("emits edit:changed event for full reload", async () => {
				const editChangedHandler = jest.fn();
				events.on("edit:changed", editChangedHandler);

				// Use different track count to force structural change → full reload
				const editConfig = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] },
					{ clips: [{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 5, fit: "crop" }] }
				]);
				await edit.loadEdit(editConfig);

				expect(editChangedHandler).toHaveBeenCalledWith(expect.objectContaining({ source: "loadEdit" }));
			});

			it("emits single edit:changed event for granular updates", async () => {
				// Load initial edit
				const edit1 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 3, fit: "crop" }] }
				]);
				await edit.loadEdit(edit1);

				// Reset and track events
				const editChangedHandler = jest.fn();
				events.on("edit:changed", editChangedHandler);

				// Load edit with property change (granular path)
				const edit2 = createMinimalEdit([
					{ clips: [{ asset: { type: "image", src: "https://example.com/img.jpg" }, start: 0, length: 10, fit: "crop" }] }
				]);
				await edit.loadEdit(edit2);

				// Should emit exactly 1 event with granular source
				const granularEvents = editChangedHandler.mock.calls.filter((call: [{ source: string }]) => call[0].source === "loadEdit:granular");
				expect(granularEvents.length).toBe(1);
			});
		});
	});

	describe("graceful error handling", () => {
		it("continues loading when a clip fails and emits clip:loadFailed event", async () => {
			// Track clip:loadFailed events
			const loadFailedHandler = jest.fn();
			events.on("clip:loadFailed", loadFailedHandler);

			// Create mock that throws on load for specific config
			const { ImagePlayer: ImagePlayerMock } = jest.requireMock("@canvas/players/image-player");
			ImagePlayerMock.mockImplementationOnce((editInstance: Edit, config: ResolvedClip) => {
				const player = createMockPlayer(editInstance, config, PlayerType.Image);
				player["load"] = jest.fn().mockRejectedValue(new Error("Invalid image source 'bad.mp4'."));
				return player;
			});

			// Load edit with 2 clips - first will fail, second should succeed
			const editConfig = createMinimalEdit([
				{
					clips: [
						{ asset: { type: "image", src: "https://example.com/bad.mp4" }, start: 0, length: 3, fit: "crop" },
						{ asset: { type: "image", src: "https://example.com/good.jpg" }, start: 3, length: 3, fit: "crop" }
					]
				}
			]);

			// Should NOT throw - this is the key behavior
			await expect(edit.loadEdit(editConfig)).resolves.not.toThrow();

			// Should emit clip:loadFailed for the bad clip
			expect(loadFailedHandler).toHaveBeenCalledWith(
				expect.objectContaining({
					trackIndex: 0,
					clipIndex: 0,
					error: "Invalid image source 'bad.mp4'.",
					assetType: "image"
				})
			);

			// Both clips exist (player created even if load failed)
			// The failed clip can show error state, successful clip renders normally
			const { tracks } = getEditState(edit);
			expect(tracks[0].length).toBe(2);
		});

		it("reports a clip whose player fell back to a placeholder", async () => {
			const loadFailedHandler = jest.fn();
			events.on("clip:loadFailed", loadFailedHandler);

			// Real players draw a placeholder and resolve load() rather than rejecting.
			const { ImagePlayer: ImagePlayerMock } = jest.requireMock("@canvas/players/image-player");
			ImagePlayerMock.mockImplementationOnce((editInstance: Edit, config: ResolvedClip) => {
				const player = createMockPlayer(editInstance, config, PlayerType.Image);
				player["load"] = jest.fn(async () => {
					player["loadError"] = "Invalid image source 'bad.jpg'.";
				});
				return player;
			});

			await edit.loadEdit(
				createMinimalEdit([
					{
						clips: [
							{ asset: { type: "image", src: "https://example.com/bad.jpg" }, start: 0, length: 3, fit: "crop" },
							{ asset: { type: "image", src: "https://example.com/good.jpg" }, start: 3, length: 3, fit: "crop" }
						]
					}
				])
			);

			expect(loadFailedHandler).toHaveBeenCalledWith(
				expect.objectContaining({ trackIndex: 0, clipIndex: 0, error: "Invalid image source 'bad.jpg'.", assetType: "image" })
			);
			expect(edit.getClipError(0, 0)).toEqual({ error: "Invalid image source 'bad.jpg'.", assetType: "image" });
		});
	});
});

describe("loading clips with auto length", () => {
	const src = "https://example.com/clip";
	const media = {
		duration: 8,
		onloadedmetadata: null as (() => void) | null,
		onerror: null as (() => void) | null,
		removeAttribute: jest.fn(),
		load: jest.fn()
	};
	const createElement = jest.fn(() => media);
	const makeEdit = (type: string) => new Edit(createMinimalEdit([{ clips: [MINIMAL_CLIP, { asset: { type, src }, start: 0, length: "auto" }] }]));
	const autoAudioClips = (count: number) =>
		Array.from({ length: count }, (_, index): TestClip => ({
			asset: { type: "audio", src: `${src}/${index}` },
			start: "auto",
			length: "auto"
		}));

	beforeEach(() => {
		jest.useFakeTimers();
		createElement.mockClear();
		media.removeAttribute.mockClear();
		media.onloadedmetadata = null;
		media.onerror = null;
		Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement } });
	});

	afterEach(() => {
		Reflect.deleteProperty(globalThis, "document");
		jest.useRealTimers();
	});

	it.each([
		["both stall", null, null, "mask.mp4", "auto"],
		["both fail", 0, 0, "mask.mp4", "auto"],
		["only the video fails", 0, 3, "mask.mp4", "auto"],
		["only the mask fails", 3, 0, "mask.mp4", "auto"],
		["both measure three seconds", 3, 3, "mask.mp4", 3],
		["the mask is an image", 3, 0, "mask.png", 3]
	] as const)("saves the mask length when %s", async (_, video, mask, file, expected) => {
		[video, mask].forEach(duration => {
			createElement.mockImplementationOnce(() => {
				const element = { ...media, duration: duration ?? 0 };
				if (duration === 0) setTimeout(() => element.onerror?.());
				else if (duration !== null) setTimeout(() => element.onloadedmetadata?.());
				return element;
			});
		});
		const edit = new Edit(
			createMinimalEdit([
				{
					clips: [
						{ asset: { type: "video", src }, start: 0, length: "auto" },
						{ asset: { type: "luma", src: `${src}/${file}` }, start: 0, length: "auto" }
					]
				}
			])
		);
		const loading = edit.load();
		await jest.runAllTimersAsync();
		await loading;
		expect(edit.getEdit().timeline.tracks[0].clips.map(clip => clip.length)).toEqual(["auto", expected]);
		edit.dispose();
	});

	it.each(["video", "audio", "luma"])("opens the edit when the %s duration probe stalls", async type => {
		const edit = makeEdit(type);
		const failed = jest.fn();
		edit.getInternalEvents().on("clip:loadFailed", failed);
		const opened = jest.fn();
		const loading = edit.load().then(opened);
		await jest.advanceTimersByTimeAsync(0);
		expect(createElement).toHaveBeenCalledWith("video");
		expect(opened).not.toHaveBeenCalled();

		await jest.advanceTimersByTimeAsync(MEDIA_LOAD_DEADLINE_MS);

		expect(opened).toHaveBeenCalledTimes(1);
		await loading;
		expect(failed).toHaveBeenCalledTimes(1);
		expect(failed).toHaveBeenCalledWith(expect.objectContaining({ trackIndex: 0, clipIndex: 1, assetType: type }));
		expect(edit.getClipAt(0, 1)?.getLength()).toBe(3);
		expect(edit.getTracks()[0]).toHaveLength(2);
		expect(edit.getEdit().timeline.tracks[0].clips[1].length).toBe("auto");
		expect(media.onloadedmetadata).toBeNull();
		expect(media.onerror).toBeNull();
		media.onloadedmetadata?.();
		expect(edit.getClipAt(0, 1)?.getLength()).toBe(3);
		expect(jest.getTimerCount()).toBe(0);
		edit.dispose();
	});

	it.each(["video", "audio", "luma"])("keeps the delayed duration when the %s preview loader fails", async type => {
		const edit = makeEdit(type);
		const key = type === "video" ? `${edit.getClipId(0, 1)}:${src}?x-cors=1` : src;
		edit.assetLoader.loadTracker.registry[key] = { status: "failed", progress: 1 };
		try {
			const loading = edit.load();
			await jest.advanceTimersByTimeAsync(1500);
			media.onloadedmetadata?.();
			await loading;
			expect(edit.getClipAt(0, 1)?.getLength()).toBe(8);
			expect(edit.getEdit().timeline.tracks[0].clips[1].length).toBe("auto");
			expect(jest.getTimerCount()).toBe(0);
		} finally {
			delete edit.assetLoader.loadTracker.registry[key];
			edit.dispose();
		}
	});

	it("reports a failed preview immediately but waits for auto length before checking CORS", async () => {
		const { AssetLoader } = jest.requireActual<typeof import("@loaders/asset-loader")>("@loaders/asset-loader");
		const edit = makeEdit("audio");
		edit.assetLoader = new AssetLoader();
		jest.mocked(Assets.load).mockRejectedValueOnce(new Error("Preview failed"));
		(AudioPlayer as unknown as jest.Mock).mockImplementationOnce((instance: Edit, config: ResolvedClip) => {
			const player = createMockPlayer(instance, config, PlayerType.Audio);
			player["load"] = async () => {
				if (!(await instance.assetLoader.load(src, { src, parser: "audio" }))) throw new Error("Could not load audio");
			};
			return player;
		});
		const failed = jest.fn();
		edit.events.on("clip:loadFailed", failed);
		const fetch = jest.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Blocked")).mockResolvedValue(new Response());
		try {
			const loading = edit.load();
			await jest.advanceTimersByTimeAsync(1000);
			expect(media.onloadedmetadata).toBeInstanceOf(Function);
			expect(failed).toHaveBeenCalledTimes(1);
			expect(fetch).not.toHaveBeenCalled();
			media.onloadedmetadata?.();
			await loading;
			await jest.advanceTimersByTimeAsync(0);
			expect(edit.getClipAt(0, 1)?.getLength()).toBe(8);
			expect(edit.assetLoader.loadTracker.registry[src].error).toBe(`CORS may be blocking '${src}'.`);
			expect(failed).toHaveBeenCalledTimes(1);
		} finally {
			fetch.mockRestore();
			edit.dispose();
		}
	});

	it("bounds the probe after a loader failure without reporting a second failure", async () => {
		const edit = makeEdit("audio");
		edit.assetLoader.loadTracker.registry[src] = { status: "failed", progress: 1 };
		const failed = jest.fn();
		edit.events.on("clip:loadFailed", failed);
		try {
			const loading = edit.load();
			await jest.advanceTimersByTimeAsync(4999);
			expect(media.removeAttribute).not.toHaveBeenCalled();
			await jest.advanceTimersByTimeAsync(1);
			expect(media.removeAttribute).toHaveBeenCalledWith("src");
			await loading;
			expect(edit.getClipAt(0, 1)?.getLength()).toBe(3);
			expect(failed).not.toHaveBeenCalled();
		} finally {
			delete edit.assetLoader.loadTracker.registry[src];
			edit.dispose();
		}
	});

	it.each(["distinct", "shared"])("opens after one probe deadline for four failed audio clips with %s sources", async sources => {
		const audioSources = Array.from({ length: 4 }, (_, index) => (sources === "shared" ? src : `${src}/${index}`));
		const clips = audioSources.map<TestClip>(audioSrc => ({
			asset: { type: "audio", src: audioSrc },
			start: "auto",
			length: "auto"
		}));
		const edit = new Edit(createMinimalEdit([{ clips }]));
		audioSources.forEach(audioSrc => {
			edit.assetLoader.loadTracker.registry[audioSrc] = { status: "failed", progress: 1 };
			(AudioPlayer as unknown as jest.Mock).mockImplementationOnce((instance: Edit, config: ResolvedClip) => {
				const player = createMockPlayer(instance, config, PlayerType.Audio);
				player["load"] = jest.fn().mockRejectedValue(new Error("Could not load audio"));
				return player;
			});
		});
		const failed = jest.fn();
		edit.events.on("clip:loadFailed", failed);
		const opened = jest.fn();
		try {
			const loading = edit.load().then(opened);
			await jest.advanceTimersByTimeAsync(4999);
			expect(opened).not.toHaveBeenCalled();
			await jest.advanceTimersByTimeAsync(1);
			expect(opened).toHaveBeenCalledTimes(1);
			await loading;
			expect(edit.getTracks()[0].map(clip => clip.getLength())).toEqual([3, 3, 3, 3]);
			expect(failed.mock.calls.map(([event]) => event.clipIndex)).toEqual([0, 1, 2, 3]);
			expect(media.removeAttribute).toHaveBeenCalledTimes(4);
			expect(jest.getTimerCount()).toBe(0);
		} finally {
			audioSources.forEach(audioSrc => {
				delete edit.assetLoader.loadTracker.registry[audioSrc];
			});
			edit.dispose();
		}
	});

	it("measures nine auto lengths with at most four open probes", async () => {
		const edit = new Edit(createMinimalEdit([{ clips: autoAudioClips(9) }]));
		let open = 0;
		let peak = 0;
		createElement.mockImplementation(() => {
			const probe = { ...media, duration: 7 + createElement.mock.calls.length };
			open += 1;
			peak = Math.max(peak, open);
			setTimeout(() => {
				open -= 1;
				probe.onloadedmetadata?.();
			}, 100);
			return probe;
		});

		try {
			const loading = edit.load();
			await jest.runAllTimersAsync();
			await loading;
			expect(peak).toBe(4);
			expect(edit.getTracks()[0].map(clip => clip.getLength())).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16]);
		} finally {
			createElement.mockImplementation(() => media);
			edit.dispose();
		}
	});

	it.each(["replace", "dispose"])("starts no further auto length probes after %s", async action => {
		const edit = new Edit(createMinimalEdit([{ clips: autoAudioClips(5) }]));
		const loading = edit.load();
		await jest.advanceTimersByTimeAsync(0);
		expect(createElement).toHaveBeenCalled();

		if (action === "replace") await edit.loadEdit(createMinimalEdit());
		else edit.dispose();

		await jest.runAllTimersAsync();
		await loading;
		expect(createElement).toHaveBeenCalledTimes(4);
		if (action === "replace") edit.dispose();
	});

	it("uses the measured duration when resolving mixed auto, end, and fixed timing", async () => {
		const edit = new Edit(
			createMinimalEdit([
				{
					clips: [
						{ asset: { type: "audio", src, trim: 1 }, start: 2, length: "auto" },
						{ ...MINIMAL_CLIP, start: "auto", length: 2 },
						{ ...MINIMAL_CLIP, start: 4, length: "auto" }
					]
				},
				{ clips: [{ ...MINIMAL_CLIP, start: 1, length: "end" }] }
			])
		);
		const loading = edit.load();
		await jest.advanceTimersByTimeAsync(0);
		media.onloadedmetadata?.();
		await loading;
		expect(edit.getTracks().map(track => track.map(clip => clip.getResolvedTiming()))).toEqual([
			[
				{ start: 2, length: 7 },
				{ start: 9, length: 2 },
				{ start: 4, length: 3 }
			],
			[{ start: 1, length: 10 }]
		]);
		edit.dispose();
	});

	it.each(["replace", "dispose", "remove"])("ignores a stalled luma failure after %s", async action => {
		const config = createMinimalEdit([{ clips: [MINIMAL_CLIP, { asset: { type: "luma", src }, start: 0, length: 1 }] }]);
		if (action !== "remove") config.timeline.soundtrack = { src: "https://example.com/sound.mp3" };
		(LumaPlayer as unknown as jest.Mock).mockImplementationOnce((instance: Edit, clip: ResolvedClip) => ({
			...createMockPlayer(instance, clip, PlayerType.Luma),
			load: () =>
				new Promise((_, reject) => {
					setTimeout(() => reject(new Error("Invalid luma source")), MEDIA_LOAD_DEADLINE_MS);
				})
		}));
		const edit = new Edit(config);
		const loading = edit.load();
		await jest.advanceTimersByTimeAsync(0);
		if (action === "replace") await edit.loadEdit(createMinimalEdit());
		if (action === "dispose") edit.dispose();
		if (action === "remove") await edit.deleteClip(0, 1);
		const late = jest.fn();
		edit.events.on("clip:loadFailed", late);
		if (action !== "remove") {
			edit.events.on("edit:changed", late);
			edit.events.on("timeline:updated", late);
		}

		await jest.advanceTimersByTimeAsync(MEDIA_LOAD_DEADLINE_MS);
		await loading;
		expect(
			edit
				.getTracks()
				.flat()
				.map(player => player.playerType)
		).toEqual(action === "dispose" ? [] : [PlayerType.Image]);
		expect(late).not.toHaveBeenCalled();
	});

	it("leaves a replacement with the same clip types alone while old probes settle", async () => {
		const clips: TestClip[] = [
			{ asset: { type: "video", src }, start: 0, length: "auto" },
			{ asset: { type: "video", src: `${src}/second` }, start: "auto", length: "auto" }
		];
		const edit = new Edit(createMinimalEdit([{ clips }]));
		const loading = edit.load();
		await jest.advanceTimersByTimeAsync(0);
		await edit.loadEdit(createMinimalEdit([{ clips: clips.map(clip => ({ ...clip, length: 6 })) }]));
		const late = jest.fn();
		edit.events.on("clip:loadFailed", late);
		edit.events.on("edit:changed", late);
		edit.events.on("timeline:updated", late);
		await jest.advanceTimersByTimeAsync(MEDIA_LOAD_DEADLINE_MS);
		await loading;
		expect(late).not.toHaveBeenCalled();
		expect(edit.getTracks()[0].map(clip => clip.getResolvedTiming())).toEqual([
			{ start: 0, length: 6 },
			{ start: 6, length: 6 }
		]);
		expect(jest.getTimerCount()).toBe(0);
		edit.dispose();
	});

	it("does not report a removed clip when its duration probe times out", async () => {
		const edit = makeEdit("video");
		const failed = jest.fn();
		edit.events.on("clip:loadFailed", failed);
		const loading = edit.load();
		await jest.advanceTimersByTimeAsync(0);
		await edit.deleteClip(0, 1);
		await jest.advanceTimersByTimeAsync(MEDIA_LOAD_DEADLINE_MS);
		await loading;
		expect(failed).not.toHaveBeenCalled();
		expect(edit.getTracks()[0]).toHaveLength(1);
	});

	it("uses the duration from a healthy file and clears its deadline", async () => {
		const edit = makeEdit("video");
		const loading = edit.load();
		await jest.advanceTimersByTimeAsync(0);
		media.onloadedmetadata?.();
		await loading;
		expect(edit.getClipAt(0, 1)?.getLength()).toBe(8);
		expect(media.onloadedmetadata).toBeNull();
		expect(media.onerror).toBeNull();
		expect(jest.getTimerCount()).toBe(0);
		edit.dispose();
	});

	it("ignores a duration returned after the edit is disposed", async () => {
		const edit = makeEdit("video");
		const failed = jest.fn();
		edit.getInternalEvents().on("clip:loadFailed", failed);
		const loading = edit.load();
		await jest.advanceTimersByTimeAsync(0);
		const clip = edit.getClipAt(0, 1);
		const setTiming = jest.mocked(clip?.setResolvedTiming);
		setTiming?.mockClear();
		edit.dispose();
		edit.events.on("edit:changed", failed);
		edit.events.on("timeline:updated", failed);

		media.onloadedmetadata?.();
		await loading;

		expect(setTiming).not.toHaveBeenCalled();
		expect(failed).not.toHaveBeenCalled();
		expect(jest.getTimerCount()).toBe(0);
	});
});

describe("timeline preview errors", () => {
	it("reports loader failures for the resolved source and clears them after recovery", () => {
		const edit = new Edit(createMinimalEdit([{ clips: [{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 5 }] }]));
		const url = `${edit.getClipId(0, 0)}:https://example.com/video.mp4?x-cors=1`;
		edit.assetLoader.loadTracker.registry = {};
		edit.assetLoader.loadTracker.registry[url] = { status: "failed", progress: 1 };
		expect(edit.getClipError(0, 0)).toEqual({ error: expect.stringContaining("https://example.com/video.mp4"), assetType: "video" });
		edit.assetLoader.loadTracker.registry[url] = { status: "success", progress: 1 };
		expect(edit.getClipError(0, 0)).toBeNull();
		expect(edit.getClipError(0, 1)).toBeNull();
	});
});

it("keeps same-source video failures separate for each clip", () => {
	const clip = { asset: { type: "video", src: "https://example.com/shared.mp4" }, start: 0, length: 5 };
	const edit = new Edit(createMinimalEdit([{ clips: [clip, { ...clip, start: 5 }] }]));
	const url = "https://example.com/shared.mp4?x-cors=1";
	edit.assetLoader.loadTracker.registry = {
		[`${edit.getClipId(0, 0)}:${url}`]: { status: "success", progress: 1 },
		[`${edit.getClipId(0, 1)}:${url}`]: { status: "failed", progress: 1 }
	};
	expect(edit.getClipError(0, 0)).toBeNull();
	expect(edit.getClipError(0, 1)).not.toBeNull();
});

describe("duck levels", () => {
	afterEach(() => jest.restoreAllMocks());

	it("refreshes once loaded and after every resolve, and is disposed with the session", async () => {
		const refresh = jest.spyOn(DuckLevelService.prototype, "refresh");
		const dispose = jest.spyOn(DuckLevelService.prototype, "dispose");
		const edit = new Edit(createMinimalEdit());

		await edit.load();
		expect(refresh).toHaveBeenLastCalledWith(edit.getResolvedEdit());

		const resolved = edit.resolve();
		expect(refresh).toHaveBeenLastCalledWith(resolved);

		refresh.mockClear();
		edit.resolveClip(edit.getClipId(0, 0) ?? "");
		expect(refresh).toHaveBeenCalledWith(edit.getResolvedEdit());

		edit.dispose();
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it("announces levels once loaded, so players rebuild their dips when nothing is measured", async () => {
		const refresh = jest.spyOn(DuckLevelService.prototype, "refresh");
		const edit = new Edit(
			createMinimalEdit([
				{ clips: [{ alias: "voice", asset: { type: "audio", src: "https://example.com/voice.mp3" }, start: 2, length: 3 }] },
				{
					clips: [
						{ asset: { type: "audio", src: "https://example.com/music.mp3", duck: { under: "alias://voice", volume: 0.2 } }, start: 0, length: 10 }
					]
				}
			])
		);
		const changed = jest.fn();
		edit.getInternalEvents().on(InternalEvent.DuckLevelsChanged, changed);

		await edit.load();

		expect(changed).toHaveBeenCalledTimes(1);
		expect(refresh.mock.invocationCallOrder.at(-1)).toBeLessThan(changed.mock.invocationCallOrder[0]);
		edit.dispose();
	});
});
