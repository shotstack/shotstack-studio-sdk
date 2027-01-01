/**
 * @jest-environment jsdom
 */
/* eslint-disable max-classes-per-file, @typescript-eslint/lines-between-class-members, no-underscore-dangle */

const mockCreatePlaceholderGraphic = jest.fn((width: number, height: number) => ({
	__placeholder: true,
	width,
	height,
	destroy: jest.fn()
}));

jest.mock("@canvas/players/placeholder-graphic", () => ({
	createPlaceholderGraphic: mockCreatePlaceholderGraphic
}));

jest.mock("mediabunny", () => ({
	Input: jest.fn(() => ({ getPrimaryVideoTrack: async () => ({ canDecode: async () => true }), dispose: jest.fn() })),
	UrlSource: jest.fn(),
	CanvasSink: jest.fn(() => ({ getCanvas: async () => ({ canvas: { width: 1280, height: 720 } }) })),
	MP4: {},
	WEBM: {}
}));

jest.mock("@canvas/players/generation/pending-overlay", () => ({
	AiPendingOverlay: jest.fn().mockImplementation(() => ({
		getContainer: jest.fn(() => ({ destroy: jest.fn() })),
		dispose: jest.fn()
	}))
}));

jest.mock("pixi-filters", () => ({}));

jest.mock("pixi.js", () => {
	class MockPoint {
		public x: number;
		public y: number;
		public set = jest.fn((x = 0, y = x) => {
			this.x = x;
			this.y = y;
		});
		public copyFrom = jest.fn(({ x = 0, y = 0 }: { x?: number; y?: number }) => {
			this.x = x;
			this.y = y;
		});

		constructor(x = 0, y = 0) {
			this.x = x;
			this.y = y;
		}
	}

	class MockContainer {
		public children: unknown[] = [];
		public sortableChildren = false;
		public eventMode: string | null = null;
		public cursor: string | null = null;
		public rotation = 0;
		public angle = 0;
		public alpha = 1;
		public visible = true;
		public zIndex = 0;
		public mask: unknown = null;
		public destroyed = false;
		public position = new MockPoint();
		public scale = new MockPoint(1, 1);
		public pivot = new MockPoint();
		public skew = { set: jest.fn() };
		public on = jest.fn();

		public addChild = jest.fn((child: unknown) => {
			this.children.push(child);
			return child;
		});

		public removeChild = jest.fn((child: unknown) => {
			this.children = this.children.filter(existing => existing !== child);
			return child;
		});

		public destroy = jest.fn(() => {
			this.destroyed = true;
		});
	}

	class MockGraphics extends MockContainer {
		public clear = jest.fn().mockReturnThis();
		public rect = jest.fn().mockReturnThis();
		public fill = jest.fn().mockReturnThis();
		public moveTo = jest.fn().mockReturnThis();
		public lineTo = jest.fn().mockReturnThis();
		public stroke = jest.fn().mockReturnThis();
		public roundRect = jest.fn().mockReturnThis();
	}

	class MockSprite extends MockContainer {
		public texture: { width?: number; height?: number };
		public width: number;
		public height: number;
		public anchor = { set: jest.fn() };

		constructor(texture: { width?: number; height?: number }) {
			super();
			this.texture = texture;
			this.width = texture?.width ?? 0;
			this.height = texture?.height ?? 0;
		}
	}

	class MockTexture {
		public source: unknown;
		public width: number;
		public height: number;
		public destroyed = false;

		constructor({
			source,
			frame,
			width = 0,
			height = 0
		}: { source?: { width?: number; height?: number }; frame?: { width?: number; height?: number }; width?: number; height?: number } = {}) {
			this.source = source;
			this.width = width || frame?.width || source?.width || 0;
			this.height = height || frame?.height || source?.height || 0;
		}

		public destroy = jest.fn(() => {
			this.destroyed = true;
		});
	}

	class MockRectangle {
		constructor(
			public x: number,
			public y: number,
			public width: number,
			public height: number
		) {}
	}

	class MockImageSource {}

	class MockVideoSource {
		public resource: unknown;
		public alphaMode = "premultiply-alpha-on-upload";

		constructor({ resource }: { resource: unknown }) {
			this.resource = resource;
		}

		public load = jest.fn().mockResolvedValue(undefined);
	}

	return {
		// eslint-disable-next-line global-require, @typescript-eslint/no-require-imports
		...require("./helpers/pixi-mock-filters").pixiFilterStubs,
		Container: MockContainer,
		Graphics: MockGraphics,
		Sprite: MockSprite,
		Texture: MockTexture,
		Rectangle: MockRectangle,
		TextureSource: { from: (resource: unknown) => ({ resource, update: jest.fn() }) },
		ImageSource: MockImageSource,
		VideoSource: MockVideoSource,
		Assets: { setPreferences: jest.fn(), cache: { has: jest.fn().mockReturnValue(false) } }
	};
});

