import type { PluginClipDecoration, PluginClipRow } from "@core/plugins";
import { aiAssetKind, getAiAssetTypeLabel, isAiAsset, type ResolvedClipWithId } from "@core/shared/ai-asset-utils";
import type { ResolvedClip } from "@schemas";

import { AI_ICON_LINE_PATHS } from "../../../canvas/players/generation/icons";
import { formatClipErrorMessage } from "../../error-messages";
import { isTouchPointer } from "../../interaction/interaction-calculations";
import type { ClipState, ClipRenderer } from "../../timeline.types";

/** Draws each decoration on a layer of its own in `parent`, and takes down the layers of those that went */
export function drawLayers<Subject, Decoration extends { render(subject: Subject, layer: HTMLElement): void; dispose(layer: HTMLElement): void }>(
	layers: Map<Decoration, HTMLElement>,
	current: readonly Decoration[],
	parent: HTMLElement,
	className: string,
	subject: Subject
): void {
	layers.forEach((layer, decoration) => {
		if (current.includes(decoration)) return;
		decoration.dispose(layer);
		layer.remove();
		layers.delete(decoration);
	});
	current.forEach(decoration => {
		let layer = layers.get(decoration);
		if (!layer) {
			layer = document.createElement("div");
			layer.className = className;
			// A press on a decoration is the plugin's, so it neither selects nor drags anything under it
			layer.addEventListener("pointerdown", event => event.stopPropagation());
			parent.appendChild(layer);
			layers.set(decoration, layer);
		}
		decoration.render(subject, layer);
	});
}

/** Reference to an attached luma clip */
interface LumaRef {
	trackIndex: number;
	clipIndex: number;
}

export interface ClipComponentOptions {
	showBadges: boolean;
	onSelect: (trackIndex: number, clipIndex: number, addToSelection: boolean) => void;
	getRenderer: (type: string) => ClipRenderer | undefined;
	getDecorations: () => readonly Required<PluginClipDecoration>[];
	getRows: () => readonly Required<PluginClipRow>[];
	/** Get error state for a clip (if asset failed to load) */
	getClipError?: (trackIndex: number, clipIndex: number) => { error: string; assetType: string } | null;
	/** Get generation state for a clip (while an AI asset is being generated) */
	getClipGenerationState?: (clipId: string) => { status: "generating" | "failed"; error?: string } | undefined;
	getClipCaptureProgress?: (clipId: string) => number | null;
	/** Reference to attached luma (if this clip has a mask) */
	attachedLuma?: LumaRef;
	/** Callback when mask badge is clicked - passes the CONTENT clip indices */
	onMaskClick?: (contentTrackIndex: number, contentClipIndex: number) => void;
	/** Callback when the inline ellipsis trigger is clicked. Passes anchor coords for menu positioning. */
	onMenuClick?: (trackIndex: number, clipIndex: number, anchorX: number, anchorY: number) => void;
	/** Pre-computed AI asset numbers (map of clip ID to number) */
	aiAssetNumbers: Map<string, number>;
}

/** Renders a single clip element */
function fileName(src: string): string {
	return (src.split("/").pop() || src).split("?")[0];
}

function truncateLabel(text: string): string {
	return text.substring(0, 20) + (text.length > 20 ? "..." : "");
}

const BLOCK_ELEMENTS =
	"address, article, aside, blockquote, dd, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, li, main, nav, ol, p, pre, section, table, td, th, tr, ul";

/** Each block's text on an html5 page, in reading order, with inline pieces such as animated words joined. */
function pageLines(html: string): string[] {
	// Parsing runs none of the page's scripts.
	const doc = new DOMParser().parseFromString(html, "text/html");
	doc.querySelectorAll("script, style, template, noscript").forEach(element => element.remove());
	const lines: string[] = [];
	let line = "";
	const endLine = (): void => {
		const text = line.replace(/\s+/g, " ").trim();
		if (text) lines.push(text);
		line = "";
	};
	const read = (node: Node): void => {
		if (node.nodeType === Node.TEXT_NODE) {
			const text = node.textContent ?? "";
			// Line and word spans often sit flush against each other. Letters split one per span stay together.
			if (text.trim().length > 1 && /\S$/.test(line) && /^\S/.test(text)) line += " ";
			line += text;
			return;
		}
		if (node.nodeType !== Node.ELEMENT_NODE) return;
		const block = (node as Element).matches(BLOCK_ELEMENTS) || node.nodeName === "BR";
		if (block) endLine();
		node.childNodes.forEach(read);
		if (block) endLine();
	};
	read(doc.body);
	endLine();
	return lines;
}

