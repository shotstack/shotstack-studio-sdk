/**
 * OutputSettingsManager - Manages output configuration (size, fps, format, resolution, etc.)
 * Handles validation, state updates, document sync, and event emission.
 */

import { EditEvent } from "@core/events/edit-events";
import type { Destination } from "@core/schemas";
import {
	DestinationSchema,
	OutputAspectRatioSchema,
	OutputFormatSchema,
	OutputFpsSchema,
	OutputResolutionSchema,
	OutputSizeSchema
} from "@core/schemas";
import type { Size } from "@layouts/geometry";

import type { Edit } from "./edit-session";
import { same } from "./transactions";

// ─── Resolution Preset Dimensions ─────────────────────────────────────────────

/**
 * Base dimensions for each resolution preset (16:9 aspect ratio)
 */
const RESOLUTION_DIMENSIONS: Record<string, { width: number; height: number }> = {
	preview: { width: 512, height: 288 },
	mobile: { width: 640, height: 360 },
	sd: { width: 1024, height: 576 },
	hd: { width: 1280, height: 720 },
	"1080": { width: 1920, height: 1080 },
	"4k": { width: 3840, height: 2160 }
};

/**
 * Calculate output size from resolution preset and aspect ratio.
 * Resolution defines the base dimensions (16:9), aspectRatio transforms them.
 */
export function calculateSizeFromPreset(resolution: string, aspectRatio: string = "16:9"): Size {
	const base = RESOLUTION_DIMENSIONS[resolution];
	if (!base) {
		throw new Error(`Unknown resolution: ${resolution}`);
	}

	// Apply aspect ratio transformation
	// Base dimensions are 16:9, so we transform to the target aspect ratio
	switch (aspectRatio) {
		case "16:9":
			return { width: base.width, height: base.height };
		case "9:16":
			// Flip width and height for vertical orientation
			return { width: base.height, height: base.width };
		case "1:1":
			// Square - use height as base dimension
			return { width: base.height, height: base.height };
		case "4:5":
			// Short vertical - maintain height, adjust width to 4:5 ratio
			return { width: Math.round((base.height * 4) / 5), height: base.height };
		case "4:3":
			// Legacy TV - maintain height, adjust width to 4:3 ratio
			return { width: Math.round((base.height * 4) / 3), height: base.height };
		default:
			throw new Error(`Unknown aspectRatio: ${aspectRatio}`);
	}
}

// ─── OutputSettingsManager ────────────────────────────────────────────────────

export class OutputSettingsManager {
	constructor(private readonly edit: Edit) {}

	/** What puts every setting back as it is, as setting one can clear another */
	keep(): () => void {
		const { size } = this.edit;
		const kept = structuredClone(this.edit.getDocument()!.getOutput());
		const resolved = structuredClone(this.edit.getResolvedEdit().output);
		return () => {
			const doc = this.edit.getDocument()!;
			const { fps, format, resolution, aspectRatio, destinations } = doc.getOutput();
			doc.setOutput(kept);
			this.edit.getResolvedEdit().output = resolved;

			const events = this.edit.getInternalEvents();
			if (fps !== kept.fps) events.emit(EditEvent.OutputFpsChanged, { fps: this.getFps() });
			if (format !== kept.format) events.emit(EditEvent.OutputFormatChanged, { format: resolved.format });
			if (resolution !== kept.resolution) events.emit(EditEvent.OutputResolutionChanged, { resolution: resolved.resolution });
			if (aspectRatio !== kept.aspectRatio) events.emit(EditEvent.OutputAspectRatioChanged, { aspectRatio: resolved.aspectRatio });
			if (!same(destinations, kept.destinations)) events.emit(EditEvent.OutputDestinationsChanged, { destinations: this.getDestinations() });
			if (size.width === this.edit.size.width && size.height === this.edit.size.height) return;
			this.edit.size = size;
			this.edit.updateCanvasForSize();
			events.emit(EditEvent.OutputResized, size);
		};
	}

	// ─── Size ─────────────────────────────────────────────────────────────────

	/**
	 * Set output size (internal - called by SetOutputSizeCommand).
	 */
	setSize(width: number, height: number): void {
		OutputSizeSchema.parse({ width, height });

		const size: Size = { width, height };
		this.edit.size = size;

		const resolvedEdit = this.edit.getResolvedEdit();
		if (resolvedEdit) {
			resolvedEdit.output = {
				...resolvedEdit.output,
				size
			};
			// Clear resolution/aspectRatio (mutually exclusive with custom size)
			delete resolvedEdit.output.resolution;
			delete resolvedEdit.output.aspectRatio;
		}

		// Sync with document layer
		const doc = this.edit.getDocument();
		doc?.setSize(size);
		doc?.clearResolution();
		doc?.clearAspectRatio();

		this.edit.updateCanvasForSize();

		this.edit.getInternalEvents().emit(EditEvent.OutputResized, size);
		// Note: emitEditChanged is handled by executeCommand
	}

	getSize(): Size {
		return this.edit.size;
	}

	// ─── FPS ──────────────────────────────────────────────────────────────────

