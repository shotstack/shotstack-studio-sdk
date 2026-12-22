import type { Rows } from "@core/layouts";
import type { PluginClipDecoration, PluginClipRow, PluginTrackDecoration, PluginTrackHeader } from "@core/plugins";

import type { TrackState, ClipState, ClipRenderer } from "../../timeline.types";
import { getTrackHeight, limitTrackHeight } from "../../timeline.types";
import { ClipComponent, drawLayers } from "../clip/clip-component";

export interface TrackComponentOptions {
	showBadges: boolean;
	onClipSelect: (trackIndex: number, clipIndex: number, addToSelection: boolean) => void;
	getClipRenderer: (type: string) => ClipRenderer | undefined;
	getClipDecorations: () => readonly Required<PluginClipDecoration>[];
	getClipRows: () => readonly Required<PluginClipRow>[];
	getTrackDecorations: () => readonly Required<PluginTrackDecoration>[];
	getTrackHeaders: () => readonly Required<PluginTrackHeader>[];
	/** Get error state for a clip (if asset failed to load) */
	getClipError?: (trackIndex: number, clipIndex: number) => { error: string; assetType: string } | null;
	/** Get generation state for a clip (while an AI asset is being generated) */
	getClipGenerationState?: (clipId: string) => { status: "generating" | "failed"; error?: string } | undefined;
	getClipCaptureProgress?: (clipId: string) => number | null;
	/** Find attached luma for a content clip via timing match (pure function) */
	findAttachedLuma?: (trackIndex: number, clipIndex: number) => { trackIndex: number; clipIndex: number } | null;
	/** Callback when mask badge is clicked on a content clip */
	onMaskClick?: (contentTrackIndex: number, contentClipIndex: number) => void;
	/** Callback when the inline ellipsis trigger on a clip is clicked */
	onMenuClick?: (trackIndex: number, clipIndex: number, anchorX: number, anchorY: number) => void;
	/** Check if attached luma is currently visible for editing */
	isLumaVisibleForEditing?: (contentTrackIndex: number, contentClipIndex: number) => boolean;
	/** Find the content clip that a luma is attached to via timing match (pure function) */
	findContentForLuma?: (lumaTrack: number, lumaClip: number) => { trackIndex: number; clipIndex: number } | null;
	/** Pre-computed AI asset numbers (map of clip ID to number) */
	aiAssetNumbers: Map<string, number>;
	/** Callback when a track's height changes via resize (no args — parent re-reads heights) */
	onHeightChange?: () => void;
}

/** Renders a single track with its clips */
export class TrackComponent {
	public readonly element: HTMLElement;
	private readonly clipComponents = new Map<string, ClipComponent>();
	private readonly decorations = new Map<Required<PluginTrackDecoration>, HTMLElement>();
	private readonly headers = new Map<Required<PluginTrackHeader>, HTMLElement>();
	private readonly headersElement = document.createElement("div");
	private readonly options: TrackComponentOptions;
	private readonly resizeHandle: HTMLElement;
	private trackIndex: number;

	// Current state for draw
	private currentTrack: TrackState | null = null;
	private currentPixelsPerSecond = 50;
	private currentHeight = 0;
	// The tallest stack of plugins' rows under one of the track's clips
	private rowsHeight = 0;
	private needsUpdate = true;

	// Per-track resize state (component-local)
	private customHeight: number | null = null;
	public isResizing = false;
	private touch = false;
	private laid: Rows["heights"] = {};

	constructor(trackIndex: number, options: TrackComponentOptions) {
		this.element = document.createElement("div");
		this.element.className = "ss-track";
		this.trackIndex = trackIndex;
		this.options = options;
		this.element.dataset["trackIndex"] = String(trackIndex);

		this.resizeHandle = document.createElement("div");
		this.resizeHandle.className = "ss-track-resize-handle";
		this.element.appendChild(this.resizeHandle);
		this.headersElement.className = "ss-track-headers";
		this.setupResizeDrag();
	}