/**
 * The line that reads as the page's headline. Pages often open with counters, bullets and all-caps labels, and a
 * headline is the first line of two or more words in sentence case.
 */
export function pageHeadline(html: string): string | null {
	const lines = pageLines(html);
	const sentence = lines.find(text => /\p{Ll}/u.test(text) && (text.match(/\p{L}{2,}/gu)?.length ?? 0) >= 2);
	return sentence ?? lines.find(text => /\p{L}/u.test(text)) ?? null;
}

export class ClipComponent {
	public readonly element: HTMLElement;
	private readonly options: ClipComponentOptions;
	private currentState: ClipState | null = null;
	private currentLumaRef: LumaRef | undefined = undefined;
	private maskBadge: HTMLElement | null = null;
	private errorBadge: HTMLElement | null = null;
	private currentError: { error: string; assetType: string } | null = null;
	private needsUpdate = true;
	// The renderer that drew the element last, so the one that drew it is the one that cleans up
	private renderer: ClipRenderer | undefined;
	// Each decoration's layer, the one added last on top
	private readonly decorations = new Map<Required<PluginClipDecoration>, HTMLElement>();
	private readonly rows = new Map<Required<PluginClipRow>, HTMLElement>();
	private rowsEl: HTMLElement | null = null;
	/** The height of the clip's rows, in pixels */
	public rowsHeight = 0;

	// Cached element references (avoid querySelector every frame)
	private iconEl: HTMLElement | null = null;
	private labelEl: HTMLElement | null = null;
	// Parsing a page for its label is too slow to repeat on every draw.
	private html5LabelSource: string | null = null;
	private html5Label = "";
	private badgeEl: HTMLElement | null = null;

	constructor(clip: ClipState, options: ClipComponentOptions) {
		this.element = document.createElement("div");
		this.element.className = "ss-clip";
		this.options = options;
		this.currentState = clip;
		this.buildElement();
		this.element.dataset["clipId"] = clip.id;
	}

	private buildElement(): void {
		// Content container
		const content = document.createElement("div");
		content.className = "ss-clip-content";

		// Icon for asset type (cache reference)
		this.iconEl = document.createElement("span");
		this.iconEl.className = "ss-clip-icon";
		content.appendChild(this.iconEl);

		// Label (cache reference)
		this.labelEl = document.createElement("span");
		this.labelEl.className = "ss-clip-label";
		content.appendChild(this.labelEl);

		this.element.appendChild(content);

		// Timing badge (cache reference)
		if (this.options.showBadges) {
			this.badgeEl = document.createElement("div");
			this.badgeEl.className = "ss-clip-badge";
			this.element.appendChild(this.badgeEl);
		}

		// Resize handles
		const leftHandle = document.createElement("div");
		leftHandle.className = "ss-clip-resize-handle left";
		this.element.appendChild(leftHandle);

		const rightHandle = document.createElement("div");
		rightHandle.className = "ss-clip-resize-handle right";
		this.element.appendChild(rightHandle);

		// Inline ellipsis menu trigger
		this.buildMenuTrigger();

		// Set up interaction handlers
		this.setupInteraction();
	}

	private buildMenuTrigger(): void {
		const { onMenuClick } = this.options;
		if (!onMenuClick) return;

		const trigger = document.createElement("button");
		trigger.type = "button";
		trigger.className = "ss-clip-menu-trigger";
		trigger.setAttribute("aria-label", "Clip menu");
		trigger.innerHTML = `<svg viewBox="0 0 16 4" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2" r="1.5"/><circle cx="8" cy="2" r="1.5"/><circle cx="14" cy="2" r="1.5"/></svg>`;

		trigger.addEventListener("pointerdown", e => {
			// Stop the clip's pointerdown from running drag/select logic
			e.stopPropagation();
		});
		trigger.addEventListener("click", e => {
			e.stopPropagation();
			if (!this.currentState) return;
			const rect = trigger.getBoundingClientRect();
			onMenuClick(this.currentState.trackIndex, this.currentState.clipIndex, rect.left, rect.bottom);
		});

		this.element.appendChild(trigger);
	}

