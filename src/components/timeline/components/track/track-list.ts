import type { PluginClipDecoration, PluginClipRow } from "@core/plugins";

import type { TrackState, ClipState, ClipRenderer } from "../../timeline.types";

import { TrackComponent } from "./track-component";

export interface TrackListOptions {
	showBadges: boolean;
	onClipSelect: (trackIndex: number, clipIndex: number, addToSelection: boolean) => void;
	getClipRenderer: (type: string) => ClipRenderer | undefined;
	getClipDecorations: () => readonly Required<PluginClipDecoration>[];
	getClipRows: () => readonly Required<PluginClipRow>[];
	/** Get error state for a clip (if asset failed to load) */
	getClipError?: (trackIndex: number, clipIndex: number) => { error: string; assetType: string } | null;
	/** Get generation state for a clip (while an AI asset is being generated) */
	getClipGenerationState?: (clipId: string) => { status: "generating" | "failed"; error?: string } | undefined;
	getClipCaptureProgress?: (clipId: string) => number | null;
	/** Check if content clip has an attached luma */
	hasAttachedLuma?: (trackIndex: number, clipIndex: number) => boolean;
	/** Find attached luma for a content clip via timing match */
	findAttachedLuma?: (trackIndex: number, clipIndex: number) => { trackIndex: number; clipIndex: number } | null;
	/** Callback when mask badge is clicked on a content clip */
	onMaskClick?: (contentTrackIndex: number, contentClipIndex: number) => void;
	/** Callback when the inline ellipsis trigger on a clip is clicked */
	onMenuClick?: (trackIndex: number, clipIndex: number, anchorX: number, anchorY: number) => void;
	/** Check if attached luma is currently visible for editing */
	isLumaVisibleForEditing?: (contentTrackIndex: number, contentClipIndex: number) => boolean;
	/** Find the content clip that a luma is attached to via timing match */
	findContentForLuma?: (lumaTrack: number, lumaClip: number) => { trackIndex: number; clipIndex: number } | null;
	/** Pre-computed AI asset numbers (map of clip ID to number) */
	aiAssetNumbers: Map<string, number>;
	/** Callback when any track's height changes via resize */
	onHeightChange?: () => void;
}

/** Container for all track components with virtualization support */
export class TrackListComponent {
	public readonly element: HTMLElement;
	public readonly contentElement: HTMLElement;
	private readonly trackComponents: TrackComponent[] = [];
	private readonly options: TrackListOptions;

	// Current state for draw
	private currentTracks: TrackState[] = [];
	private currentTimelineWidth = 0;
	private currentPixelsPerSecond = 50;
	private needsUpdate = true;
	private touchRows = false;

	// Scroll sync callback
	private onScroll?: (scrollX: number, scrollY: number) => void;

	constructor(options: TrackListOptions) {
		this.element = document.createElement("div");
		this.element.className = "ss-timeline-tracks";
		this.options = options;
		this.contentElement = this.buildElement();
	}

	private buildElement(): HTMLElement {
		this.element.tabIndex = 0; // Make focusable for keyboard events

		const content = document.createElement("div");
		content.className = "ss-tracks-content";
		this.element.appendChild(content);

		// Set up scroll event
		this.element.addEventListener("scroll", () => {
			this.onScroll?.(this.element.scrollLeft, this.element.scrollTop);
		});

		return content;
	}