	/**
	 * Set output FPS (internal - called by SetOutputFpsCommand).
	 */
	setFps(fps: number): void {
		const validated = OutputFpsSchema.parse(fps);

		const resolvedEdit = this.edit.getResolvedEdit();
		if (resolvedEdit) {
			resolvedEdit.output = {
				...resolvedEdit.output,
				fps: validated
			};
		}

		// Sync with document layer
		this.edit.getDocument()?.setFps(validated);

		this.edit.getInternalEvents().emit(EditEvent.OutputFpsChanged, { fps });
		// Note: emitEditChanged is handled by executeCommand
	}

	getFps(): number {
		const output = this.edit.getResolvedEdit()?.output;
		// The render's defaults, so the preview and the render step through the same frames.
		return output?.fps ?? (output?.resolution === "preview" ? 12 : 25);
	}

	// ─── Format ───────────────────────────────────────────────────────────────

	setFormat(format: string): void {
		const validated = OutputFormatSchema.parse(format);

		const resolvedEdit = this.edit.getResolvedEdit();
		if (resolvedEdit) {
			resolvedEdit.output = {
				...resolvedEdit.output,
				format: validated
			};
		}

		// Sync with document layer
		this.edit.getDocument()?.setFormat(validated);

		this.edit.getInternalEvents().emit(EditEvent.OutputFormatChanged, { format: validated });
	}

	getFormat(): string {
		return this.edit.getResolvedEdit()?.output?.format ?? "mp4";
	}

	// ─── Destinations ─────────────────────────────────────────────────────────

	setDestinations(destinations: Destination[]): void {
		const validated = DestinationSchema.array().parse(destinations);

		const resolvedEdit = this.edit.getResolvedEdit();
		if (resolvedEdit) {
			resolvedEdit.output = {
				...resolvedEdit.output,
				destinations: validated
			};
		}

		// Sync with document layer
		this.edit.getDocument()?.setDestinations(validated);

		this.edit.getInternalEvents().emit(EditEvent.OutputDestinationsChanged, { destinations: validated });
	}

	getDestinations(): Destination[] {
		return this.edit.getDocument()?.getOutput().destinations ?? [];
	}

	// ─── Resolution ───────────────────────────────────────────────────────────

	setResolution(resolution: string): void {
		// Schema is optional in output, but required here — parse validates, ! narrows
		const validatedResolution = OutputResolutionSchema.parse(resolution)!;
		const resolvedEdit = this.edit.getResolvedEdit();
		const aspectRatio = resolvedEdit?.output?.aspectRatio ?? "16:9";
		const newSize = calculateSizeFromPreset(validatedResolution, aspectRatio);

		// Update runtime state
		this.edit.size = newSize;

		if (resolvedEdit) {
			resolvedEdit.output = {
				...resolvedEdit.output,
				resolution: validatedResolution
			};
			// Clear custom size (mutually exclusive with resolution/aspectRatio)
			delete resolvedEdit.output.size;
		}

		// Sync with document layer (size is cleared for mutual exclusivity)
		const doc = this.edit.getDocument();
		doc?.setResolution(validatedResolution);
		doc?.clearSize();

		this.edit.updateCanvasForSize();

		this.edit.getInternalEvents().emit(EditEvent.OutputResolutionChanged, { resolution: validatedResolution });
		this.edit.getInternalEvents().emit(EditEvent.OutputResized, { width: newSize.width, height: newSize.height });
	}

	getResolution(): string | undefined {
		return this.edit.getResolvedEdit()?.output?.resolution;
	}

	// ─── Aspect Ratio ─────────────────────────────────────────────────────────

	setAspectRatio(aspectRatio: string): void {
		// Schema is optional in output, but required here — parse validates, ! narrows
		const validatedAspectRatio = OutputAspectRatioSchema.parse(aspectRatio)!;
		const resolvedEdit = this.edit.getResolvedEdit();
		const resolution = resolvedEdit?.output?.resolution;

		if (!resolution) {
			// If no resolution is set, just store the aspectRatio without recalculating size
			if (resolvedEdit) {
				resolvedEdit.output = {
					...resolvedEdit.output,
					aspectRatio: validatedAspectRatio
				};
			}
			this.edit.getDocument()?.setAspectRatio(validatedAspectRatio);
			this.edit.getInternalEvents().emit(EditEvent.OutputAspectRatioChanged, { aspectRatio: validatedAspectRatio });
			return;
		}

		// Recalculate size based on current resolution and new aspectRatio
		const newSize = calculateSizeFromPreset(resolution, validatedAspectRatio);

		// Update runtime state
		this.edit.size = newSize;

		if (resolvedEdit) {
			resolvedEdit.output = {
				...resolvedEdit.output,
				aspectRatio: validatedAspectRatio
			};
			// Clear custom size (mutually exclusive with resolution/aspectRatio)
			delete resolvedEdit.output.size;
		}

		// Sync with document layer (size is cleared for mutual exclusivity)
		const doc = this.edit.getDocument();
		doc?.setAspectRatio(validatedAspectRatio);
		doc?.clearSize();

		this.edit.updateCanvasForSize();

		this.edit.getInternalEvents().emit(EditEvent.OutputAspectRatioChanged, { aspectRatio: validatedAspectRatio });
		this.edit.getInternalEvents().emit(EditEvent.OutputResized, { width: newSize.width, height: newSize.height });
	}

	getAspectRatio(): string | undefined {
		return this.edit.getResolvedEdit()?.output?.aspectRatio;
	}
}