	private setupInteraction(): void {
		this.element.addEventListener("pointerdown", e => {
			// Check if clicking on resize handle
			const target = e.target as HTMLElement;
			if (target.classList.contains("ss-clip-resize-handle")) {
				// Resize will be handled by InteractionController
				return;
			}

			if (!this.currentState) return;

			// Touch selects on tap, so a pan that scrolls the timeline leaves the selection alone
			if (isTouchPointer(e)) return;

			// Select clip
			const addToSelection = e.shiftKey || e.ctrlKey || e.metaKey;
			this.options.onSelect(this.currentState.trackIndex, this.currentState.clipIndex, addToSelection);
		});

		// Once the browser takes a touch as a pan it sends pointercancel, so pointerup means a tap
		this.element.addEventListener("pointerup", e => {
			// A pinch cancels its fingers' lifts, and a tap on a decoration or a row is its plugin's
			if (!isTouchPointer(e) || e.defaultPrevented || !this.currentState || (e.target as Element).closest(".ss-clip-decoration, .ss-clip-rows"))
				return;
			this.options.onSelect(this.currentState.trackIndex, this.currentState.clipIndex, false);
		});
	}

	public draw(): void {
		if (!this.needsUpdate || !this.currentState) return;
		this.needsUpdate = false;

		const clip = this.currentState;
		const { config } = clip;
		const assetType = this.getAssetType(config);

		const prevAssetType = this.element.dataset["assetType"];
		if (prevAssetType && prevAssetType !== assetType) {
			this.clearRendererStyles();
		}

		// Update data attributes
		this.element.dataset["assetType"] = assetType;
		this.element.dataset["trackIndex"] = String(clip.trackIndex);
		this.element.dataset["clipIndex"] = String(clip.clipIndex);

		// Update CSS custom properties for positioning
		this.element.style.setProperty("--clip-start", String(config.start));
		this.element.style.setProperty("--clip-length", String(config.length));

		// Update visual state classes
		this.element.classList.toggle("selected", clip.visualState === "selected");
		this.element.classList.toggle("dragging", clip.visualState === "dragging");
		this.element.classList.toggle("resizing", clip.visualState === "resizing");
		this.element.classList.toggle("focused", clip.isFocused);

		// Update icon (using cached reference); AI styling is per-asset, not
		// per-type — a prompt-bearing image is AI, a plain image is not
		if (this.iconEl) {
			const aiIconType = aiAssetKind(config.asset);
			const iconKey = aiIconType ? `${assetType}:ai` : assetType;
			if (this.iconEl.dataset["assetType"] !== iconKey) {
				this.iconEl.dataset["assetType"] = iconKey;
				if (aiIconType) {
					this.iconEl.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${AI_ICON_LINE_PATHS[aiIconType]}"/></svg>`;
				} else {
					this.iconEl.textContent = this.getAssetIcon(assetType);
				}
			}
		}

		// Update label (using cached reference)
		if (this.labelEl) {
			this.labelEl.textContent = this.getClipLabel(config);
		}

		// Update timing badge (using cached reference)
		if (this.badgeEl) {
			this.updateBadge(this.badgeEl, clip.timingIntent);
		}

		// Update mask badge (show if clip has attached luma)
		this.updateMaskBadge();

		// Update error state (show if asset failed to load)
		this.updateErrorState();

		// Update generation state (show while an AI asset is generating)
		this.updateGenerationState();

		const renderer = this.options.getRenderer(assetType);
		if (renderer !== this.renderer) {
			this.renderer?.dispose?.(this.element);
			this.renderer = renderer;
		}
		renderer?.render(config, this.element);
		this.element.classList.toggle("ss-clip--own-label", renderer?.hideLabel === true);
		drawLayers(this.decorations, this.options.getDecorations(), this.element, "ss-clip-decoration", config);
		this.drawRows(config);
	}

	private drawRows(clip: ResolvedClip): void {
		const shown = this.options.getRows().filter(row => row.shows(clip));
		this.rows.forEach((element, row) => {
			if (shown.includes(row)) return;
			row.dispose(element);
			element.remove();
			this.rows.delete(row);
		});
		const elements = shown.map(row => {
			let element = this.rows.get(row);
			if (!element) {
				element = document.createElement("div");
				element.className = "ss-clip-row";
				element.style.height = `${row.height}px`;
				this.rows.set(row, element);
			}
			return element;
		});
		if (elements.length && !this.rowsEl) {
			this.rowsEl = document.createElement("div");
			this.rowsEl.className = "ss-clip-rows";
			// A press in a row is its plugin's, so it neither selects nor drags the clip
			this.rowsEl.addEventListener("pointerdown", event => event.stopPropagation());
			this.element.appendChild(this.rowsEl);
		}
		// Moving an element drops its focus and pointer capture, so the rows move only to take a new one
		const container = this.rowsEl;
		if (container && elements.some((element, i) => container.children[i] !== element)) container.replaceChildren(...elements);
		shown.forEach((row, i) => row.render(clip, elements[i]));
		this.rowsHeight = shown.reduce((sum, row) => sum + row.height, 0);
		this.element.style.setProperty("--ss-clip-rows-height", `${this.rowsHeight}px`);
	}

