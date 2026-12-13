/**
 * Player Sync Tests
 *
 * These tests verify that player time calculations use correct units (seconds).
 * Both edit.playbackTime and player.getPlaybackTime() are in seconds.
 *
 * Key invariants tested:
 * - getPlaybackTime() returns seconds relative to clip start
 * - getCurrentDrift() returns seconds (video vs expected time)
 * - Time values are consistent across all player types
 */

import { VideoPlayer } from "@canvas/players/video-player";
import { AudioPlayer } from "@canvas/players/audio-player";
import { LumaPlayer } from "@canvas/players/luma-player";
import { CaptionPlayer } from "@canvas/players/caption-player";
import { Player } from "@canvas/players/player";
import type { Edit } from "@core/edit-session";
import { sec, type Seconds } from "@core/timing/types";
import type { ResolvedClip, VideoAsset, AudioAsset, LumaAsset, CaptionAsset, Tween } from "@schemas";
import * as howler from "howler";
import * as pixi from "pixi.js";

// Mock pixi-filters (must be before pixi.js)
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
		return {
			children,
			sortableChildren: true,
			parent: null as unknown,
			label: null as string | null,
			zIndex: 0,
			addChild: jest.fn((child: { parent?: unknown }) => {
				children.push(child);
				return child;
			}),
			removeChild: jest.fn((child: unknown) => {
				const idx = children.indexOf(child);
				if (idx !== -1) children.splice(idx, 1);
				return child;
			}),
			destroy: jest.fn(),
			setMask: jest.fn()
		};
	};

	return {
		// eslint-disable-next-line global-require, @typescript-eslint/no-require-imports
		...require("./helpers/pixi-mock-filters").pixiFilterStubs,
		Container: jest.fn().mockImplementation(createMockContainer),
		Graphics: jest.fn().mockImplementation(() => ({
			rect: jest.fn().mockReturnThis(),
			fill: jest.fn().mockReturnThis(),
			clear: jest.fn().mockReturnThis(),
			destroy: jest.fn()
		})),
		Sprite: jest.fn().mockImplementation(() => ({
			texture: {},
			width: 1920,
			height: 1080,
			anchor: { set: jest.fn() },
			destroy: jest.fn()
		})),
		Texture: {
			from: jest.fn(),
			WHITE: {}
		},
		Rectangle: jest.fn().mockImplementation((x, y, w, h) => ({ x, y, width: w, height: h })),
		Assets: {
			load: jest.fn(),
			unload: jest.fn(),
			cache: { has: jest.fn().mockReturnValue(false) }
		},
		VideoSource: class MockVideoSource {
			resource: HTMLVideoElement;

			alphaMode = "premultiply-alpha-on-upload";

			constructor(opts: { resource: HTMLVideoElement }) {
				this.resource = opts.resource;
			}
		},
		ColorMatrixFilter: jest.fn(() => ({ negative: jest.fn() }))
	};
});

// Mock howler for AudioPlayer
jest.mock("howler", () => ({
	Howler: { ctx: { state: "running" }, usingWebAudio: true },
	Howl: jest.fn().mockImplementation(() => ({
		play: jest.fn(),
		pause: jest.fn(),
		stop: jest.fn(),
		seek: jest.fn().mockReturnValue(0),
		volume: jest.fn().mockReturnValue(1),
		rate: jest.fn().mockReturnValue(1),
		duration: jest.fn().mockReturnValue(10),
		unload: jest.fn()
	}))
}));

// Mock AssetLoader
jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockResolvedValue({}),
		loadVideoUnique: jest.fn().mockResolvedValue(null),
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
		cleanupForPlayer: jest.fn()
	}))
}));

// Mock TextPlayer
jest.mock("@canvas/players/text-player", () => ({
	TextPlayer: { resetFontCache: jest.fn() }
}));

// Mock AlignmentGuides
jest.mock("@canvas/system/alignment-guides", () => ({
	AlignmentGuides: jest.fn().mockImplementation(() => ({
		drawCanvasGuide: jest.fn(),
		drawClipGuide: jest.fn(),
		clear: jest.fn()
	}))
}));

// Mock captions module
jest.mock("@core/captions", () => ({
	findActiveCue: jest.fn().mockReturnValue(null)
}));

// Mock subtitle loader
jest.mock("@loaders/subtitle-load-parser", () => ({
	SubtitleLoadParser: {
		load: jest.fn().mockResolvedValue([])
	}
}));