	public draw(): void {
		if (!this.needsUpdate) {
			return; // Nothing changed, skip entirely
		}
		this.needsUpdate = false;

		const tracks = this.currentTracks;
		const pixelsPerSecond = this.currentPixelsPerSecond;

		// Set content width for scrolling
		this.contentElement.style.width = `${this.currentTimelineWidth}px`;

		// Add/remove track components as needed
		while (this.trackComponents.length < tracks.length) {
			const trackIndex = this.trackComponents.length;
			const trackComponent = new TrackComponent(trackIndex, {
				showBadges: this.options.showBadges,
				onClipSelect: this.options.onClipSelect,
				getClipRenderer: this.options.getClipRenderer,
				getClipDecorations: this.options.getClipDecorations,
				getClipRows: this.options.getClipRows,
				getClipError: this.options.getClipError,
				getClipGenerationState: this.options.getClipGenerationState,
				getClipCaptureProgress: this.options.getClipCaptureProgress,
				hasAttachedLuma: this.options.hasAttachedLuma,
				findAttachedLuma: this.options.findAttachedLuma,
				onMaskClick: this.options.onMaskClick,
				onMenuClick: this.options.onMenuClick,
				isLumaVisibleForEditing: this.options.isLumaVisibleForEditing,
				findContentForLuma: this.options.findContentForLuma,
				aiAssetNumbers: this.options.aiAssetNumbers,
				onHeightChange: this.options.onHeightChange
			});
			trackComponent.setTouch(this.touchRows);
			this.trackComponents.push(trackComponent);
			this.contentElement.appendChild(trackComponent.element);
		}

		while (this.trackComponents.length > tracks.length) {
			const trackComponent = this.trackComponents.pop();
			trackComponent?.dispose();
		}

		// Update each track and draw
		tracks.forEach((track, index) => {
			this.trackComponents[index].updateTrack(track, pixelsPerSecond);
			this.trackComponents[index].draw();
		});
	}

	public dispose(): void {
		for (const track of this.trackComponents) {
			track.dispose();
		}
		this.trackComponents.length = 0;
		this.element.remove();
	}

	public setScrollHandler(handler: (scrollX: number, scrollY: number) => void): void {
		this.onScroll = handler;
	}

	/** Update track list state and mark for re-render */
	public updateTracks(tracks: TrackState[], timelineWidth: number, pixelsPerSecond: number): void {
		this.currentTracks = tracks;
		this.currentTimelineWidth = timelineWidth;
		this.currentPixelsPerSecond = pixelsPerSecond;
		this.needsUpdate = true;
	}

	public setTouchRows(touch: boolean): void {
		this.touchRows = touch;
		for (const track of this.trackComponents) track.setTouch(touch);
	}

	/** Get effective heights for all active tracks (component-local custom heights resolved) */
	public getEffectiveHeights(): number[] {
		const count = this.currentTracks.length;
		const heights: number[] = [];
		for (let i = 0; i < count; i += 1) {
			heights.push(this.trackComponents[i].getEffectiveHeight());
		}
		return heights;
	}

	public getTrackComponent(trackIndex: number): TrackComponent | undefined {
		return this.trackComponents[trackIndex];
	}

	public findClipAtPosition(x: number, y: number, _trackHeight: number, pixelsPerSecond: number, origin: number): ClipState | null {
		const scrollY = this.element.scrollTop;
		const relativeY = y + scrollY;

		// Find track at y position using variable heights
		let currentY = 0;
		let trackIndex = -1;
		for (let i = 0; i < this.trackComponents.length; i += 1) {
			const height = this.trackComponents[i].getEffectiveHeight();

			if (relativeY >= currentY && relativeY < currentY + height) {
				trackIndex = i;
				break;
			}
			currentY += height;
		}

		if (trackIndex < 0 || trackIndex >= this.trackComponents.length) {
			return null;
		}

		const scrollX = this.element.scrollLeft;
		const relativeX = x + scrollX - origin;

		return this.trackComponents[trackIndex].getClipAtPosition(relativeX, pixelsPerSecond);
	}

	/** Get the track index at a given y position */
	public getTrackIndexAtY(y: number): number {
		const scrollY = this.element.scrollTop;
		const relativeY = y + scrollY;

		let currentY = 0;
		for (let i = 0; i < this.trackComponents.length; i += 1) {
			const height = this.trackComponents[i].getEffectiveHeight();

			if (relativeY >= currentY && relativeY < currentY + height) {
				return i;
			}
			currentY += height;
		}
		return -1;
	}

	/** Get the Y position of a track by index */
	public getTrackYPosition(trackIndex: number): number {
		let y = 0;
		for (let i = 0; i < trackIndex && i < this.trackComponents.length; i += 1) {
			y += this.trackComponents[i].getEffectiveHeight();
		}
		return y;
	}

	public getScrollPosition(): { scrollX: number; scrollY: number } {
		return {
			scrollX: this.element.scrollLeft,
			scrollY: this.element.scrollTop
		};
	}

	public setScrollPosition(scrollX: number, scrollY: number): void {
		this.element.scrollLeft = scrollX;
		this.element.scrollTop = scrollY;
	}
}