	/** Show/hide mask badge based on attached luma */
	private updateMaskBadge(): void {
		if (this.currentLumaRef && this.currentState) {
			// Create badge if it doesn't exist
			if (!this.maskBadge) {
				this.maskBadge = document.createElement("div");
				this.maskBadge.className = "ss-clip-mask-badge";
				this.maskBadge.textContent = "◐";
				this.maskBadge.title = "Luma mask attached - click to detach";
				this.maskBadge.addEventListener("click", e => {
					e.stopPropagation();
					// Pass the CONTENT clip indices (this clip), not the luma indices
					if (this.currentState && this.options.onMaskClick) {
						this.options.onMaskClick(this.currentState.trackIndex, this.currentState.clipIndex);
					}
				});
				this.element.appendChild(this.maskBadge);
			}
			this.maskBadge.style.display = "flex";
		} else if (this.maskBadge) {
			// Hide badge if no luma attached
			this.maskBadge.style.display = "none";
		}
	}

	/** Generation is transient: a failure shows the same treatment as a load error. */
	private updateGenerationState(): void {
		const { clipId } = this.element.dataset;
		const state = clipId ? this.options.getClipGenerationState?.(clipId) : undefined;
		const generating = state?.status === "generating";

		const progress = clipId ? (this.options.getClipCaptureProgress?.(clipId) ?? null) : null;
		const preparing = progress !== null;

		this.element.classList.toggle("ss-clip--generating", generating);
		this.element.classList.toggle("ss-clip--preparing", preparing);
		if (preparing) this.element.style.setProperty("--ss-capture-progress", String(progress));
		if (generating || preparing) this.element.setAttribute("aria-busy", "true");
		else this.element.removeAttribute("aria-busy");

		this.element.classList.toggle("ss-clip--error", state?.status === "failed" || this.currentError !== null);
		let title = preparing ? "Preparing smooth playback" : "";
		if (state?.status === "failed") title = state.error ?? "Generation failed";
		this.element.title = title;
	}

	/** Show/hide error state based on clip error */
	private updateErrorState(): void {
		const error = this.currentState ? this.options.getClipError?.(this.currentState.trackIndex, this.currentState.clipIndex) : null;

		// Compare by value, not reference (getClipError returns new object each call)
		const hasNewError = error && (!this.currentError || error.error !== this.currentError.error || error.assetType !== this.currentError.assetType);

		if (hasNewError) {
			this.currentError = error;
			this.element.classList.add("ss-clip--error");

			this.errorBadge?.remove();
			const message = formatClipErrorMessage(error.error, error.assetType);
			const badge = document.createElement(error.error.startsWith("CORS may be blocking") ? "a" : "span");
			if (badge instanceof HTMLAnchorElement) {
				badge.href = "https://t.shotstack.io/cors";
				badge.target = "_blank";
				badge.rel = "noopener noreferrer";
				badge.setAttribute("aria-label", "Fix this clip’s preview (opens in a new tab)");
			} else {
				badge.tabIndex = 0;
				badge.setAttribute("role", "img");
				badge.setAttribute("aria-label", message);
			}
			badge.addEventListener("pointerdown", e => e.stopPropagation());
			badge.addEventListener("keydown", e => e.stopPropagation());
			badge.addEventListener("click", e => e.stopPropagation());
			badge.addEventListener("contextmenu", e => e.stopPropagation());
			badge.className = "ss-clip-error-badge";
			badge.textContent = "⚠";
			badge.title = message;
			this.errorBadge = badge;
			this.element.appendChild(badge);
		} else if (!error && this.currentError) {
			// Clear error state
			this.currentError = null;
			this.element.classList.remove("ss-clip--error");
			this.errorBadge?.remove();
			this.errorBadge = null;
		}
	}

	public dispose(): void {
		this.renderer?.dispose?.(this.element);
		this.decorations.forEach((layer, decoration) => decoration.dispose(layer));
		this.rows.forEach((element, row) => row.dispose(element));
		this.element.remove();
	}

	/** Clear any styles that renderers might have applied */
	private clearRendererStyles(): void {
		this.element.classList.remove("ss-clip--thumbnails", "ss-clip--loading-thumbnails");
		this.element.style.backgroundImage = "";
		this.element.style.backgroundPosition = "";
		this.element.style.backgroundSize = "";
		this.element.style.backgroundRepeat = "";
	}