// Mock font config
jest.mock("@core/fonts/font-config", () => ({
	parseFontFamily: jest.fn().mockReturnValue("Arial"),
	resolveFontPath: jest.fn().mockReturnValue(null)
}));

// ─────────────────────────────────────────────────────────────────────────────
// Helper Functions
// ─────────────────────────────────────────────────────────────────────────────

function createMockVideoElement(): HTMLVideoElement {
	return {
		currentTime: 0,
		play: jest.fn().mockResolvedValue(undefined),
		pause: jest.fn(),
		paused: false,
		volume: 1,
		readyState: 4,
		videoWidth: 1920,
		videoHeight: 1080,
		duration: 10,
		src: "",
		load: jest.fn()
	} as unknown as HTMLVideoElement;
}

function createMockEdit(playbackTimeSec: number): Edit {
	return {
		playbackTime: sec(playbackTimeSec) as Seconds, // Use Seconds branded type
		isPlaying: true,
		assetLoader: {
			load: jest.fn(),
			loadVideoUnique: jest.fn(),
			incrementRef: jest.fn(),
			decrementRef: jest.fn()
		},
		events: { emit: jest.fn(), on: jest.fn(), off: jest.fn() },
		output: { size: { width: 1920, height: 1080 } }
	} as unknown as Edit;
}

function createVideoClipConfig(trim = 0, start = 0, speed?: number): ResolvedClip {
	return {
		asset: { type: "video", src: "test.mp4", trim, speed } as VideoAsset,
		start,
		length: 10
	} as ResolvedClip;
}

function createAudioClipConfig(trim = 0, start = 0, speed?: number): ResolvedClip {
	return {
		asset: { type: "audio", src: "test.mp3", trim, speed } as AudioAsset,
		start,
		length: 10
	} as ResolvedClip;
}

function createLumaClipConfig(start = 0): ResolvedClip {
	return {
		asset: { type: "luma", src: "luma.mp4" } as LumaAsset,
		start,
		length: 10
	} as ResolvedClip;
}

function createCaptionClipConfig(start = 0): ResolvedClip {
	return {
		asset: { type: "caption", src: "captions.srt" } as CaptionAsset,
		start,
		length: 10
	} as ResolvedClip;
}

