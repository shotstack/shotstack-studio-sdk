import { Player, PlayerType } from "@canvas/players/player";
import { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { parseFontFamily, resolveFontPath } from "@core/fonts/font-config";
import { extractFontNames, isGoogleFontUrl } from "@core/fonts/font-utils";
import { NAMED_FONT_WEIGHTS } from "@core/fonts/font-weights";
import { type Size, type Vector } from "@layouts/geometry";
import { RichTextAssetSchema, type RichTextAsset, type ResolvedClip } from "@schemas";
import { createTextEngine, type CanvasRichTextAsset } from "@shotstack/shotstack-canvas";
import * as opentype from "opentype.js";
import * as pixi from "pixi.js";

// Derive TextEngine type from createTextEngine return type
type TextEngine = Awaited<ReturnType<typeof createTextEngine>>;

export class RichTextPlayer extends Player {
	private static readonly PREVIEW_FPS = 60;
	private static readonly fontCapabilityCache = new Map<string, Promise<boolean>>();
	private static readonly fontBytesCache = new Map<string, Promise<ArrayBuffer>>();
	private textEngine: TextEngine | null = null;
	private renderer: ReturnType<TextEngine["createRenderer"]> | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private texture: pixi.Texture | null = null;
	private sprite: pixi.Sprite | null = null;
	private lastRenderedTime: number = -1;
	private isRendering: boolean = false;
	private pendingRenderTime: number | null = null; // Stores time requested while rendering (race condition fix)
	private currentRender: Promise<void> | null = null; // In-flight render promise, so an off-playback capture can await it
	private validatedAsset: CanvasRichTextAsset | null = null;
	private fontSupportsBold: boolean | null = null;
	private changes = 0;
	private loadComplete: boolean = false;
	private readonly fontRegistrationCache = new Map<string, Promise<boolean>>();

	private static getFontSourceCacheKey(sourcePath: string): string {
		const withoutHash = sourcePath.split("#", 1)[0];
		return withoutHash.split("?", 1)[0];
	}

	private static fetchFontBytes(url: string): Promise<ArrayBuffer> {
		const cacheKey = RichTextPlayer.getFontSourceCacheKey(url);
		const cached = RichTextPlayer.fontBytesCache.get(cacheKey);
		if (cached) return cached;

		const fetchPromise = fetch(url)
			.then(res => {
				if (!res.ok) throw new Error(`Failed to fetch font: ${res.status}`);
				return res.arrayBuffer();
			})
			.catch(err => {
				RichTextPlayer.fontBytesCache.delete(cacheKey);
				throw err;
			});
		RichTextPlayer.fontBytesCache.set(cacheKey, fetchPromise);
		return fetchPromise;
	}

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		// Remove fit property for rich-text assets
		// This aligns with @shotstack/schemas v1.5.6 which filters fit at track validation
		const { fit, ...configWithoutFit } = clipConfiguration;
		super(edit, configWithoutFit, PlayerType.RichText);
	}

	private resolveFontWeight(richTextAsset: RichTextAsset, fallbackWeight: number): number {
		const explicitWeight = richTextAsset.font?.weight;
		if (typeof explicitWeight === "number") return explicitWeight;
		if (typeof explicitWeight === "string") {
			const named = NAMED_FONT_WEIGHTS[explicitWeight.toLowerCase().trim()];
			if (named !== undefined) return named;
			const parsed = parseInt(explicitWeight, 10);
			if (!Number.isNaN(parsed)) return parsed;
			console.warn(`Unrecognized font weight "${explicitWeight}", defaulting to ${fallbackWeight}`);
		}
		return fallbackWeight;
	}

	private buildCanvasPayload(
		richTextAsset: RichTextAsset,
		fontInfo?: { baseFontFamily: string; fontWeight: number }
	): RichTextAsset & {
		width: number;
		height: number;
		font?: RichTextAsset["font"] & { family: string; weight: number };
		customFonts?: Array<{ src: string; family: string; weight: string }>;
	} {
		const width = this.clipConfiguration.width || this.edit.size.width;
		const height = this.clipConfiguration.height || this.edit.size.height;

		// Use provided font info or parse fresh (for reconfigure/updateTextContent calls)
		const requestedFamily = richTextAsset.font?.family;
		const { baseFontFamily, fontWeight: parsedWeight } =
			fontInfo ?? (requestedFamily ? parseFontFamily(requestedFamily) : { baseFontFamily: requestedFamily, fontWeight: 400 });

		// Use explicit font.weight if set, otherwise fall back to parsed weight from family name
		const fontWeight = this.resolveFontWeight(richTextAsset, parsedWeight);

		// Find matching timeline font for customFonts payload
		const timelineFonts = this.edit.getTimelineFonts();
		const matchingFont = requestedFamily
			? timelineFonts.find(font => {
					const { full, base } = extractFontNames(font.src);
					const requested = requestedFamily.toLowerCase();
					return full.toLowerCase() === requested || base.toLowerCase() === requested;
				})
			: undefined;

		// Build customFonts array for the text engine
		// Match by URL filename first, then by binary font name from metadata, then by PostScript name
		let customFonts: Array<{ src: string; family: string; weight: string }> | undefined;
		if (matchingFont && requestedFamily) {
			customFonts = [{ src: matchingFont.src, family: baseFontFamily || requestedFamily, weight: fontWeight.toString() }];
		} else if (requestedFamily) {
			// Filename matching failed — try the names inside the files
			const fontMetadata = this.edit.getFontMetadata();
			const lowerRequested = (baseFontFamily || requestedFamily).toLowerCase();
			const nonGoogleFonts = timelineFonts.filter(font => !isGoogleFontUrl(font.src));

			const metadataMatch = nonGoogleFonts.find(font => {
				const meta = fontMetadata.get(font.src);
				return meta?.baseFamilyName.toLowerCase() === lowerRequested;
			});
			const src = metadataMatch?.src ?? this.edit.getFontUrlByName(requestedFamily, richTextAsset.font?.style);
			if (src) {
				customFonts = [{ src, family: baseFontFamily || requestedFamily, weight: fontWeight.toString() }];
			}
			// No match → no customFonts → text engine falls back to default font
		}

		// Determine the font family for the canvas payload:
		// Use matched custom font name, or built-in font, or fall back to Roboto
		const hasFontMatch = customFonts || (requestedFamily && resolveFontPath(requestedFamily, fontWeight));
		const resolvedFamily = hasFontMatch ? baseFontFamily || requestedFamily : undefined;

		return {
			...richTextAsset,
			width,
			height,
			font: richTextAsset.font ? { ...richTextAsset.font, family: resolvedFamily || "Open Sans", weight: fontWeight } : undefined,
			// font.stroke wins over the asset stroke, as in exported renders.
			stroke: richTextAsset.font?.stroke ?? richTextAsset.stroke,
			...(customFonts && { customFonts })
		};
	}

	private async registerFont(
		family: string,
		weight: number,
		source: { type: "url"; path: string } | { type: "file"; path: string }
	): Promise<boolean> {
		if (!this.textEngine) return false;
		const normalizedPath = RichTextPlayer.getFontSourceCacheKey(source.path);
		const cacheKey = `${source.type}:${normalizedPath}|${family}|${weight}`;
		const cached = this.fontRegistrationCache.get(cacheKey);
		if (cached) return cached;

		const registrationPromise = (async (): Promise<boolean> => {
			try {
				const fontDesc = { family, weight: weight.toString() };
				if (source.type === "url") {
					const bytes = await RichTextPlayer.fetchFontBytes(source.path);
					await this.textEngine!.registerFontFromFile(new Blob([bytes]), fontDesc);
				} else {
					await this.textEngine!.registerFontFromFile(source.path, fontDesc);
				}
				return true;
			} catch {
				return false;
			}
		})();
		this.fontRegistrationCache.set(cacheKey, registrationPromise);
		return registrationPromise;
	}

	private createFontCapabilityCheckPromise(fontUrl: string): Promise<boolean> {
		return (async (): Promise<boolean> => {
			try {
				const buffer = await RichTextPlayer.fetchFontBytes(fontUrl);
				const font = opentype.parse(buffer);

				// Check for fvar table (variable font) with weight axis
				const fvar = font.tables["fvar"] as { axes?: Array<{ tag: string }> } | undefined;
				return !!fvar?.axes?.find(axis => axis.tag === "wght");
			} catch (error) {
				console.warn("Failed to check font capabilities:", error);
				return false;
			}
		})();
	}

	/** Resolves to false if a later change was made meanwhile, as an earlier font's file can land last */
	private async prepareFontForAsset(richTextAsset: RichTextAsset): Promise<boolean> {
		const { changes } = this;
		const supportsBold = await this.checkFont(richTextAsset);
		if (changes !== this.changes) return false;
		this.fontSupportsBold = supportsBold;

		this.edit.getInternalEvents().emit(InternalEvent.FontCapabilitiesChanged);
		return true;
	}

	private async checkFont(richTextAsset: RichTextAsset): Promise<boolean | null> {
		const fontUrl = await this.ensureFontRegistered(richTextAsset);
		if (!fontUrl) {
			return null;
		}

		const cacheKey = RichTextPlayer.getFontSourceCacheKey(fontUrl);
		const cachedCheck = RichTextPlayer.fontCapabilityCache.get(cacheKey);
		const capabilityCheck = cachedCheck ?? this.createFontCapabilityCheckPromise(fontUrl);
		if (!cachedCheck) {
			RichTextPlayer.fontCapabilityCache.set(cacheKey, capabilityCheck);
		}

		return capabilityCheck;
	}

	/** Null while the clip has no font to check */
	public supportsBold(): boolean | null {
		return this.fontSupportsBold;
	}

	private resolveFont(family: string, weight: number, style?: string): { url: string; baseFontFamily: string; fontWeight: number } | null {
		const { baseFontFamily } = parseFontFamily(family);

		// Check stored font metadata first (for template fonts with UUID-based URLs)
		const metadataUrl = this.edit.getFontUrlByFamilyAndWeight(baseFontFamily, weight);
		if (metadataUrl) {
			return { url: metadataUrl, baseFontFamily, fontWeight: weight };
		}

		// Check timeline fonts by filename matching (legacy fallback)
		const timelineFonts = this.edit.getTimelineFonts();
		const matchingFont = timelineFonts.find(font => {
			const { full, base } = extractFontNames(font.src);
			const requested = family.toLowerCase();
			return full.toLowerCase() === requested || base.toLowerCase() === requested;
		});

		if (matchingFont) {
			return { url: matchingFont.src, baseFontFamily, fontWeight: weight };
		}

		const namedUrl = this.edit.getFontUrlByName(family, style);
		if (namedUrl) {
			return { url: namedUrl, baseFontFamily, fontWeight: weight };
		}

		// Fall back to built-in/Google fonts — single function, single priority chain
		const resolvedPath = resolveFontPath(family, weight);
		if (resolvedPath) {
			return { url: resolvedPath, baseFontFamily, fontWeight: weight };
		}

		return null;
	}

	public override reconfigureAfterRestore(): void {
		super.reconfigureAfterRestore();
		this.reconfigure(this.clipConfiguration.asset as RichTextAsset);
	}

	private async reconfigure(richTextAsset: RichTextAsset): Promise<void> {
		this.changes += 1;

		try {
			if (!(await this.prepareFontForAsset(richTextAsset))) return;

			this.texture?.destroy();
			this.texture = null;
			this.lastRenderedTime = -1;

			if (this.textEngine) {
				const canvasPayload = this.buildCanvasPayload(richTextAsset);
				const { value: validated } = this.textEngine.validate(canvasPayload);
				this.validatedAsset = validated;
			}

			if (this.textEngine && this.renderer) {
				this.renderFrameSafe(this.getPlaybackTime());
			}
		} catch {
			// Validation or font loading failed (e.g., incompatible merge field value).
			// Keep rendering the last valid state — don't update validatedAsset.
		}
	}

	private async ensureFontRegistered(richTextAsset: RichTextAsset): Promise<string | null> {
		if (!this.textEngine) return null;

		const family = richTextAsset.font?.family;
		if (!family) return null;

		const fontWeight = this.resolveFontWeight(richTextAsset, parseFontFamily(family).fontWeight);
		const resolved = this.resolveFont(family, fontWeight, richTextAsset.font?.style);
		if (!resolved) return null;

		await this.registerFont(resolved.baseFontFamily, fontWeight, { type: "url", path: resolved.url });
		return resolved.url;
	}

	public override async load(): Promise<void> {
		await super.load();

		const richTextAsset = this.clipConfiguration.asset as RichTextAsset;
		const { changes } = this;

		try {
			const validationResult = RichTextAssetSchema.safeParse(richTextAsset);
			if (!validationResult.success) {
				this.createFallbackText(richTextAsset);
				return;
			}

			// Parse font info once, reuse throughout
			const requestedFamily = richTextAsset.font?.family;
			const fontInfo = requestedFamily ? parseFontFamily(requestedFamily) : undefined;
			const canvasPayload = this.buildCanvasPayload(richTextAsset, fontInfo);

			const textEngine = (await createTextEngine({
				width: canvasPayload.width,
				height: canvasPayload.height,
				fps: RichTextPlayer.PREVIEW_FPS
			})) as TextEngine;
			if (this.contentContainer.destroyed) {
				textEngine.destroy();
				return;
			}
			this.textEngine = textEngine;

			const { value: validated } = this.textEngine!.validate(canvasPayload);
			this.validatedAsset = validated;

			this.canvas = document.createElement("canvas");
			this.canvas.width = canvasPayload.width;
			this.canvas.height = canvasPayload.height;

			this.renderer = this.textEngine!.createRenderer(this.canvas);
			await this.prepareFontForAsset(richTextAsset);

			await this.renderFrame(0);
			if (!this.canvas) return;

			this.configureKeyframes();
			this.loadComplete = true;

			// `reconfigure` draws nothing before the text engine starts
			if (changes !== this.changes) await this.reconfigure(this.clipConfiguration.asset as RichTextAsset);
		} catch {
			this.cleanupResources();
			this.createFallbackText(richTextAsset);
		}
	}

	private cleanupResources(): void {
		if (this.textEngine) {
			try {
				this.textEngine.destroy();
			} catch (e) {
				console.warn("Error destroying text engine:", e);
			}
			this.textEngine = null;
		}

		this.renderer = null;
		this.canvas = null;
		this.validatedAsset = null;
	}

	private async renderFrame(timeSeconds: number): Promise<void> {
		if (!this.textEngine || !this.renderer || !this.canvas || !this.validatedAsset) return;

		try {
			// Pass clip duration so animations can cap their length appropriately
			const clipDuration = this.getLength();
			const ops = await this.textEngine.renderFrame(this.validatedAsset, timeSeconds, clipDuration);
			if (!this.canvas) return;

			const ctx = this.canvas.getContext("2d");
			if (ctx) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

			await this.renderer.render(ops);
			if (!this.canvas) return;

			if (!this.texture) {
				this.texture = pixi.Texture.from(this.canvas);
				this.texture.dynamic = true; // its sprite follows the canvas to a new size
			} else {
				this.texture.source.update();
			}

			if (!this.sprite) {
				this.sprite = new pixi.Sprite(this.texture);
				this.contentContainer.addChild(this.sprite);
			} else if (this.sprite.texture !== this.texture) {
				this.sprite.texture = this.texture;
			}

			this.lastRenderedTime = timeSeconds;
		} catch (err) {
			console.error("Failed to render rich text frame:", err);
		}
	}

	private createFallbackText(richTextAsset: RichTextAsset): void {
		const { width: containerWidth, height: containerHeight } = this.getSize();

		const style = new pixi.TextStyle({
			fontFamily: richTextAsset.font?.family || "Arial",
			fontSize: richTextAsset.font?.size || 48,
			fill: richTextAsset.font?.color || "#ffffff",
			align: richTextAsset.align?.horizontal || "center",
			wordWrap: true,
			wordWrapWidth: containerWidth
		});

		const fallbackText = new pixi.Text(richTextAsset.text, style);

		switch (richTextAsset.align?.horizontal) {
			case "left":
				fallbackText.anchor.set(0, 0.5);
				fallbackText.x = 0;
				break;
			case "right":
				fallbackText.anchor.set(1, 0.5);
				fallbackText.x = containerWidth;
				break;
			default:
				fallbackText.anchor.set(0.5, 0.5);
				fallbackText.x = containerWidth / 2;
		}

		switch (richTextAsset.align?.vertical) {
			case "top":
				fallbackText.anchor.set(fallbackText.anchor.x, 0);
				fallbackText.y = 0;
				break;
			case "bottom":
				fallbackText.anchor.set(fallbackText.anchor.x, 1);
				fallbackText.y = containerHeight;
				break;
			default:
				fallbackText.anchor.set(fallbackText.anchor.x, 0.5);
				fallbackText.y = containerHeight / 2;
		}

		this.contentContainer.addChild(fallbackText);
		this.configureKeyframes();
	}
	private renderFrameSafe(timeSeconds: number): void {
		if (this.isRendering) {
			// Store pending time to render after current render completes (race condition fix)
			this.pendingRenderTime = timeSeconds;
			return;
		}

		this.isRendering = true;
		this.pendingRenderTime = null;

		this.currentRender = this.renderFrame(timeSeconds)
			.catch(err => console.error("Failed to render rich text frame:", err))
			.finally(() => {
				this.isRendering = false;
				this.currentRender = null;

				// Draw again if asked meanwhile, even for the same time, as the asset may have changed
				if (this.pendingRenderTime !== null) {
					const pending = this.pendingRenderTime;
					this.pendingRenderTime = null;
					this.renderFrameSafe(pending);
				}
			});
	}

	public override update(deltaTime: number, elapsed: number): void {
		super.update(deltaTime, elapsed);

		// A seek waits for the frame being drawn, as two at once would mix on the canvas
		if (elapsed === Edit.SEEK_ELAPSED_MARKER) {
			if (this.isRendering) this.pendingRenderTime = this.getPlaybackTime();
			this.lastRenderedTime = -1;
		}

		if (!this.isActive()) {
			return;
		}

		// Guard against rendering before load() completes (font may not be registered yet)
		if (!this.loadComplete) {
			return;
		}

		if (this.textEngine && this.renderer && !this.isRendering) {
			const currentTimeSeconds = this.getPlaybackTime();
			const frameInterval = 1 / 60; // Always render at 60fps for smooth preview

			if (Math.abs(currentTimeSeconds - this.lastRenderedTime) > frameInterval) {
				this.renderFrameSafe(currentTimeSeconds);
			}
		}
	}

	/**
	 * Render the exact playhead frame to completion for an off-playback capture. The live render is
	 * async and fire-and-forget (see {@link renderFrameSafe}), so a snapshot taken right after a seek
	 * can read a stale or empty texture. This drives the render deterministically via
	 * {@link renderAtTime}. Asset loading is awaited by the caller (the reconciler's pending loads)
	 * before this runs, so the text engine is ready here.
	 * @internal
	 */
	public override async prepareStaticRender(): Promise<void> {
		if (!this.textEngine || !this.renderer || !this.loadComplete) return;
		await this.renderAtTime(this.getPlaybackTime());
	}

	/** Await a completed render of `timeSeconds`, draining any in-flight tick render first. */
	private async renderAtTime(timeSeconds: number): Promise<void> {
		while (this.currentRender) {
			await this.currentRender;
		}
		// isRendering is false after the drain, so renderFrameSafe proceeds and stores currentRender.
		this.renderFrameSafe(timeSeconds);
		// A change made meanwhile draws again
		while (this.currentRender) {
			await this.currentRender;
		}
	}

	public override dispose(): void {
		super.dispose();
		this.changes += 1;
		this.loadComplete = false;

		this.texture?.destroy();
		this.texture = null;

		if (this.sprite) {
			this.sprite.destroy();
			this.sprite = null;
		}

		if (this.canvas) {
			this.canvas = null;
		}

		if (this.textEngine) {
			this.textEngine.destroy();
			this.textEngine = null;
		}

		this.renderer = null;
		this.validatedAsset = null;
	}

	public override getSize(): Size {
		// An output size set alongside a resolution preset differs from edit.size, which follows the preset.
		const outputSize = this.edit.getDocument()?.getOutput().size;
		return {
			width: this.clipConfiguration.width || outputSize?.width || this.edit.size.width,
			height: this.clipConfiguration.height || outputSize?.height || this.edit.size.height
		};
	}

	public override getContentSize(): Size {
		return {
			width: this.clipConfiguration.width || this.canvas?.width || this.edit.size.width,
			height: this.clipConfiguration.height || this.canvas?.height || this.edit.size.height
		};
	}

	protected override getFitScale(): number {
		return 1;
	}

	protected override getContainerScale(): Vector {
		// Rich text should not be fit-scaled - use only the user-defined scale
		const scale = this.getScale();
		return { x: scale, y: scale };
	}

	public override supportsEdgeResize(): boolean {
		return true;
	}

	protected override onDimensionsChanged(): Promise<void> {
		return this.reconfigure(this.clipConfiguration.asset as RichTextAsset);
	}

	public updateTextContent(newText: string): void {
		const richTextAsset = this.clipConfiguration.asset as RichTextAsset;
		richTextAsset.text = newText;
		this.reconfigure(richTextAsset);
	}
}