	/** Update clip state and mark for re-render */
	public updateClip(clip: ClipState, attachedLuma?: LumaRef): void {
		// Only mark dirty if data actually changed (reference equality works due to TimelineStateManager caching)
		const clipChanged = clip !== this.currentState;
		const lumaChanged = attachedLuma !== this.currentLumaRef;

		if (!clipChanged && !lumaChanged) {
			return; // Nothing changed, skip update
		}

		this.currentState = clip;
		this.currentLumaRef = attachedLuma;
		this.needsUpdate = true;
	}

	private updateBadge(badge: HTMLElement, timingIntent: ClipState["timingIntent"]): void {
		let icon = "";
		let intent = "fixed";
		let tooltip = "";

		if (timingIntent.length === "auto") {
			icon = "↔";
			intent = "auto";
			tooltip = "Auto length (from asset)";
		} else if (timingIntent.length === "end") {
			icon = "→";
			intent = "end";
			tooltip = "Extends to timeline end";
		}

		/* eslint-disable no-param-reassign -- Intentional DOM element mutation */
		badge.textContent = icon;
		badge.dataset["intent"] = intent;
		badge.title = tooltip;
		/* eslint-enable no-param-reassign */
	}

	private getAssetType(clip: ResolvedClip): string {
		const { asset } = clip;
		if (!asset) return "unknown";
		return asset.type || "unknown";
	}

	private getAssetIcon(type: string): string {
		const icons: Record<string, string> = {
			video: "▶",
			image: "⛰",
			audio: "♪",
			text: "T",
			"rich-text": "T",
			shape: "◇",
			caption: "≡",
			html: "<>",
			html5: "<>",
			"rich-caption": "≡",
			luma: "◐",
			svg: "◇"
		};
		return icons[type] ?? "•";
	}

	private getClipLabel(clip: ResolvedClip): string {
		const { asset } = clip;
		if (!asset) return "Clip";

		// Check if clip has ID (needed for AI assets)
		const clipWithId = clip as ResolvedClipWithId;
		const hasClipId = "id" in clip && typeof clipWithId.id === "string";

		// AI assets get numbered labels with prompt preview
		if (isAiAsset(asset)) {
			const number = hasClipId ? (this.options.aiAssetNumbers.get(clipWithId.id) ?? null) : null;
			const typeLabel = getAiAssetTypeLabel(asset.type);
			const prompt = asset.prompt || "";

			if (number && prompt) {
				const truncatedPrompt = prompt.substring(0, 40);
				return `${typeLabel} ${number}: ${truncatedPrompt}${prompt.length > 40 ? "..." : ""}`;
			}
			if (number) {
				return `${typeLabel} ${number}`;
			}
			// Fallback if number computation fails
			return `${typeLabel} Asset`;
		}

		// Get asset type for other checks
		const assetType = "type" in asset && typeof (asset as { type: unknown }).type === "string" ? (asset as { type: string }).type : undefined;

		// SVG special case
		if (assetType === "svg") {
			return "Shape";
		}

		if (assetType === "html5") {
			const html = "html" in asset && typeof asset.html === "string" ? asset.html : "";
			if (html !== this.html5LabelSource) {
				this.html5LabelSource = html;
				this.html5Label = truncateLabel(pageHeadline(html) ?? "HTML");
			}
			return this.html5Label;
		}

		// Its words come from parsing or transcribing the source at load, so the label names the source.
		if (assetType === "rich-caption" && "src" in asset && typeof asset.src === "string") {
			const { src } = asset;
			return `Captions · ${src.startsWith("alias://") ? src.slice("alias://".length) : fileName(src)}`;
		}

		if ("src" in asset && typeof asset.src === "string") {
			return fileName(asset.src);
		}

		if ("text" in asset && typeof asset.text === "string") {
			return truncateLabel(asset.text);
		}

		return assetType || "Clip";
	}

	public getState(): ClipState | null {
		return this.currentState;
	}

	// ========== Luma Drop Target State ==========

	/** Set this clip as a luma drop target (during luma drag) */
	public setLumaDropTarget(active: boolean): void {
		this.element.classList.toggle("ss-clip-luma-target", active);
	}

	/** Play attachment animation when luma is successfully attached */
	public playLumaAttachAnimation(): void {
		// Add animation class and remove after animation completes
		this.element.classList.add("ss-clip-luma-attached");
		setTimeout(() => {
			this.element.classList.remove("ss-clip-luma-attached");
		}, 600); // Match CSS animation duration
	}

	/** Check if this clip has an attached luma mask */
	public hasLumaMask(): boolean {
		return this.currentLumaRef !== undefined;
	}
}