// Import after mocks are set up.
// eslint-disable-next-line import/first
import { ImagePlayer } from "@canvas/players/image-player";
// eslint-disable-next-line import/first
import { AssetLoader } from "@loaders/asset-loader";
// eslint-disable-next-line import/first
import { ImageToVideoPlayer } from "@canvas/players/image-to-video-player";
// eslint-disable-next-line import/first
import { VideoPlayer } from "@canvas/players/video-player";
// eslint-disable-next-line import/first
import { AudioPlayer } from "@canvas/players/audio-player";
// eslint-disable-next-line import/first
import { Edit } from "@core/edit-session";
// eslint-disable-next-line import/first
import { EditEvent } from "@core/events/edit-events";
// eslint-disable-next-line import/first
import { sec } from "@core/timing/types";
// eslint-disable-next-line import/first
import { EditSchema, type AudioAsset, type EditConfig, type ResolvedClip, type VideoAsset } from "@schemas";
// eslint-disable-next-line import/first
import { Howl } from "howler";
// eslint-disable-next-line import/first
import * as pixi from "pixi.js";

function createEdit() {
	return {
		size: { width: 1080, height: 1920 },
		playbackTime: 0,
		isPlaying: false,
		getResolvedEdit: jest.fn(),
		assetLoader: {
			load: jest.fn(),
			loadVideoUnique: jest.fn(),
			rejectAsset: jest.fn()
		}
	};
}

function createImageClip(): ResolvedClip {
	return {
		asset: {
			type: "image",
			src: "https://example.com/missing.png"
		},
		start: 0,
		length: 5,
		width: 400,
		height: 300
	} as ResolvedClip;
}

function createVideoClip(): ResolvedClip {
	return {
		asset: {
			type: "video",
			src: "https://example.com/video.mp4"
		},
		start: 0,
		length: 5
	} as ResolvedClip;
}

function createVideoTexture(width: number, height: number) {
	const resource = {
		volume: 1,
		currentTime: 0,
		pause: jest.fn(),
		play: jest.fn().mockResolvedValue(undefined),
		load: jest.fn(),
		src: ""
	};

	return new pixi.Texture({
		source: new pixi.VideoSource({ resource: resource as unknown as HTMLVideoElement }),
		width,
		height
	} as ConstructorParameters<typeof pixi.Texture>[0]);
}

const volumeTestVideo = { type: "video", src: "https://example.com/video.mp4" } as const;

function createVolumeEdit(asset: Pick<VideoAsset | AudioAsset, "type" | "src">): EditConfig {
	return EditSchema.parse({
		timeline: { tracks: [{ clips: [{ asset: { ...asset, volume: "{{V}}" }, start: 0, length: 5 }] }] },
		output: { format: "mp4", size: { width: 640, height: 360 } }
	}) as EditConfig;
}

function mockVideoLoad(edit: Edit) {
	const video = document.createElement("video");
	Object.defineProperties(video, {
		readyState: { value: 4 },
		pause: { value: jest.fn() },
		load: { value: jest.fn() }
	});
	jest.spyOn(edit.assetLoader, "loadVideoUnique").mockResolvedValueOnce(new pixi.Texture({ source: new pixi.VideoSource({ resource: video }) }));
	return video;
}