	private setupResizeDrag(): void {
		let startY = 0;
		let startHeight = 0;

		const onPointerDown = (e: PointerEvent): void => {
			if (e.button !== 0) return;
			e.preventDefault();
			e.stopPropagation(); // Prevent InteractionController from clearing clip selection

			startY = e.clientY;
			startHeight = this.element.offsetHeight - this.rowsHeight;
			this.isResizing = true;

			this.element.classList.add("ss-track--resizing");
			this.resizeHandle.setPointerCapture(e.pointerId);
		};

		const onPointerMove = (e: PointerEvent): void => {
			if (!this.isResizing) return;

			const delta = e.clientY - startY;
			this.customHeight = limitTrackHeight(startHeight + delta, this.touch);
			this.applyHeight();
			this.options.onHeightChange?.();
		};

		const onPointerUp = (e: PointerEvent): void => {
			if (!this.isResizing) return;

			this.isResizing = false;
			this.element.classList.remove("ss-track--resizing");
			this.resizeHandle.releasePointerCapture(e.pointerId);
			this.options.onHeightChange?.();
		};

		const onDblClick = (e: MouseEvent): void => {
			e.preventDefault();
			e.stopPropagation();

			this.customHeight = null;
			this.applyHeight();
			this.options.onHeightChange?.();
		};

		this.resizeHandle.addEventListener("pointerdown", onPointerDown);
		this.resizeHandle.addEventListener("pointermove", onPointerMove);
		this.resizeHandle.addEventListener("pointerup", onPointerUp);
		this.resizeHandle.addEventListener("pointercancel", onPointerUp);
		this.resizeHandle.addEventListener("dblclick", onDblClick);
	}

	/** Get the effective height (custom override or default for asset type), with room for plugins' rows */
	public getEffectiveHeight(): number {
		const height =
			this.customHeight === null
				? getTrackHeight(this.currentTrack?.primaryAssetType ?? "default", this.touch, this.laid)
				: limitTrackHeight(this.customHeight, this.touch);
		return height + this.rowsHeight;
	}

	/** Switches between the desktop and touch row heights, with a layout's over them; `updateTrack` skips an unchanged track, so this applies the height itself */
	public setHeights(touch: boolean, laid: Rows["heights"]): void {
		this.touch = touch;
		this.laid = laid;
		this.applyHeight();
	}

	private applyHeight(): void {
		const height = this.getEffectiveHeight();
		if (height === this.currentHeight) return;
		this.element.style.height = `${height}px`;
		this.currentHeight = height;
	}

	public draw(): void {
		if (!this.needsUpdate || !this.currentTrack) {
			return; // Nothing changed, skip entirely
		}
		this.needsUpdate = false;

		const track = this.currentTrack;
		this.trackIndex = track.index;
		this.element.dataset["trackIndex"] = String(track.index);

		const processedIds = new Set<string>();

		// Update or create clips
		for (const clipState of track.clips) {
			// Check if this is an attached luma clip (luma with matching content via timing)
			const isLumaClip = clipState.config.asset?.type === "luma";
			const contentClip = isLumaClip ? this.options.findContentForLuma?.(clipState.trackIndex, clipState.clipIndex) : null;
			const isAttachedLuma = isLumaClip && contentClip !== null;

			if (isAttachedLuma && contentClip) {
				// Check if it should be visible for editing
				const isVisibleForEditing = this.options.isLumaVisibleForEditing?.(contentClip.trackIndex, contentClip.clipIndex);

				if (isVisibleForEditing) {
					// Render the luma clip (it's visible for editing)
					processedIds.add(clipState.id);

					let clipComponent = this.clipComponents.get(clipState.id);
					if (!clipComponent) {
						clipComponent = new ClipComponent(clipState, {
							showBadges: this.options.showBadges,
							onSelect: this.options.onClipSelect,
							getRenderer: this.options.getClipRenderer,
							getDecorations: this.options.getClipDecorations,
							getRows: this.options.getClipRows,
							getClipError: this.options.getClipError,
							getClipGenerationState: this.options.getClipGenerationState,
							getClipCaptureProgress: this.options.getClipCaptureProgress,
							aiAssetNumbers: this.options.aiAssetNumbers
						});
						this.clipComponents.set(clipState.id, clipComponent);
						this.element.appendChild(clipComponent.element);
					}
					clipComponent.updateClip(clipState, undefined);
				} else {
					// Hide attached luma - remove clip component if it exists
					const existingComponent = this.clipComponents.get(clipState.id);
					if (existingComponent) {
						existingComponent.dispose();
						this.clipComponents.delete(clipState.id);
					}
				}
			} else {
				// Normal clip rendering (non-luma or unattached luma)
				processedIds.add(clipState.id);

				// Check if this content clip has an attached luma (for badge display)
				const attachedLuma = this.options.findAttachedLuma?.(clipState.trackIndex, clipState.clipIndex);

				let clipComponent = this.clipComponents.get(clipState.id);
				if (!clipComponent) {
					clipComponent = new ClipComponent(clipState, {
						showBadges: this.options.showBadges,
						onSelect: this.options.onClipSelect,
						getRenderer: this.options.getClipRenderer,
						getDecorations: this.options.getClipDecorations,
						getRows: this.options.getClipRows,
						getClipError: this.options.getClipError,
						getClipGenerationState: this.options.getClipGenerationState,
						getClipCaptureProgress: this.options.getClipCaptureProgress,
						attachedLuma: attachedLuma ?? undefined,
						onMaskClick: this.options.onMaskClick,
						onMenuClick: this.options.onMenuClick,
						aiAssetNumbers: this.options.aiAssetNumbers
					});
					this.clipComponents.set(clipState.id, clipComponent);
					this.element.appendChild(clipComponent.element);
				}

				clipComponent.updateClip(clipState, attachedLuma ?? undefined);
			}
		}

		// Remove clips that no longer exist
		for (const [id, component] of this.clipComponents) {
			if (!processedIds.has(id)) {
				component.dispose();
				this.clipComponents.delete(id);
			}
		}

		// Draw all clip components
		for (const clipComponent of this.clipComponents.values()) {
			clipComponent.draw();
		}
		this.rowsHeight = Math.max(0, ...[...this.clipComponents.values()].map(clip => clip.rowsHeight));
		this.element.style.setProperty("--ss-track-rows-height", `${this.rowsHeight}px`);
		this.applyHeight();
		const drawn = { index: track.index, clips: track.clips.map(clip => clip.config) };
		drawLayers(this.decorations, this.options.getTrackDecorations(), this.element, "ss-track-decoration", drawn);
		drawLayers(this.headers, this.options.getTrackHeaders(), this.headersElement, "ss-track-header", drawn);
		if (this.headers.size === 0) this.headersElement.remove();
		// Appending it again would take the focus from a field in a cell
		else if (!this.headersElement.parentElement) this.element.append(this.headersElement);
	}

