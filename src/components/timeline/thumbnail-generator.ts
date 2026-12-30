/**
 * ThumbnailGenerator - Extracts video frames for timeline thumbnail strips
 *
 * Creates thumbnail strips by extracting frames at regular intervals from videos.
 * Designed for timeline UI, not export quality - uses smaller dimensions for performance.
 */

import { toLoadUrl, toVideoElementSrc } from "@core/shared/utils";

interface CachedThumbnail {
	dataUrl: string;
	thumbnailWidth: number;
}

function release(video: HTMLVideoElement): void {
	video.removeAttribute("src");
	video.load();
}

export class ThumbnailGenerator {
	private cache = new Map<string, CachedThumbnail>();
	private pendingRequests = new Map<string, Promise<CachedThumbnail | null>>();
	private videoPool = new Map<string, Promise<HTMLVideoElement | null>>();
	/** The last frame asked for of each video, which can only show one time at once, so the next waits for it */
	private lastFrames = new WeakMap<HTMLVideoElement, Promise<CachedThumbnail | null>>();
	private disposed = false;

	private readonly maxCacheSize = 50;

	/** Generate a single thumbnail at `time`, as high as a video track unless told otherwise */
	async generateThumbnail(videoSrc: string, time: number, height = 72): Promise<CachedThumbnail | null> {
		const cacheKey = `${videoSrc}|${time}|${height}`;

		const cached = this.cache.get(cacheKey);
		if (cached) return cached;

		const pending = this.pendingRequests.get(cacheKey);
		if (pending) return pending;

		const promise = this.extractThumbnail(videoSrc, time, height, cacheKey);
		this.pendingRequests.set(cacheKey, promise);

		try {
			return await promise;
		} finally {
			this.pendingRequests.delete(cacheKey);
		}
	}

	private async extractThumbnail(videoSrc: string, time: number, height: number, cacheKey: string): Promise<CachedThumbnail | null> {
		if (this.disposed) return null;
		const loading = this.videoPool.get(videoSrc) ?? this.loadVideo(videoSrc);
		this.videoPool.set(videoSrc, loading);
		const video = await loading;

		const frame = video && (this.lastFrames.get(video) ?? Promise.resolve()).then(() => this.extractFrame(video, time, height));
		if (frame) this.lastFrames.set(video, frame);
		const result = await frame;
		if (!result) {
			// The next request loads a broken video again. One that only missed a frame stays.
			if ((!video || video.error) && this.videoPool.get(videoSrc) === loading) {
				this.videoPool.delete(videoSrc);
				if (video) release(video);
			}
			return null;
		}

		this.enforceMaxCacheSize();
		this.cache.set(cacheKey, result);

		return result;
	}

	private async extractFrame(video: HTMLVideoElement, time: number, height: number): Promise<CachedThumbnail | null> {
		// A sound loads too, with nothing to show
		if (!video.videoWidth) return null;

		try {
			await this.seekToTime(video, time);

			const canvas = document.createElement("canvas");
			canvas.width = Math.round((height * video.videoWidth) / video.videoHeight);
			canvas.height = height;
			const context = canvas.getContext("2d", { alpha: false });
			if (!context) return null;
			context.drawImage(video, 0, 0, canvas.width, canvas.height);

			// Use JPEG for smaller data URLs
			return { dataUrl: canvas.toDataURL("image/jpeg", 0.7), thumbnailWidth: canvas.width };
		} catch {
			return null;
		}
	}

	private seekToTime(video: HTMLVideoElement, time: number): Promise<void> {
		return new Promise((resolve, reject) => {
			// Clamp to video duration
			const clampedTime = Math.max(0, Math.min(time, video.duration || 0));

			if (!video.seeking && Math.abs(video.currentTime - clampedTime) < 0.01) {
				resolve();
				return;
			}

			let timeout: ReturnType<typeof setTimeout>;

			const onSeeked = (): void => {
				clearTimeout(timeout);
				video.removeEventListener("seeked", onSeeked);
				// Small delay for frame to render
				setTimeout(resolve, 10);
			};

			timeout = setTimeout(() => {
				video.removeEventListener("seeked", onSeeked);
				reject(new Error("Seek timeout"));
			}, 5000);

			video.addEventListener("seeked", onSeeked);
			// eslint-disable-next-line no-param-reassign -- Intentional video element seek
			video.currentTime = clampedTime;
		});
	}

	private async loadVideo(src: string): Promise<HTMLVideoElement | null> {
		const elementSrc = await toVideoElementSrc(toLoadUrl(src));

		return new Promise(resolve => {
			const video = document.createElement("video");
			video.crossOrigin = "anonymous";
			video.preload = "auto";
			video.muted = true;
			video.playsInline = true;

			let timeout: ReturnType<typeof setTimeout>;
			let cleanedUp = false;
			let cleanup: () => void;

			const onLoaded = (): void => {
				if (cleanedUp) return;
				cleanedUp = true;
				cleanup();
				resolve(video);
			};

			const onError = (): void => {
				if (cleanedUp) return;
				cleanedUp = true;
				cleanup();
				release(video);
				resolve(null);
			};

			// Define cleanup after handlers are declared to avoid use-before-define
			cleanup = (): void => {
				clearTimeout(timeout);
				video.removeEventListener("loadeddata", onLoaded);
				video.removeEventListener("error", onError);
			};

			// Timeout fallback for streaming videos that may not fire loadeddata quickly
			timeout = setTimeout(() => (video.readyState >= 2 ? onLoaded() : onError()), 10000);

			video.addEventListener("loadeddata", onLoaded);
			video.addEventListener("error", onError);
			video.src = elementSrc;
			video.load();
		});
	}

	private enforceMaxCacheSize(): void {
		if (this.cache.size >= this.maxCacheSize) {
			// Remove oldest entries (first 10)
			const keys = Array.from(this.cache.keys());
			for (let i = 0; i < 10 && i < keys.length; i += 1) {
				this.cache.delete(keys[i]);
			}
		}
	}

	/** Clear cache for a specific video source */
	clearCacheForSource(videoSrc: string): void {
		for (const key of this.cache.keys()) {
			if (key.startsWith(videoSrc)) {
				this.cache.delete(key);
			}
		}
	}

	/** Clear all caches and release video elements */
	dispose(): void {
		this.disposed = true;
		this.cache.clear();
		this.pendingRequests.clear();

		for (const loading of this.videoPool.values()) {
			loading.then(video => video && release(video));
		}
		this.videoPool.clear();
	}
}
