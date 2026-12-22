import { type Seconds, sec } from "@core/timing/types";

import { isTouchPointer, viewXToTime } from "../../interaction/interaction-calculations";

/** A mark's label, or undefined to leave the ruler to the format before this one */
export type RulerFormat = (seconds: number, fps: number) => string | undefined;

interface RulerOptions {
	onSeek?: (time: Seconds) => void;
	onWheel?: (e: WheelEvent) => void;
	getOrigin?: () => number;
}

/** Time ruler component for the timeline */
export class RulerComponent {
	public readonly element: HTMLElement;
	private readonly contentElement: HTMLElement;
	private readonly options: RulerOptions;
	private currentPixelsPerSecond = 50;
	private currentDuration: Seconds = sec(60);
	private formats: readonly RulerFormat[] = [];
	private fps = 0;
	private needsRender = true;
	private scrollX = 0;
	private span: HTMLElement | null = null;

	constructor(options: RulerOptions = {}) {
		this.element = document.createElement("div");
		this.element.className = "ss-timeline-ruler";
		this.options = options;
		this.contentElement = this.buildElement();
		this.setupClickHandler();
	}

	private setupClickHandler(): void {
		this.element.addEventListener("click", this.handleClick.bind(this));
		// A touch drag never ends in a click, so a touch scrubs: seek where it lands and follow it
		this.element.addEventListener("pointerdown", e => {
			if (!isTouchPointer(e)) return;
			this.element.setPointerCapture(e.pointerId);
			this.handleClick(e);
		});
		this.element.addEventListener("pointermove", e => {
			if (isTouchPointer(e) && this.element.hasPointerCapture(e.pointerId)) this.handleClick(e);
		});
		this.element.addEventListener(
			"wheel",
			e => {
				if (this.options.onWheel) {
					this.options.onWheel(e);
				}
			},
			{ passive: true }
		);
	}

	private handleClick(e: MouseEvent): void {
		if (!this.options.onSeek) return;

		const rect = this.element.getBoundingClientRect();
		const x = e.clientX - rect.left + this.scrollX;
		const time = viewXToTime(x, this.currentPixelsPerSecond, this.options.getOrigin?.());

		this.options.onSeek(time);
	}

	private buildElement(): HTMLElement {
		const content = document.createElement("div");
		content.className = "ss-ruler-content";
		this.element.appendChild(content);
		return content;
	}

	public draw(): void {
		if (!this.needsRender) return;
		this.needsRender = false;

		const pps = this.currentPixelsPerSecond;
		const duration = this.currentDuration;

		// Calculate appropriate interval based on zoom level
		let interval = 1; // seconds
		if (pps < 20) interval = 10;
		else if (pps < 40) interval = 5;
		else if (pps < 80) interval = 2;
		else if (pps > 150) interval = 0.5;

		// Clear existing markers
		this.contentElement.replaceChildren(...(this.span ? [this.span] : []));

		const times: number[] = [];
		for (let t = 0; t <= duration; t += interval) times.push(t);
		const labels = this.labels(times);

		// Generate markers
		times.forEach((t, at) => {
			const marker = document.createElement("div");
			marker.className = "ss-ruler-marker";
			marker.style.left = `${t * pps}px`;

			const line = document.createElement("div");
			line.className = "ss-ruler-marker-line";
			marker.appendChild(line);

			const label = document.createElement("div");
			label.className = "ss-ruler-marker-label";
			label.textContent = labels[at];
			marker.appendChild(label);

			this.contentElement.appendChild(marker);

			// Add minor markers between major ones
			if (interval >= 1) {
				const minorInterval = interval / 4;
				for (let mt = t + minorInterval; mt < t + interval && mt <= duration; mt += minorInterval) {
					const minorMarker = document.createElement("div");
					minorMarker.className = "ss-ruler-marker minor";
					minorMarker.style.left = `${mt * pps}px`;

					const minorLine = document.createElement("div");
					minorLine.className = "ss-ruler-marker-line";
					minorMarker.appendChild(minorLine);

					this.contentElement.appendChild(minorMarker);
				}
			}
		});
	}

	/** All from one format, so one that fails partway leaves no label among another's */
	private labels(times: readonly number[]): string[] {
		const made = this.formats.reduceRight<string[] | null>((found, format) => {
			if (found) return found;
			const labels = times.map(time => format(time, this.fps));
			return labels.every(label => label !== undefined) ? labels : null;
		}, null);
		return made ?? times.map(this.formatTime);
	}

	/** Update ruler parameters and mark for re-render */
	public updateRuler(pixelsPerSecond: number, duration: Seconds, formats: readonly RulerFormat[], fps: number): void {
		const sameFormats = formats.length === this.formats.length && formats.every((format, at) => format === this.formats[at]);
		if (pixelsPerSecond === this.currentPixelsPerSecond && duration === this.currentDuration && sameFormats && fps === this.fps) {
			return;
		}

		this.formats = formats;
		this.fps = fps;
		this.currentPixelsPerSecond = pixelsPerSecond;
		this.currentDuration = duration;
		this.needsRender = true;
	}

	private formatTime(seconds: number): string {
		const mins = Math.floor(seconds / 60);
		const secs = Math.floor(seconds % 60);
		if (mins > 0) {
			return `${mins}:${secs.toString().padStart(2, "0")}`;
		}
		return `${secs}s`;
	}

	/** Marks where a clip sits, on the ticks' own scale; null hides it. Created on first use, so an unmarked ruler has no span element. */
	public setSpan(span: { start: number; length: number; color: string } | null): void {
		if (!span && !this.span) return;
		if (!this.span) {
			this.span = document.createElement("div");
			this.span.className = "ss-ruler-span";
			this.contentElement.append(this.span);
		}
		this.span.hidden = !span;
		if (!span) return;
		this.span.style.setProperty("--ss-span-start", String(span.start));
		this.span.style.setProperty("--ss-span-length", String(span.length));
		this.span.style.setProperty("--clip-border", span.color);
	}

	public syncScroll(scrollX: number): void {
		this.scrollX = scrollX;
		this.contentElement.style.transform = `translateX(${-scrollX}px)`;
	}

	public dispose(): void {
		this.element.remove();
	}
}