	public dispose(): void {
		for (const component of this.clipComponents.values()) {
			component.dispose();
		}
		this.clipComponents.clear();
		this.decorations.forEach((layer, decoration) => decoration.dispose(layer));
		this.headers.forEach((cell, header) => header.dispose(cell));
		this.element.remove();
	}

	/** Update track state and mark for re-render */
	public updateTrack(track: TrackState, pixelsPerSecond: number): void {
		// Only mark dirty if data actually changed (reference equality works due to TimelineStateManager caching)
		const trackChanged = track !== this.currentTrack;
		const ppsChanged = pixelsPerSecond !== this.currentPixelsPerSecond;

		if (!trackChanged && !ppsChanged) {
			return; // Nothing changed, skip update
		}

		const prevAssetType = this.currentTrack?.primaryAssetType;

		// Reset custom height when component is reassigned to a different track (pool reuse)
		if (track.index !== this.currentTrack?.index) {
			this.customHeight = null;
		}

		this.currentTrack = track;
		this.currentPixelsPerSecond = pixelsPerSecond;

		// Skip height update during resize (prevents render loop fighting drag),
		// unless the asset type genuinely changed
		if (!this.isResizing || track.primaryAssetType !== prevAssetType) {
			if (this.isResizing && track.primaryAssetType !== prevAssetType) {
				this.customHeight = null;
			}
			this.applyHeight();
		}

		if (track.primaryAssetType !== prevAssetType) {
			this.element.dataset["assetType"] = track.primaryAssetType;
		}

		this.needsUpdate = true;
	}

	/** Get the current track state */
	public getCurrentTrack(): TrackState | null {
		return this.currentTrack;
	}

	public getClipComponent(clipId: string): ClipComponent | undefined {
		return this.clipComponents.get(clipId);
	}

	public getClipAtPosition(x: number, pixelsPerSecond: number): ClipState | null {
		for (const component of this.clipComponents.values()) {
			const state = component.getState();
			if (state) {
				const clipStart = state.config.start * pixelsPerSecond;
				const clipEnd = (state.config.start + state.config.length) * pixelsPerSecond;

				if (x >= clipStart && x <= clipEnd) {
					return state;
				}
			}
		}
		return null;
	}
}
