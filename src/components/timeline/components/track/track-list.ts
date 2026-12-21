import type { TrackState, ClipState } from "../../timeline.types";

import { TrackComponent, type TrackComponentOptions } from "./track-component";

/** Container for all track components with virtualization support */
export class TrackListComponent {
	public readonly element: HTMLElement;
	public readonly contentElement: HTMLElement;
	public readonly footerElement = document.createElement("div");
	private readonly trackComponents: TrackComponent[] = [];
	private readonly options: TrackComponentOptions;

	// Current state for draw
	private currentTracks: TrackState[] = [];
	private currentTimelineWidth = 0;
	private currentPixelsPerSecond = 50;
	private needsUpdate = true;
	private touchRows = false;

	// Scroll sync callback
	private onScroll?: (scrollX: number, scrollY: number) => void;

	constructor(options: TrackComponentOptions) {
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
		this.footerElement.className = "ss-timeline-footer";
		// A press on a plugin's row is the plugin's: it starts no marquee, seek or drag
		this.footerElement.addEventListener("pointerdown", event => event.stopPropagation());
		content.appendChild(this.footerElement);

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
			const trackComponent = new TrackComponent(trackIndex, this.options);
			trackComponent.setTouch(this.touchRows);
			this.trackComponents.push(trackComponent);
			this.contentElement.insertBefore(trackComponent.element, this.footerElement);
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