describe("media player fallbacks", () => {
	it("loadVideoUnique rejects when the video element never fires loadedmetadata", async () => {
		jest.useFakeTimers();
		const loader = new AssetLoader();
		const url = "stalled.mp4";
		const video = document.createElement("video");
		const load = jest.fn();
		Object.defineProperty(video, "load", { value: load });
		const removeEventListener = jest.spyOn(video, "removeEventListener");
		const createElement = jest.spyOn(document, "createElement").mockReturnValue(video);
		try {
			const loading = loader.loadVideoUnique(url, { src: url });
			await jest.advanceTimersByTimeAsync(30_000);

			await expect(loading).resolves.toBeNull();
			expect(loader.loadTracker.registry[url]).toEqual({ progress: 1, status: "failed" });
			expect(video.getAttribute("src")).toBe("");
			expect(load).toHaveBeenCalled();
			expect(removeEventListener).toHaveBeenCalledWith("loadedmetadata", expect.any(Function));
		} finally {
			createElement.mockRestore();
		}
	});

	it("continues video loading after a stalled event", async () => {
		const loader = new AssetLoader();
		const video = document.createElement("video");
		const createElement = jest.spyOn(document, "createElement").mockReturnValue(video);
		try {
			const loading = loader.loadVideoUnique("slow.mp4", { src: "slow.mp4" });
			video.dispatchEvent(new Event("stalled"));
			video.dispatchEvent(new Event("loadedmetadata"));

			await expect(loading).resolves.not.toBeNull();
		} finally {
			createElement.mockRestore();
		}
	});

	it("uses a fallback when the loadeddata wait times out", async () => {
		jest.useFakeTimers();
		const edit = createEdit();
		const video = document.createElement("video");
		Object.defineProperties(video, {
			readyState: { value: 1 },
			currentTime: { value: 0, writable: true },
			seeking: { value: false },
			play: { value: jest.fn().mockResolvedValue(undefined) },
			pause: { value: jest.fn() }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }), width: 1280, height: 720 } as ConstructorParameters<
			typeof pixi.Texture
		>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const player = new VideoPlayer(edit as never, createVideoClip());
		const loading = player.load();

		await Promise.resolve();
		await jest.advanceTimersByTimeAsync(30_000);

		await expect(loading).resolves.toBeUndefined();
		expect((player.getContentContainer().children[0] as { __placeholder?: boolean }).__placeholder).toBe(true);
	});

	it("uses a fallback when video decoding errors", async () => {
		const edit = createEdit();
		const video = document.createElement("video");
		Object.defineProperties(video, {
			readyState: { value: 1 },
			currentTime: { value: 0, writable: true },
			seeking: { value: false },
			play: { value: jest.fn().mockResolvedValue(undefined) },
			pause: { value: jest.fn() }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }), width: 1280, height: 720 } as ConstructorParameters<
			typeof pixi.Texture
		>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const player = new VideoPlayer(edit as never, createVideoClip());
		const loading = player.load();

		await new Promise<void>(resolve => {
			setTimeout(resolve, 0);
		});
		video.dispatchEvent(new Event("error"));

		await expect(loading).resolves.toBeUndefined();
		expect((player.getContentContainer().children[0] as { __placeholder?: boolean }).__placeholder).toBe(true);
	});

	it("mutes zero-volume clips even when the browser ignores volume writes", async () => {
		const edit = createEdit();
		const video = document.createElement("video");
		const setVolume = jest.fn();
		const play = jest.fn(() => Promise.resolve(video.muted));
		Object.defineProperties(video, {
			readyState: { value: 4 },
			volume: { get: () => 1, set: setVolume },
			play: { value: play }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }) });
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const asset = { type: "video" as const, src: "https://example.com/video.mp4", volume: 0 };
		const player = new VideoPlayer(edit as never, { ...createVideoClip(), asset });
		await player.load();

		expect(edit.assetLoader.loadVideoUnique).toHaveBeenCalledWith(expect.any(String), {
			src: expect.any(String),
			data: { autoPlay: false, muted: true }
		});
		expect(video.muted).toBe(true);
		edit.isPlaying = true;
		player.update(0, 16);
		expect(play).toHaveBeenCalledTimes(1);
		await expect(play.mock.results[0].value).resolves.toBe(true);
		expect(setVolume).not.toHaveBeenCalled();

		asset.volume = 0.35;
		player.reconfigureAfterRestore();
		player.update(0, 16);
		expect(video.muted).toBe(false);
		expect(setVolume).toHaveBeenLastCalledWith(0.35);
	});

	it("previews unresolved video volume at 1 after load and undo", async () => {
		const edit = new Edit(createVolumeEdit(volumeTestVideo));
		mockVideoLoad(edit);
		try {
			await edit.load();
			const [[player]] = edit.getTracks() as VideoPlayer[][];
			expect(player.getVolume()).toBe(1);
			expect(await edit.updateClip(0, 0, { asset: { ...volumeTestVideo, volume: 0.25 } })).toMatchObject({ status: "success" });
			expect(player.getVolume()).toBe(0.25);
			expect(await edit.undo()).toMatchObject({ status: "success" });
			expect(player.getVolume()).toBe(1);
			const saved = edit.getEdit();
			expect(saved.timeline.tracks[0].clips[0].asset).toHaveProperty("volume", "{{V}}");
			expect(JSON.parse(JSON.stringify(saved)).timeline.tracks[0].clips[0].asset.volume).toBe("{{V}}");
		} finally {
			edit.dispose();
		}
	});

	it("mutes a video when its volume merge field gains a zero default", async () => {
		const config = createVolumeEdit(volumeTestVideo);
		const edit = new Edit(config);
		mockVideoLoad(edit);
		try {
			await edit.load();
			const video = mockVideoLoad(edit);
			await edit.loadEdit({ ...config, merge: [{ find: "V", replace: 0 }] });
			expect(video.muted).toBe(true);
		} finally {
			edit.dispose();
		}
	});

	it("interpolates a keyframe ramp that replaces an unresolved video volume", async () => {
		const edit = new Edit(createVolumeEdit(volumeTestVideo));
		mockVideoLoad(edit);
		try {
			await edit.load();
			const [[player]] = edit.getTracks() as VideoPlayer[][];
			const volume = [{ from: 0, to: 1, start: 0, length: 4, interpolation: "linear" as const }];
			expect(await edit.updateClip(0, 0, { asset: { ...volumeTestVideo, volume } })).toMatchObject({ status: "success" });
			edit.playbackTime = sec(1);
			expect(player.getVolume()).toBe(0.25);
		} finally {
			edit.dispose();
		}
	});

	it("loads plain audio with an unresolved volume without a clip warning", async () => {
		const src = "https://example.com/audio.wav";
		const edit = new Edit(createVolumeEdit({ type: "audio", src }));
		jest.spyOn(edit.assetLoader, "load").mockResolvedValueOnce(new Howl({ src, preload: false }));
		const loadFailed = jest.fn();
		edit.getInternalEvents().on(EditEvent.ClipLoadFailed, loadFailed);
		try {
			await edit.load();
			expect(loadFailed).not.toHaveBeenCalled();
			const [[player]] = edit.getTracks() as AudioPlayer[][];
			expect(player.getVolume()).toBe(1);
		} finally {
			edit.dispose();
		}
	});

	it.each([1, 1.5])("prepares trimmed frames before display and after rewind at speed %s", async speed => {
		const edit = createEdit();
		edit.playbackTime = 12.47;
		const video = document.createElement("video");
		let currentTime = 0;
		let seeking = false;
		const seek = jest.fn((value: number) => {
			currentTime = value;
			seeking = true;
		});
		const play = jest.fn().mockResolvedValue(undefined);
		Object.defineProperties(video, {
			currentTime: { get: () => currentTime, set: seek },
			seeking: { get: () => seeking },
			readyState: { value: 4 },
			play: { value: play },
			pause: { value: jest.fn() }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }), width: 1280, height: 720 } as ConstructorParameters<
			typeof pixi.Texture
		>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const clip = {
			...createVideoClip(),
			start: 4.65,
			asset: { type: "video", src: "https://example.com/video.mp4", trim: 0.75, speed }
		} as ResolvedClip;
		const player = new VideoPlayer(edit as never, clip);
		const loading = player.load();
		await new Promise<void>(resolve => {
			setTimeout(resolve, 0);
		});
		expect(currentTime).toBe(5.75 * speed);
		expect(player.getContentContainer().children).toHaveLength(0);
		edit.playbackTime = 5;
		edit.isPlaying = true;
		player.update(0, 16);
		expect(play).not.toHaveBeenCalled();
		seeking = false;
		video.dispatchEvent(new Event("seeked"));
		await loading;
		expect(player.getContentContainer().children).toHaveLength(1);

		edit.playbackTime = 0.63;
		player.update(0, 16);
		expect(currentTime).toBe(0.75 * speed);
		seeking = false;
		video.dispatchEvent(new Event("seeked"));
		seek.mockClear();
		player.update(0, 16);
		edit.playbackTime = 4.6658;
		player.update(0, 16);
		expect(play).toHaveBeenCalledTimes(1);
		expect(seek).not.toHaveBeenCalled();
		edit.isPlaying = false;
		currentTime = player.getSourceTime();
		player.update(0, 101);
		expect(seek).not.toHaveBeenCalled();
	});

	let warnSpy: jest.SpyInstance;

	beforeEach(() => {
		jest.clearAllMocks();
		warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		jest.useRealTimers();
		warnSpy.mockRestore();
	});

	it.each(["dispose", "abort", "emptied", "error"])("settles an initial video seek on %s", async outcome => {
		const edit = createEdit();
		const video = document.createElement("video");
		Object.defineProperties(video, {
			readyState: { value: 4 },
			seeking: { value: true },
			pause: { value: jest.fn() },
			load: { value: () => video.dispatchEvent(new Event("emptied")) }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }), width: 1280, height: 720 } as ConstructorParameters<
			typeof pixi.Texture
		>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const player = new VideoPlayer(
			edit as never,
			{
				...createVideoClip(),
				asset: { type: "video", src: "https://example.com/video.mp4", trim: 1 }
			} as ResolvedClip
		);
		const loading = player.load();
		await new Promise<void>(resolve => {
			setTimeout(resolve, 0);
		});
		expect(video.currentTime).toBe(1);
		if (outcome === "dispose") player.dispose();
		else video.dispatchEvent(new Event(outcome));
		const settled = await Promise.race([
			loading.then(() => true),
			new Promise<boolean>(resolve => {
				setTimeout(() => resolve(false), 20);
			})
		]);
		expect(settled).toBe(true);
		expect(player.getContentContainer().children).toHaveLength(outcome === "error" ? 1 : 0);
		expect(mockCreatePlaceholderGraphic).toHaveBeenCalledTimes(outcome === "error" ? 1 : 0);
		video.dispatchEvent(new Event("seeked"));
		expect(player.getContentContainer().children).toHaveLength(outcome === "error" ? 1 : 0);
	});

	// iOS stops at metadata and decodes a first frame only once playback starts.
	it.each([
		["decodes on play", "decode"],
		["refuses play", "refuse"],
		["interrupts play with the pause", "interrupt"]
	])("loads a video that waits for playback to decode when the browser %s", async (_, browser) => {
		const edit = createEdit();
		const video = document.createElement("video");
		let readyState = 1;
		let mutedDuringPlay: boolean | undefined;
		const play = jest.fn(() => {
			mutedDuringPlay = video.muted;
			if (browser === "refuse") return Promise.reject(new DOMException("", "NotAllowedError"));
			return new Promise<void>((resolve, reject) => {
				setTimeout(() => {
					readyState = 2;
					video.dispatchEvent(new Event("loadeddata"));
					if (browser === "interrupt") reject(new DOMException("", "AbortError"));
					else resolve();
				}, 0);
			});
		});
		const pause = jest.fn();
		Object.defineProperties(video, {
			readyState: { get: () => readyState },
			currentTime: { value: 0, writable: true },
			seeking: { value: false },
			play: { value: play },
			pause: { value: pause }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }), width: 1280, height: 720 } as ConstructorParameters<
			typeof pixi.Texture
		>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const player = new VideoPlayer(edit as never, createVideoClip());

		const loaded = await Promise.race([
			player.load().then(() => true),
			new Promise<boolean>(resolve => {
				setTimeout(() => resolve(false), 20);
			})
		]);

		expect(loaded).toBe(true);
		expect(mutedDuringPlay).toBe(true);
		expect(video.muted).toBe(false);
		expect(pause).toHaveBeenCalledTimes(1);
		expect(player.getContentContainer().children).toHaveLength(1);
	});

	// Regression suites mock the asset loader module with a factory that holds only the class.
	it("decodes a first frame on play when the asset loader module is mocked", async () => {
		let isolated!: { VideoPlayer: typeof VideoPlayer; pixi: typeof pixi };
		jest.isolateModules(() => {
			jest.doMock("@loaders/asset-loader", () => ({ AssetLoader: jest.fn() }));
			// eslint-disable-next-line global-require, @typescript-eslint/no-require-imports
			isolated = { VideoPlayer: require("@canvas/players/video-player").VideoPlayer, pixi: require("pixi.js") };
		});
		jest.dontMock("@loaders/asset-loader");
		const edit = createEdit();
		const video = document.createElement("video");
		let readyState = 1;
		const play = () =>
			new Promise<void>(resolve => {
				setTimeout(() => {
					readyState = 2;
					video.dispatchEvent(new Event("loadeddata"));
					resolve();
				}, 5);
			});
		Object.defineProperties(video, {
			readyState: { get: () => readyState },
			currentTime: { value: 0, writable: true },
			seeking: { value: false },
			play: { value: play },
			pause: { value: jest.fn() }
		});
		const texture = new isolated.pixi.Texture({
			source: new isolated.pixi.VideoSource({ resource: video }),
			width: 1280,
			height: 720
		} as ConstructorParameters<typeof pixi.Texture>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);

		await new isolated.VideoPlayer(edit as never, createVideoClip()).load();

		expect(mockCreatePlaceholderGraphic).not.toHaveBeenCalled();
	});

	// 101 ms lets the tick's scrub sync start the seek; 16 ms leaves it to the capture.
	it.each([101, 16])("holds a still capture until the video lands on the playhead (tick %i ms)", async elapsed => {
		const edit = createEdit();
		const video = document.createElement("video");
		let currentTime = 0;
		let seeking = false;
		Object.defineProperties(video, {
			currentTime: {
				get: () => currentTime,
				set: (value: number) => {
					currentTime = value;
					seeking = true;
				}
			},
			seeking: { get: () => seeking },
			readyState: { value: 4 },
			pause: { value: jest.fn() }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }), width: 1280, height: 720 } as ConstructorParameters<
			typeof pixi.Texture
		>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const player = new VideoPlayer(edit as never, createVideoClip());
		await player.load();

		edit.playbackTime = 4.25;
		player.update(0, elapsed);
		let prepared = false;
		const preparing = player.prepareStaticRender().then(() => {
			prepared = true;
		});
		await new Promise<void>(resolve => {
			setTimeout(resolve, 0);
		});
		expect(currentTime).toBe(4.25);
		expect(prepared).toBe(false);

		seeking = false;
		video.dispatchEvent(new Event("seeked"));
		await preparing;
		expect(prepared).toBe(true);
	});

	it("uses display dimensions for a failed image placeholder", async () => {
		const edit = createEdit();
		edit.assetLoader.load.mockResolvedValueOnce(null);

		const player = new ImagePlayer(edit as never, createImageClip());

		await player.load();

		expect(mockCreatePlaceholderGraphic).toHaveBeenCalledWith(400, 300);
		expect(edit.assetLoader.rejectAsset).not.toHaveBeenCalled();
		expect(player.getSize()).toEqual({ width: 400, height: 300 });
		expect(player.getContentSize()).toEqual({ width: 400, height: 300 });
		expect(Number.isFinite(player.getScale())).toBe(true);
		expect(player.getContentContainer().children).toHaveLength(1);
		expect((player.getContentContainer().children[0] as { __placeholder?: boolean }).__placeholder).toBe(true);
	});

	it.each([
		["static", 0.3],
		["keyframed", [{ from: 1, to: 0.3, start: 0, length: 0.5 }]]
	])("applies a %s scale once to a clip with width and height", async (_, scale) => {
		const edit = createEdit();
		edit.playbackTime = 1.5;
		edit.assetLoader.load.mockResolvedValueOnce(new pixi.Texture({ source: new pixi.ImageSource({}), width: 1920, height: 1080 } as never));
		const player = new ImagePlayer(edit as never, { ...createImageClip(), width: 1080, height: 1080, length: 2, scale } as ResolvedClip);
		await player.load();

		player.applyPlayheadState();

		expect(player.getContainer().scale.x * player.getContentContainer().scale.x).toBeCloseTo(0.3);
	});

	it("replaces a failed video placeholder after a successful reload", async () => {
		const edit = createEdit();
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(createVideoTexture(1280, 720));

		const player = new VideoPlayer(edit as never, createVideoClip());

		await player.load();

		expect(mockCreatePlaceholderGraphic).toHaveBeenCalledWith(1080, 1920);
		expect(player.getContentContainer().children).toHaveLength(1);
		expect((player.getContentContainer().children[0] as { __placeholder?: boolean }).__placeholder).toBe(true);
		expect(player.getSize()).toEqual({ width: 1080, height: 1920 });

		await player.reloadAsset();

		expect(player.getContentContainer().children).toHaveLength(1);
		expect((player.getContentContainer().children[0] as { __placeholder?: boolean }).__placeholder).not.toBe(true);
		expect(player.getSize()).toEqual({ width: 1280, height: 720 });
		expect(Number.isFinite(player.getScale())).toBe(true);
	});

	it("shows a clip's new file, and lets the clip go, though an export was drawing it", async () => {
		const edit = createEdit();
		const [before, after] = [createVideoTexture(1280, 720), createVideoTexture(640, 360)];
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
		const player = new VideoPlayer(edit as never, createVideoClip());
		await player.load();
		const shown = () => (player.getContentContainer().children[0] as pixi.Sprite).texture;
		const { VideoFrameProcessor } = await import("@core/export/video-frame-processor");
		const processor = new VideoFrameProcessor();
		const drawFrame = async () => {
			await processor.initialize([player]);
			await processor.replaceVideoTexture(player as never);
		};
		await drawFrame();
		expect(shown()).not.toBe(before);

		await player.reloadAsset();
		processor.restore();

		expect([player.loadError, before.destroyed, after.destroyed]).toEqual([null, true, false]);
		expect(shown()).toBe(after);

		await drawFrame();
		player.dispose();
		processor.restore();

		expect(after.destroyed).toBe(true);
	});

	it("seeks animated-speed clips instead of setting playback rates the browser rejects", async () => {
		const edit = createEdit();
		const video = document.createElement("video");
		let currentTime = 0;
		const rates: number[] = [];
		Object.defineProperties(video, {
			currentTime: {
				get: () => currentTime,
				set: (value: number) => {
					currentTime = value;
				}
			},
			seeking: { get: () => false },
			readyState: { value: 4 },
			playbackRate: {
				get: () => rates.at(-1) ?? 1,
				set: (value: number) => {
					rates.push(value);
				}
			},
			play: { value: jest.fn().mockResolvedValue(undefined) },
			pause: { value: jest.fn() }
		});
		const texture = new pixi.Texture({ source: new pixi.VideoSource({ resource: video }), width: 1280, height: 720 } as ConstructorParameters<
			typeof pixi.Texture
		>[0]);
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(texture);
		const clip = {
			...createVideoClip(),
			asset: {
				type: "video",
				src: "https://example.com/video.mp4",
				trim: 3,
				speed: [
					{ from: 0, to: 0, start: 0, length: 1 },
					{ from: -2, to: -2, start: 1, length: 1 }
				]
			}
		} as ResolvedClip;
		const player = new VideoPlayer(edit as never, clip);
		await player.load();

		edit.isPlaying = true;
		[0.5, 1.5].forEach(time => {
			edit.playbackTime = time;
			player.update(0, 101);
			expect(currentTime).toBeCloseTo(player.getSourceTime(), 5);
		});
		expect(rates.every(rate => rate >= 0.0625 && rate <= 16)).toBe(true);
	});
});

