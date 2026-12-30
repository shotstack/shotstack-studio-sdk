/**
 * @jest-environment jsdom
 *
 * AssetLoader Tests
 *
 * Tests for the AssetLoader class, particularly the video loading behavior
 * that ensures each VideoPlayer gets an independent HTMLVideoElement.
 */

import { MEDIA_LOAD_DEADLINE_MS } from "@core/shared/utils";
import { AssetLoader } from "@loaders/asset-loader";
import * as pixi from "pixi.js";

// Mock pixi.js VideoSource and Texture
jest.mock("pixi.js", () => ({
	extensions: { add: jest.fn() },
	ExtensionType: {},
	LoaderParserPriority: {},
	VideoSource: jest.fn().mockImplementation(({ resource }) => ({
		resource,
		alphaMode: "no-premultiply-alpha",
		load: async () => {}
	})),
	Texture: jest.fn().mockImplementation(({ source }) => ({
		source,
		destroy: jest.fn()
	})),
	Assets: {
		setPreferences: jest.fn(),
		load: jest.fn(),
		unload: jest.fn(),
		cache: { has: jest.fn().mockReturnValue(false) }
	}
}));

describe("AssetLoader", () => {
	const pixiMock = pixi as unknown as {
		Assets: {
			load: jest.Mock;
			unload: jest.Mock;
			cache: { has: jest.Mock };
		};
	};

	beforeEach(() => {
		jest.clearAllMocks();
		pixiMock.Assets.unload.mockResolvedValue(undefined);
		pixiMock.Assets.cache.has.mockReturnValue(false);
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	describe("load", () => {
		it("fails a stalled image at the deadline and keeps it usable for a later caller", async () => {
			jest.useFakeTimers();
			const loader = new AssetLoader();
			const url = "data:image/png;base64,stalled";
			let finish!: (texture: object) => void;
			const image = new Promise<object>(resolve => {
				finish = resolve;
			});
			const load = async (_: unknown, onProgress: (progress: number) => void) => {
				const texture = await image;
				onProgress(1);
				pixiMock.Assets.cache.has.mockReturnValue(true);
				return texture;
			};
			pixiMock.Assets.load.mockImplementationOnce(load).mockImplementationOnce(load);
			pixiMock.Assets.unload.mockImplementation(() => image);
			const settled = jest.fn();
			const loading = loader.load(url, { src: url }).then(settled);
			await jest.advanceTimersByTimeAsync(MEDIA_LOAD_DEADLINE_MS - 1);
			expect(settled).not.toHaveBeenCalled();
			const laterLoader = new AssetLoader();
			const laterLoad = laterLoader.load(url, { src: url });

			await jest.advanceTimersByTimeAsync(1);

			expect(settled).toHaveBeenCalledWith(null);
			expect(loader.loadTracker.registry[url]).toEqual({ progress: 1, status: "failed" });
			const texture = {};
			finish(texture);
			await loading;
			await expect(laterLoad).resolves.toBe(texture);
			await jest.advanceTimersByTimeAsync(0);
			expect(loader.loadTracker.registry[url]).toEqual({ progress: 1, status: "failed" });
			expect(pixiMock.Assets.unload).not.toHaveBeenCalled();
			expect(jest.getTimerCount()).toBe(0);
		});

		it("keeps a shared image until both the timed-out and successful clips release it", async () => {
			jest.useFakeTimers();
			const loader = new AssetLoader();
			const url = "https://example.com/slow.png";
			pixiMock.Assets.load.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({});

			const first = loader.load(url, { src: url });
			await jest.advanceTimersByTimeAsync(MEDIA_LOAD_DEADLINE_MS);
			await expect(first).resolves.toBeNull();
			await expect(loader.load(url, { src: url })).resolves.toEqual({});

			expect(loader.decrementRef(url)).toBe(false);
			expect(loader.decrementRef(url)).toBe(true);
		});

		it("returns a healthy image and clears its deadline", async () => {
			jest.useFakeTimers();
			const loader = new AssetLoader();
			const url = "data:image/png;base64,healthy";
			const texture = {};
			pixiMock.Assets.load.mockResolvedValueOnce(texture);

			await expect(loader.load(url, { src: url })).resolves.toBe(texture);
			expect(loader.loadTracker.registry[url]).toEqual({ progress: 1, status: "success" });
			expect(jest.getTimerCount()).toBe(0);
		});

		it("fails a stalled image while Safari is checking the content type", async () => {
			jest.useFakeTimers();
			const loader = new AssetLoader();
			const url = "https://example.com/image";
			const userAgent = jest.spyOn(navigator, "userAgent", "get").mockReturnValue("Safari");
			const originalFetch = globalThis.fetch;
			globalThis.fetch = jest.fn(() => new Promise<Response>(() => {}));
			try {
				const settled = jest.fn();
				const loading = loader.load(url, { src: url }).then(settled);

				await jest.advanceTimersByTimeAsync(MEDIA_LOAD_DEADLINE_MS);

				expect(settled).toHaveBeenCalledWith(null);
				await loading;
				expect(pixiMock.Assets.load).not.toHaveBeenCalled();
			} finally {
				userAgent.mockRestore();
				globalThis.fetch = originalFetch;
			}
		});

		it.each([null, undefined])("treats %p Pixi results as failed and cleans up state", async resolvedAsset => {
			const loader = new AssetLoader();
			const url = "https://example.com/missing.png";
			const loadOptions = { src: url };

			pixiMock.Assets.load.mockResolvedValueOnce(resolvedAsset);

			const result = await loader.load(url, loadOptions);

			expect(result).toBeNull();
			expect(loader.loadTracker.registry[url]).toEqual({ progress: 1, status: "failed" });
			expect(pixiMock.Assets.unload).toHaveBeenCalledWith(url);
		});
	});

	describe("blob addresses", () => {
		const loadedWith = async (loadOptions: { src: string; parser?: string }) => {
			pixiMock.Assets.load.mockResolvedValueOnce({});
			await new AssetLoader().load(loadOptions.src, loadOptions);
			return pixiMock.Assets.load.mock.calls[0][0];
		};

		it.each([
			["photo", "texture", "blob:x#file.jpg"],
			["video", "video", "blob:x#file.mp4"]
		])("loads a named blob %s with the %s parser", async (_, parser, src) => {
			const loadOptions = { src };

			expect(await loadedWith(loadOptions)).toEqual({ src, parser });
			expect(loadOptions).toEqual({ src });
		});

		it.each(["blob:x", "https://x/a.jpg#b"])("leaves %s as it is", async src => {
			expect(await loadedWith({ src })).toEqual({ src });
		});

		it("keeps a parser the caller named", async () => {
			const loadOptions = { src: "blob:x#file.mp4", parser: "AudioLoadParser" };

			expect(await loadedWith(loadOptions)).toEqual(loadOptions);
		});
	});

	describe("loadVideoUnique", () => {
		/**
		 * Regression test for video playback glitch with overlapping clips.
		 *
		 * Bug: When two clips used the same video URL, PixiJS's caching returned
		 * the same texture (and thus same HTMLVideoElement). This caused:
		 * 1. Seek conflicts during overlap (both players fighting over currentTime)
		 * 2. pause() on one clip paused the shared element, stopping all clips
		 *
		 * Fix: loadVideoUnique() creates a fresh HTMLVideoElement per call,
		 * ensuring each VideoPlayer has independent playback control.
		 */
		it("creates unique video elements for same URL", async () => {
			const loader = new AssetLoader();
			const url = "https://example.com/video.mp4";
			const loadOptions = { src: url, data: { autoPlay: false, muted: false } };

			// Track created video elements
			const createdVideos: HTMLVideoElement[] = [];
			const origCreate = document.createElement.bind(document);

			jest.spyOn(document, "createElement").mockImplementation((tag: string) => {
				const el = origCreate(tag);
				if (tag === "video") {
					createdVideos.push(el as HTMLVideoElement);
					// Simulate loadedmetadata event for the Promise to resolve
					setTimeout(() => {
						el.dispatchEvent(new Event("loadedmetadata"));
					}, 0);
				}
				return el;
			});

			// Load same video twice
			const [texture1, texture2] = await Promise.all([loader.loadVideoUnique(url, loadOptions), loader.loadVideoUnique(url, loadOptions)]);

			// Should create 2 distinct video elements
			expect(createdVideos.length).toBe(2);
			expect(createdVideos[0]).not.toBe(createdVideos[1]);

			// Textures should exist
			expect(texture1).not.toBeNull();
			expect(texture2).not.toBeNull();

			// The textures should have different source resources (video elements)
			expect(texture1?.source.resource).not.toBe(texture2?.source.resource);
		});

		it("returns null on video load error", async () => {
			const loader = new AssetLoader();
			const url = "https://example.com/nonexistent.mp4";
			const loadOptions = { src: url };

			const origCreate = document.createElement.bind(document);

			jest.spyOn(document, "createElement").mockImplementation((tag: string) => {
				const el = origCreate(tag);
				if (tag === "video") {
					// Simulate error event
					setTimeout(() => el.dispatchEvent(new Event("error")), 0);
				}
				return el;
			});

			const texture = await loader.loadVideoUnique(url, loadOptions);

			expect(texture).toBeNull();
			expect(loader.loadTracker.registry[url]?.status).toBe("failed");
		});

		it("does not use refCount system (each video is independent)", async () => {
			const loader = new AssetLoader();
			const url = "https://example.com/video.mp4";
			const loadOptions = { src: url };

			const incrementSpy = jest.spyOn(loader, "incrementRef");
			const decrementSpy = jest.spyOn(loader, "decrementRef");

			const origCreate = document.createElement.bind(document);
			jest.spyOn(document, "createElement").mockImplementation((tag: string) => {
				const el = origCreate(tag);
				if (tag === "video") {
					setTimeout(() => el.dispatchEvent(new Event("loadedmetadata")), 0);
				}
				return el;
			});

			await loader.loadVideoUnique(url, loadOptions);

			// loadVideoUnique should NOT use refCounts - each video manages its own lifecycle
			expect(incrementSpy).not.toHaveBeenCalled();
			expect(decrementSpy).not.toHaveBeenCalled();
		});
	});
});

describe("preview failure diagnosis", () => {
	const originalFetch = global.fetch;
	beforeEach(() => {
		jest.restoreAllMocks();
	});
	afterEach(() => {
		jest.restoreAllMocks();
		global.fetch = originalFetch;
	});

	it("exposes suspected CORS without holding up a failed load", async () => {
		const loader = new AssetLoader();
		const url = "https://example.com/blocked.mp4";
		const video = document.createElement("video");
		jest.spyOn(document, "createElement").mockReturnValue(video);
		global.fetch = jest.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ type: "opaque" });
		const loading = loader.loadVideoUnique(url, { src: url });
		video.dispatchEvent(new Event("error"));
		expect(await loading).toBeNull();
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});
		expect(loader.loadTracker.registry[url]).toEqual({ status: "failed", progress: 1, error: expect.stringContaining("CORS") });
	});
});