// ─────────────────────────────────────────────────────────────────────────────
// VideoPlayer Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("VideoPlayer", () => {
	describe("getPlaybackTime", () => {
		it("returns time in seconds", () => {
			// edit.playbackTime = 2.5 seconds from timeline start
			const mockEdit = createMockEdit(2.5);

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(0, 0));

			// getPlaybackTime() should return 2.5 seconds
			const playbackTime = player.getPlaybackTime();

			expect(playbackTime).toBe(2.5);
		});

		it("accounts for clip start time", () => {
			// edit.playbackTime = 5 seconds, clip starts at 2 seconds
			const mockEdit = createMockEdit(5);

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(0, 2));

			// playbackTime should be 5 - 2 = 3 seconds (relative to clip start)
			expect(player.getPlaybackTime()).toBe(3);
		});

		it("clamps to 0 when before clip start", () => {
			// edit.playbackTime = 1 second, but clip starts at 2 seconds
			const mockEdit = createMockEdit(1);

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(0, 2));

			// Should return 0, not negative
			expect(player.getPlaybackTime()).toBe(0);
		});

		it("clamps to clip length when past end", () => {
			// edit.playbackTime = 15 seconds, clip is 10 seconds long starting at 0
			const mockEdit = createMockEdit(15);

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(0, 0));

			// Should return 10 (clip length), not 15
			expect(player.getPlaybackTime()).toBe(10);
		});
	});

	describe("getCurrentDrift", () => {
		it("returns drift in seconds", () => {
			const mockEdit = createMockEdit(3); // 3 seconds
			const mockVideoElement = createMockVideoElement();
			const trim = 0.5;

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(trim, 0));

			// Set up texture with video element
			const mockTexture = {
				source: new pixi.VideoSource({ resource: mockVideoElement }),
				width: 1920,
				height: 1080
			};
			// @ts-expect-error - accessing private property for testing
			player.texture = mockTexture;

			// video.currentTime = 4.0, expected = playbackTime + trim = 3 + 0.5 = 3.5
			// drift = |4.0 - 0.5 - 3.0| = 0.5 seconds
			mockVideoElement.currentTime = 4.0;

			const drift = player.getCurrentDrift();

			// Drift should be 0.5 seconds
			expect(drift).toBe(0.5);
			// Should be a small decimal, not hundreds
			expect(drift).toBeLessThan(10);
		});

		it("accounts for speed when computing drift", () => {
			const mockEdit = createMockEdit(3); // 3 seconds
			const mockVideoElement = createMockVideoElement();

			// speed 2, trim 0.5: expected source time = 2 × (0.5 + 3) = 7.0
			const player = new VideoPlayer(mockEdit, createVideoClipConfig(0.5, 0, 2));

			const mockTexture = {
				source: new pixi.VideoSource({ resource: mockVideoElement }),
				width: 1920,
				height: 1080
			};
			// @ts-expect-error - accessing private property for testing
			player.texture = mockTexture;

			mockVideoElement.currentTime = 7.0;
			expect(player.getCurrentDrift()).toBe(0);

			mockVideoElement.currentTime = 7.4;
			expect(player.getCurrentDrift()).toBeCloseTo(0.4, 5);
		});

		it("handles zero drift correctly", () => {
			const mockEdit = createMockEdit(2); // 2 seconds
			const mockVideoElement = createMockVideoElement();
			const trim = 1.0;

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(trim, 0));

			const mockTexture = {
				source: new pixi.VideoSource({ resource: mockVideoElement }),
				width: 1920,
				height: 1080
			};
			// @ts-expect-error - accessing private property for testing
			player.texture = mockTexture;

			// video.currentTime = 3.0, expected = 2 + 1 = 3.0 (perfect sync)
			mockVideoElement.currentTime = 3.0;

			expect(player.getCurrentDrift()).toBe(0);
		});
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Speed Mapping Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("getSourceTime", () => {
	it("defaults to trim + playbackTime at speed 1", () => {
		const player = new VideoPlayer(createMockEdit(3), createVideoClipConfig(0.5, 0));
		expect(player.getSourceTime()).toBe(3.5);
	});

	it("maps sourceTime = speed × (trim + playbackTime), matching render output", () => {
		// playbackTime 4, trim 1, speed 0.5 → source time 0.5 × (1 + 4) = 2.5
		const slow = new VideoPlayer(createMockEdit(4), createVideoClipConfig(1, 0, 0.5));
		expect(slow.getSourceTime()).toBe(2.5);

		// playbackTime 2, trim 1, speed 2 → source time 2 × (1 + 2) = 6
		const fast = new AudioPlayer(createMockEdit(2), createAudioClipConfig(1, 0, 2));
		expect(fast.getSourceTime()).toBe(6);
	});

	it("freezes at source time 0 when speed is 0", () => {
		const player = new VideoPlayer(createMockEdit(5), createVideoClipConfig(2, 0, 0));
		expect(player.getSourceTime()).toBe(0);
	});

	it("exposes asset speed with default 1", () => {
		expect(new VideoPlayer(createMockEdit(0), createVideoClipConfig()).getAssetSpeed()).toBe(1);
		expect(new AudioPlayer(createMockEdit(0), createAudioClipConfig(0, 0, 1.5)).getAssetSpeed()).toBe(1.5);
	});
});

describe("getMaxLength", () => {
	function createVideoPlayerWithDuration(trim: number, speed?: number): VideoPlayer {
		const player = new VideoPlayer(createMockEdit(0), createVideoClipConfig(trim, 0, speed));
		const mockTexture = {
			source: new pixi.VideoSource({ resource: createMockVideoElement() }),
			width: 1920,
			height: 1080
		};
		// @ts-expect-error - accessing private property for testing
		player.texture = mockTexture;
		return player;
	}

	it("returns source duration minus trim at speed 1", () => {
		// mock video duration is 10s
		expect(createVideoPlayerWithDuration(0).getMaxLength()).toBe(10);
		expect(createVideoPlayerWithDuration(2).getMaxLength()).toBe(8);
	});

	it("scales max length by speed: duration/speed − trim", () => {
		expect(createVideoPlayerWithDuration(0, 2).getMaxLength()).toBe(5);
		expect(createVideoPlayerWithDuration(0, 0.5).getMaxLength()).toBe(20);
		expect(createVideoPlayerWithDuration(1, 2).getMaxLength()).toBe(4);
	});

	it("returns null when unbounded: media not loaded or speed 0", () => {
		const noMedia = new VideoPlayer(createMockEdit(0), createVideoClipConfig());
		expect(noMedia.getMaxLength()).toBeNull();
		expect(createVideoPlayerWithDuration(0, 0).getMaxLength()).toBeNull();
	});
});

