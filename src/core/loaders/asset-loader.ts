import type { Player } from "@canvas/players/player";
import { inferAssetTypeFromUrl } from "@core/shared/asset-utils";
import { MEDIA_LOAD_DEADLINE_MS, toVideoElementSrc, warnIfCorsBlocked } from "@core/shared/utils";
import { Howl } from "howler";
import * as pixi from "pixi.js";

import { AssetLoadTracker, type AssetLoadInfoStatus } from "../events/asset-load-tracker";

import { AudioLoadParser } from "./audio-load-parser";
import { FontLoadParser } from "./font-load-parser";
import { SubtitleLoadParser } from "./subtitle-load-parser";

export class AssetLoader {
	private static hasParsers = false;
	private static readonly VIDEO_EXTENSIONS = [".mp4", ".m4v", ".webm", ".ogg", ".ogv"];
	private static readonly VIDEO_MIME: Record<string, string> = {
		".mp4": "video/mp4",
		".m4v": "video/mp4",
		".webm": "video/webm",
		".ogg": "video/ogg",
		".ogv": "video/ogg"
	};
	public readonly loadTracker = new AssetLoadTracker();
	public deferredCorsChecks: (() => void)[] | null = null;

	/** The clips on the page that use each file, as pixi's cache of them is the page's. A file no clip asked for has `null`, and stays. */
	private static readonly users = new Map<string, Set<Player | null>>();

	/** Lets go of every file the clip uses, and unloads those that no other clip on the page does */
	public unload(clip: Player): void {
		AssetLoader.users.forEach((users, file) => {
			if (users.has(clip)) AssetLoader.letGo(file, clip);
		});
	}

	private static letGo(file: string, user: Player | null): void {
		const users = AssetLoader.users.get(file);
		users?.delete(user);
		if (users?.size) return;

		AssetLoader.users.delete(file);
		// One that is still loading goes as it lands
		if (pixi.Assets.cache.has(file)) pixi.Assets.unload(file);
	}

	constructor() {
		pixi.Assets.setPreferences({ crossOrigin: "anonymous", preferWorkers: false });
	}

	/**
	 * Release an asset that was loaded successfully but rejected by the clip
	 * (e.g. returned a non-image texture), and remove the stale entry from
	 * the PixiJS Assets cache to prevent GL corruption.
	 */
	public async rejectAsset(identifier: string, clip: Player): Promise<void> {
		// A clip that went as its file loaded finds it unloaded, and another can be loading it again
		if (!AssetLoader.users.get(identifier)?.delete(clip)) return;
		console.warn(`[AssetLoader.rejectAsset] Rejected invalid asset "${identifier}".`);
		try {
			await pixi.Assets.unload(identifier);
		} catch {
			// Ignore unload errors for already-failed assets
		}
	}

	private static addParsers(): void {
		if (AssetLoader.hasParsers) return;
		AssetLoader.hasParsers = true;
		pixi.extensions.add(new AudioLoadParser(), new FontLoadParser(), new SubtitleLoadParser());
	}

	/** Loads a file for the clip, which uses it until `unload(clip)` */
	public async load<TResolvedAsset>(
		identifier: string,
		loadOptions: pixi.UnresolvedAsset,
		clip: Player | null = null
	): Promise<TResolvedAsset | null> {
		AssetLoader.addParsers();
		this.updateAssetLoadMetadata(identifier, "pending", 0);
		AssetLoader.users.set(identifier, (AssetLoader.users.get(identifier) ?? new Set()).add(clip));

		let deadline: ReturnType<typeof setTimeout> | undefined;
		let timedOut = false;
		const timeout = new Promise<never>((_, reject) => {
			if (typeof loadOptions === "object" && loadOptions.parser) return;
			deadline = setTimeout(() => {
				timedOut = true;
				reject(new Error("Asset loading timed out"));
			}, MEDIA_LOAD_DEADLINE_MS);
		});

		try {
			const useSafari = await Promise.race([this.shouldUseSafariVideoLoader(loadOptions), timeout]);

			let resolvedAsset: TResolvedAsset;
			if (useSafari) {
				clearTimeout(deadline);
				resolvedAsset = await this.loadVideoForSafari<TResolvedAsset>(identifier, loadOptions);
			} else {
				const pixiLoad = pixi.Assets.load<TResolvedAsset>(this.withBlobParser(loadOptions), progress => {
					if (!timedOut) this.updateAssetLoadMetadata(identifier, "loading", progress);
				});
				const landed = () => {
					if (!AssetLoader.users.get(identifier)?.has(clip) || clip?.getContentContainer().destroyed) AssetLoader.letGo(identifier, clip);
				};
				pixiLoad.then(landed, () => {});
				resolvedAsset = await Promise.race([pixiLoad, timeout]);
				// A Howl has one volume, speed and position, so each clip gets its own. Pixi's keeps the file decoded for them.
				if (resolvedAsset instanceof Howl) {
					if (!AssetLoader.users.get(identifier)?.has(clip)) return null;
					resolvedAsset = (await new AudioLoadParser().load(pixi.path.toAbsolute(identifier))) as TResolvedAsset;
				}
			}

			if (resolvedAsset == null) {
				console.warn(`[AssetLoader.load] Empty asset returned for "${identifier}"`);
				this.updateAssetLoadMetadata(identifier, "failed", 1);
				AssetLoader.letGo(identifier, clip);
				return null;
			}

			this.updateAssetLoadMetadata(identifier, "success", 1);
			return resolvedAsset;
		} catch (error) {
			console.warn(`[AssetLoader.load] Failed to load "${identifier}":`, error);
			this.updateAssetLoadMetadata(identifier, "failed", 1);
			if (!timedOut) AssetLoader.letGo(identifier, clip);
			return null;
		} finally {
			clearTimeout(deadline);
		}
	}