describe("player disposal during load", () => {
	let warnSpy: jest.SpyInstance;

	beforeEach(() => {
		jest.clearAllMocks();
		warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	it("does not subscribe to generation events when disposed mid-load", async () => {
		const on = jest.fn();
		const edit = Object.assign(createEdit(), {
			getInternalEvents: () => ({ on, off: jest.fn() }),
			getClipGenerationState: jest.fn(() => undefined)
		});

		let releaseTexture: (() => void) | undefined;
		edit.assetLoader.load.mockImplementation(
			() =>
				new Promise(resolve => {
					releaseTexture = () => resolve(null);
				})
		);

		const clip = { asset: { type: "image-to-video", src: "https://example.com/in.jpg" }, start: 0, length: 5 } as ResolvedClip;
		const player = new ImageToVideoPlayer(edit as never, clip);
		player.clipId = "clip-1";

		const loading = player.load();
		// load() awaits super.load() before it reaches the texture fetch
		await new Promise<void>(resolve => {
			setTimeout(resolve, 0);
		});
		expect(releaseTexture).toBeDefined();

		player.dispose();
		releaseTexture?.();
		await loading;

		expect(on).not.toHaveBeenCalled();
	});
});

describe("media player source URLs", () => {
	// Presigned S3-style URL: any appended query parameter invalidates the signature
	const signedSrc = "https://bucket.s3.amazonaws.com/media.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc123";

	let warnSpy: jest.SpyInstance;

	beforeEach(() => {
		warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	function createClip(type: string): ResolvedClip {
		return { asset: { type, src: signedSrc }, start: 0, length: 5 } as ResolvedClip;
	}

	it("passes the image src to the loader unchanged", async () => {
		const edit = createEdit();
		edit.assetLoader.load.mockResolvedValueOnce(null);

		const player = new ImagePlayer(edit as never, createClip("image"));
		await player.load();

		expect(edit.assetLoader.load).toHaveBeenCalledWith(signedSrc, { src: signedSrc, crossorigin: "anonymous", data: {} }, player);
	});

	it("passes the video src to the loader unchanged", async () => {
		const edit = createEdit();
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(null);

		await new VideoPlayer(edit as never, createClip("video")).load();

		expect(edit.assetLoader.loadVideoUnique).toHaveBeenCalledWith(signedSrc, { src: signedSrc, data: { autoPlay: false, muted: false } });
	});

	it("passes the image-to-video src to the loader unchanged", async () => {
		const edit = createEdit();
		edit.assetLoader.load.mockResolvedValueOnce(null);

		const player = new ImageToVideoPlayer(edit as never, createClip("image-to-video"));
		await player.load();

		expect(edit.assetLoader.load).toHaveBeenCalledWith(signedSrc, { src: signedSrc, crossorigin: "anonymous", data: {} }, player);
	});

	// Query-less URLs get a cache-busting parameter so a response cached
	// without CORS headers (plain <img> on the host page) is never reused
	const plainSrc = "https://bucket.s3.amazonaws.com/media.mp4";
	const bustedSrc = `${plainSrc}?x-cors=1`;

	it("cache-busts a query-less image src", async () => {
		const edit = createEdit();
		edit.assetLoader.load.mockResolvedValueOnce(null);

		const player = new ImagePlayer(edit as never, { asset: { type: "image", src: plainSrc }, start: 0, length: 5 } as ResolvedClip);
		await player.load();

		expect(edit.assetLoader.load).toHaveBeenCalledWith(bustedSrc, { src: bustedSrc, crossorigin: "anonymous", data: {} }, player);
	});

	it("cache-busts a query-less video src", async () => {
		const edit = createEdit();
		edit.assetLoader.loadVideoUnique.mockResolvedValueOnce(null);

		await new VideoPlayer(edit as never, { asset: { type: "video", src: plainSrc }, start: 0, length: 5 } as ResolvedClip).load();

		expect(edit.assetLoader.loadVideoUnique).toHaveBeenCalledWith(bustedSrc, { src: bustedSrc, data: { autoPlay: false, muted: false } });
	});
});