function createAnimatedSpeedClipConfig(speed: Tween[], trim = 0): ResolvedClip {
	return {
		asset: { type: "video", src: "test.mp4", trim, speed } as VideoAsset,
		start: 0,
		length: 2
	} as ResolvedClip;
}

describe("animated speed", () => {
	it("starts the source at trim and advances by the integrated speed", () => {
		// 1× → 3× over the first second covers 2 s of source
		const player = new VideoPlayer(createMockEdit(1), createAnimatedSpeedClipConfig([{ from: 1, to: 3, start: 0, length: 1 }], 1));
		expect(player.getSourceTime()).toBeCloseTo(3, 3);
	});

	it("holds the last speed after the final tween", () => {
		const player = new VideoPlayer(createMockEdit(1.5), createAnimatedSpeedClipConfig([{ from: 1, to: 3, start: 0, length: 1 }]));
		expect(player.getSourceTime()).toBeCloseTo(3.5, 3);
		expect(player.getAssetSpeed()).toBeCloseTo(3, 5);
	});

	it("holds the first speed before the first tween", () => {
		const player = new VideoPlayer(createMockEdit(0.5), createAnimatedSpeedClipConfig([{ from: 2, to: 2, start: 1, length: 1 }]));
		expect(player.getSourceTime()).toBeCloseTo(1, 3);
	});

	it("bridges a gap between speed tweens linearly, whatever the next tween's interpolation", () => {
		const speed: Tween[] = [
			{ from: 1, to: 1, start: 0, length: 0.5 },
			{ from: 3, to: 3, start: 1, length: 1, interpolation: "constant" }
		];
		// 0.5 s at 1× then 0.5 s ramping 1× → 3×
		expect(new VideoPlayer(createMockEdit(1), createAnimatedSpeedClipConfig(speed)).getSourceTime()).toBeCloseTo(1.5, 2);
	});

	it("freezes at trim when the speed is 0", () => {
		const player = new VideoPlayer(createMockEdit(1), createAnimatedSpeedClipConfig([{ from: 0, to: 0, start: 0, length: 2 }], 4));
		expect(player.getSourceTime()).toBeCloseTo(4, 5);
	});

	it("leaves the resize limit unbounded once media is loaded", () => {
		const player = new VideoPlayer(createMockEdit(0), createAnimatedSpeedClipConfig([{ from: 1, to: 2, start: 0, length: 1 }]));
		// @ts-expect-error - accessing private property for testing
		player.texture = { source: new pixi.VideoSource({ resource: createMockVideoElement() }), width: 1920, height: 1080 };
		expect(player.getMaxLength()).toBeNull();
	});

	it("plays an empty speed array at 1× from trim", () => {
		const player = new VideoPlayer(createMockEdit(1), createAnimatedSpeedClipConfig([], 2));
		expect(player.getAssetSpeed()).toBe(1);
		expect(player.getSourceTime()).toBeCloseTo(3, 5);
	});

	it("keeps adjacent tweens separate: freeze then reverse", () => {
		const speed = [
			{ from: 0, to: 0, start: 0, length: 1 },
			{ from: -2, to: -2, start: 1, length: 1 }
		];
		expect(new VideoPlayer(createMockEdit(0.5), createAnimatedSpeedClipConfig(speed, 3)).getSourceTime()).toBeCloseTo(3, 3);
		expect(new VideoPlayer(createMockEdit(1.5), createAnimatedSpeedClipConfig(speed, 3)).getSourceTime()).toBeCloseTo(2, 1);
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// AudioPlayer Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("AudioPlayer", () => {
	it("does not queue seeks or volume updates while the Web Audio context is suspended, then resyncs when it runs", () => {
		const queuedSeeks: number[] = [];
		const queuedVolumes: number[] = [];
		const audio = {
			state: () => "loaded",
			seek: jest.fn((time?: number) => {
				if (typeof time === "number") queuedSeeks.push(time);
				return 0;
			}),
			play: jest.fn(),
			playing: () => false,
			volume: jest.fn((volume?: number) => {
				if (typeof volume === "number") queuedVolumes.push(volume);
				return 1;
			}),
			rate: jest.fn().mockReturnValue(1)
		};
		const player = new AudioPlayer(createMockEdit(1), createAudioClipConfig());
		const baseUpdate = jest.spyOn(Player.prototype, "update").mockImplementation(() => {});

		// @ts-expect-error - injecting the loaded Howl lets update exercise its real playback path.
		player.audioResource = audio;
		(howler.Howler.ctx as unknown as { state: string }).state = "suspended";
		player.update(0, 16);
		queuedVolumes.length = 0;
		jest.spyOn(player, "getVolume").mockReturnValue(0.5);
		player.update(0, 16);
		player.update(0, 16);
		expect(queuedSeeks).toEqual([]);
		expect(queuedVolumes).toEqual([]);
		expect(audio.play).toHaveBeenCalledTimes(1);

		(howler.Howler.ctx as unknown as { state: string }).state = "running";
		player.update(0, 16);
		expect(queuedSeeks).toEqual([1]);
		expect(queuedVolumes).toEqual([0.5]);
		expect(audio.play).toHaveBeenCalledTimes(1);
		baseUpdate.mockRestore();
	});

	it("seeks HTML5 audio while the Web Audio context is suspended", () => {
		const queuedSeeks: number[] = [];
		const audio = {
			state: () => "loaded",
			seek: jest.fn((time?: number) => {
				if (typeof time === "number") queuedSeeks.push(time);
				return 0;
			}),
			play: jest.fn(),
			playing: () => false,
			volume: jest.fn().mockReturnValue(1),
			rate: jest.fn().mockReturnValue(1)
		};
		const player = new AudioPlayer(createMockEdit(1), createAudioClipConfig());
		const baseUpdate = jest.spyOn(Player.prototype, "update").mockImplementation(() => {});

		// @ts-expect-error - injecting the loaded Howl lets update exercise its real playback path.
		player.audioResource = audio;
		(howler.Howler.ctx as unknown as { state: string }).state = "suspended";
		(howler.Howler as unknown as { usingWebAudio: boolean }).usingWebAudio = false;
		player.update(0, 16);

		expect(queuedSeeks).toEqual([1, 1]);
		(howler.Howler as unknown as { usingWebAudio: boolean }).usingWebAudio = true;
		baseUpdate.mockRestore();
	});

	describe("getPlaybackTime", () => {
		it("returns time in seconds", () => {
			const mockEdit = createMockEdit(4.5); // 4.5 seconds

			const player = new AudioPlayer(mockEdit, createAudioClipConfig(0, 0));

			expect(player.getPlaybackTime()).toBe(4.5);
		});

		it("accounts for clip start time", () => {
			const mockEdit = createMockEdit(6); // 6 seconds

			const player = new AudioPlayer(mockEdit, createAudioClipConfig(0, 1));

			// 6 - 1 = 5 seconds relative to clip start
			expect(player.getPlaybackTime()).toBe(5);
		});
	});
});

describe("getStartTrim", () => {
	it("keeps the frame under the new start at a constant speed", () => {
		// At 2×, a 1 s start trim moves the source in-point 2 s: trim is scaled by speed
		const before = new VideoPlayer(createMockEdit(1), createVideoClipConfig(0.5, 0, 2));
		const result = before.getStartTrim(1);
		expect(result).toEqual({ delta: 1, trim: 1.5 });

		const after = new VideoPlayer(createMockEdit(1), createVideoClipConfig(result?.trim, 1, 2));
		expect(after.getSourceTime()).toBeCloseTo(before.getSourceTime());
		expect(new AudioPlayer(createMockEdit(0), createAudioClipConfig(0)).getStartTrim(1)).toEqual({ delta: 1, trim: 1 });
	});

	it("keeps the frame under the new start through a speed curve", () => {
		const before = new VideoPlayer(createMockEdit(1), createAnimatedSpeedClipConfig([{ from: 1, to: 3, start: 0, length: 2 }], 1));
		expect(before.getStartTrim(1)?.trim).toBeCloseTo(before.getSourceTime(), 3);
	});

	it("stops the start where the trim reaches 0", () => {
		expect(new VideoPlayer(createMockEdit(0), createVideoClipConfig(0.5)).getStartTrim(-1)).toEqual({ delta: -0.5, trim: 0 });
		// The curve holds 2× before the clip, so 1 s of source covers 0.5 s of timeline
		const animated = new VideoPlayer(createMockEdit(0), createAnimatedSpeedClipConfig([{ from: 2, to: 2, start: 0, length: 2 }], 1));
		expect(animated.getStartTrim(-1)).toEqual({ delta: -0.5, trim: 0 });
	});

	it("trims video lumas and leaves image lumas without an in-point", () => {
		expect(new LumaPlayer(createMockEdit(0), createLumaClipConfig()).getStartTrim(1)).toEqual({ delta: 1, trim: 1 });
		const imageLuma = { asset: { type: "luma", src: "luma.png" }, start: 0, length: 10 } as ResolvedClip;
		expect(new LumaPlayer(createMockEdit(0), imageLuma).getStartTrim(1)).toBeNull();
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// LumaPlayer Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("LumaPlayer", () => {
	describe("getPlaybackTime", () => {
		it("returns time in seconds", () => {
			const mockEdit = createMockEdit(6); // 6 seconds

			const player = new LumaPlayer(mockEdit, createLumaClipConfig(0));

			expect(player.getPlaybackTime()).toBe(6);
		});
	});

	it("plays a video matte from its trim", () => {
		const player = new LumaPlayer(createMockEdit(3), { asset: { type: "luma", src: "luma.mp4", trim: 2 }, start: 0, length: 10 } as ResolvedClip);
		const video = createMockVideoElement();
		// @ts-expect-error - accessing private property for testing
		player.texture = { source: new pixi.VideoSource({ resource: video }) };
		// The base update needs a loaded scene; only the matte's seek is under test
		const baseUpdate = jest.spyOn(Player.prototype, "update").mockImplementation(() => {});

		player.update(0, 0);
		baseUpdate.mockRestore();

		expect(video.currentTime).toBe(5);
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// CaptionPlayer Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("CaptionPlayer", () => {
	describe("getPlaybackTime", () => {
		it("returns time in seconds", () => {
			const mockEdit = createMockEdit(7.5); // 7.5 seconds

			const player = new CaptionPlayer(mockEdit, createCaptionClipConfig(0));

			expect(player.getPlaybackTime()).toBe(7.5);
		});
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Regression Guard Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("Regression guards", () => {
	describe("time unit consistency across all players", () => {
		it("all players return getPlaybackTime in seconds for same edit.playbackTime", () => {
			const mockEdit = createMockEdit(5); // 5 seconds

			const videoPlayer = new VideoPlayer(mockEdit, createVideoClipConfig(0, 0));
			const audioPlayer = new AudioPlayer(mockEdit, createAudioClipConfig(0, 0));
			const lumaPlayer = new LumaPlayer(mockEdit, createLumaClipConfig(0));
			const captionPlayer = new CaptionPlayer(mockEdit, createCaptionClipConfig(0));

			// All should return 5 seconds
			expect(videoPlayer.getPlaybackTime()).toBe(5);
			expect(audioPlayer.getPlaybackTime()).toBe(5);
			expect(lumaPlayer.getPlaybackTime()).toBe(5);
			expect(captionPlayer.getPlaybackTime()).toBe(5);
		});

		it("verifies values are small decimals (seconds)", () => {
			// Use 8 seconds - within the 10s clip length
			const mockEdit = createMockEdit(8);

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(0, 0));
			const playbackTime = player.getPlaybackTime();

			// Should be exactly 8 seconds
			expect(playbackTime).toBe(8);
			// Should be a small value, not hundreds or thousands
			expect(playbackTime).toBeLessThan(100);
		});
	});

	describe("drift calculation unit consistency", () => {
		it("getCurrentDrift returns small values (seconds)", () => {
			const mockEdit = createMockEdit(5);
			const mockVideoElement = createMockVideoElement();

			const player = new VideoPlayer(mockEdit, createVideoClipConfig(0, 0));

			const mockTexture = {
				source: new pixi.VideoSource({ resource: mockVideoElement }),
				width: 1920,
				height: 1080
			};
			// @ts-expect-error - accessing private property for testing
			player.texture = mockTexture;

			// Set video 0.3 seconds ahead
			mockVideoElement.currentTime = 5.3;

			const drift = player.getCurrentDrift();

			// Drift in seconds: 0.3
			expect(drift).toBeCloseTo(0.3, 1);
			// Should be a small value
			expect(drift).not.toBeGreaterThan(10);
		});
	});
});