	/**
	 * Load a video with a unique HTMLVideoElement (not cached).
	 * Each call creates an independent video element, allowing multiple VideoPlayers
	 * to control playback independently even when using the same video URL.
	 */
	public async loadVideoUnique(identifier: string, loadOptions: pixi.UnresolvedAsset): Promise<pixi.Texture<pixi.VideoSource> | null> {
		this.updateAssetLoadMetadata(identifier, "pending", 0);

		const url = this.extractUrl(loadOptions);
		try {
			if (!url) {
				throw new Error("No URL provided for video loading");
			}

			const data = typeof loadOptions === "object" ? (loadOptions.data ?? {}) : {};

			const texture = await new Promise<pixi.Texture<pixi.VideoSource>>((resolve, reject) => {
				const video = document.createElement("video");
				let deadline: ReturnType<typeof setTimeout>;
				let settled = false;
				let onSettled: () => void;
				let onError: () => void;
				let onAbort: () => void;
				const cleanup = () => {
					clearTimeout(deadline);
					video.removeEventListener("loadedmetadata", onSettled);
					video.removeEventListener("error", onError);
					video.removeEventListener("abort", onAbort);
				};
				const rejectVideo = (message: string, release = false) => {
					if (settled) return;
					settled = true;
					cleanup();
					if (release) {
						video.src = "";
						video.load();
					}
					reject(new Error(message));
				};
				onSettled = () => {
					if (settled) return;
					settled = true;
					cleanup();
					try {
						const source = new pixi.VideoSource({ resource: video, autoPlay: data.autoPlay ?? false, ...data, autoLoad: false });
						// Pixi comes back to the element after a wait, by when the video can have been let go
						source.load().catch(() => {});
						resolve(new pixi.Texture({ source }));
					} catch (error) {
						reject(error);
					}
				};
				onError = () => rejectVideo("Video loading failed", true);
				onAbort = () => rejectVideo("Video loading failed", true);
				video.crossOrigin = "anonymous";
				video.playsInline = true;
				video.muted = data.muted ?? false;
				video.preload = "auto"; // Preload for smooth seeking

				deadline = setTimeout(() => rejectVideo("Video loading timed out", true), MEDIA_LOAD_DEADLINE_MS);
				video.addEventListener("loadedmetadata", onSettled);
				video.addEventListener("error", onError);
				video.addEventListener("abort", onAbort);

				this.updateAssetLoadMetadata(identifier, "loading", 0.5);
				toVideoElementSrc(url)
					.then(src => {
						video.src = src;
					})
					.catch(() => rejectVideo("Video loading failed", true));
			});

			this.updateAssetLoadMetadata(identifier, "success", 1);
			return texture;
		} catch (_error) {
			this.updateAssetLoadMetadata(identifier, "failed", 1, url);
			return null;
		}
	}

	public getProgress(): number {
		const identifiers = Object.keys(this.loadTracker.registry);
		if (identifiers.length === 0) return 0;

		const totalProgress = identifiers.reduce((acc, identifier) => acc + this.loadTracker.registry[identifier].progress, 0);
		return totalProgress / identifiers.length;
	}

	private extractUrl(opts: pixi.UnresolvedAsset): string | undefined {
		if (typeof opts === "string") return opts;
		const src = Array.isArray(opts.src) ? opts.src[0] : opts.src;
		return typeof src === "string" ? src : src?.src;
	}

	// Pixi picks a parser by file extension and ignores the file name after a blob address's "#".
	private withBlobParser(options: pixi.UnresolvedAsset): pixi.UnresolvedAsset {
		const url = this.extractUrl(options);
		if (!url?.startsWith("blob:") || !url.includes("#") || options.parser) return options;
		return { ...options, parser: inferAssetTypeFromUrl(url) === "video" ? "video" : "texture" };
	}

	private hasVideoExtension(url: string): boolean {
		const urlPath = new URL(url, window.location.origin).pathname.toLowerCase();
		return AssetLoader.VIDEO_EXTENSIONS.some(ext => urlPath.endsWith(ext));
	}

	private async getContentType(url: string): Promise<string | null> {
		try {
			const response = await fetch(url, { method: "HEAD" });
			return response.headers.get("content-type");
		} catch {
			return null;
		}
	}

	private canPlayVideo(url: string): boolean {
		const urlPath = new URL(url, window.location.origin).pathname.toLowerCase();
		const ext = urlPath.slice(urlPath.lastIndexOf("."));
		const mime = AssetLoader.VIDEO_MIME[ext];
		return mime ? document.createElement("video").canPlayType(mime) !== "" : false;
	}

	private async isPlayableVideo(url: string): Promise<boolean> {
		if (this.hasVideoExtension(url)) return this.canPlayVideo(url);

		const contentType = await this.getContentType(url);
		return contentType?.startsWith("video/") ? document.createElement("video").canPlayType(contentType) !== "" : false;
	}

	private async shouldUseSafariVideoLoader(loadOptions: pixi.UnresolvedAsset): Promise<boolean> {
		// A named parser (audio read from a video file) has chosen its own loader.
		if (typeof loadOptions === "object" && loadOptions.parser) return false;
		const isSafariBrowser = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
		const url = this.extractUrl(loadOptions);
		return isSafariBrowser && url !== undefined && (await this.isPlayableVideo(url));
	}

	private async loadVideoForSafari<TResolvedAsset>(identifier: string, loadOptions: pixi.UnresolvedAsset): Promise<TResolvedAsset> {
		const url = this.extractUrl(loadOptions)!;
		const data = typeof loadOptions === "object" ? (loadOptions.data ?? {}) : {};

		const texture = await new Promise<pixi.Texture>((resolve, reject) => {
			const video = document.createElement("video");
			let deadline: ReturnType<typeof setTimeout>;
			let settled = false;
			let onSettled: () => void;
			let onError: () => void;
			let onAbort: () => void;
			const cleanup = () => {
				clearTimeout(deadline);
				video.removeEventListener("loadedmetadata", onSettled);
				video.removeEventListener("error", onError);
				video.removeEventListener("abort", onAbort);
			};
			const rejectVideo = (message: string, release = false) => {
				if (settled) return;
				settled = true;
				cleanup();
				if (release) {
					video.src = "";
					video.load();
				}
				reject(new Error(message));
			};
			onSettled = () => {
				if (settled) return;
				settled = true;
				cleanup();
				try {
					const source = new pixi.VideoSource({ resource: video, autoPlay: data.autoPlay ?? false, ...data });
					resolve(new pixi.Texture({ source }));
				} catch (error) {
					reject(error);
				}
			};
			onError = () => rejectVideo("Video loading failed", true);
			onAbort = () => rejectVideo("Video loading failed", true);

			// Essential Safari video attributes
			video.crossOrigin = "anonymous";
			video.playsInline = true;
			video.muted = true;
			video.preload = "metadata";

			deadline = setTimeout(() => rejectVideo("Video loading timed out", true), MEDIA_LOAD_DEADLINE_MS);
			video.addEventListener("loadedmetadata", onSettled);
			video.addEventListener("error", onError);
			video.addEventListener("abort", onAbort);

			this.updateAssetLoadMetadata(identifier, "loading", 0.5);
			toVideoElementSrc(url)
				.then(src => {
					video.src = src;
				})
				.catch(() => rejectVideo("Video loading failed", true));
		});

		this.updateAssetLoadMetadata(identifier, "success", 1);
		return texture as TResolvedAsset;
	}

	private updateAssetLoadMetadata(identifier: string, status: AssetLoadInfoStatus, progress: number, url = identifier): void {
		const info = { progress, status };
		this.loadTracker.registry[identifier] = info;
		this.loadTracker.emit("onAssetLoadInfoUpdated", { registry: { ...this.loadTracker.registry } });
		if (status !== "failed") return;

		const onBlocked = () => {
			// A retry may have replaced this failure while the diagnostic request was in flight.
			if (this.loadTracker.registry[identifier] !== info) return;
			this.loadTracker.registry[identifier] = { ...info, error: `CORS may be blocking '${url}'.` };
			this.loadTracker.emit("onAssetLoadInfoUpdated", { registry: { ...this.loadTracker.registry } });
		};
		const check = () => warnIfCorsBlocked(url, onBlocked).catch(() => {});
		if (this.deferredCorsChecks) this.deferredCorsChecks.push(check);
		else check();
	}
}
