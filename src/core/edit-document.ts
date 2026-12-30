/**
 * EditDocument - Pure data layer for Shotstack Edit JSON
 *
 * This class owns the raw Edit configuration with "auto", "end", and merge
 * field placeholders preserved. It provides CRUD operations on the document
 * structure.
 *
 * The document is the source of truth that serializes to the Shotstack Edit API.
 */

import type { Size } from "@layouts/geometry";

import { resolveGoogleFontUrl } from "./fonts/font-config";
import { keepPlaceholders, MERGE_FIELD_PATTERN, MERGE_FIELD_TEST_PATTERN } from "./merge/merge-field-service";
import { fromSerialized } from "./merge/types";
import { typedMergeValue } from "./resolver";
import type { Clip, Track, Edit, MergeField, Soundtrack } from "./schemas";
import { generateUuid, getNestedValue, setNestedValue } from "./shared/utils";

// ─── Types ────────────────────────────────────────────────────────────────────

type InternalClip = Clip & { id?: string };

export interface MergeFieldBinding {
	placeholder: string;
	resolvedValue: string;
}

/** @internal Whether a property still follows the merge field bound to it. A drag writes over the value and leaves the binding, for an undo to find. */
export function holdsBinding(value: unknown, { placeholder, resolvedValue }: MergeFieldBinding): boolean {
	return value === placeholder || value === resolvedValue || value === typedMergeValue(resolvedValue);
}

export interface ClipLookupResult {
	clip: Clip;
	trackIndex: number;
	clipIndex: number;
}

// ─── Defensive copy ─────────────────────────────────────────────────────────────

/**
 * Copy a caller-provided value before the document stores or mutates it.
 */
function ingest<T>(value: T): T {
	return structuredClone(value);
}

// ─── EditDocument Class ───────────────────────────────────────────────────────

export class EditDocument {
	private data: Edit;

	/**
	 * Merge field bindings
	 */
	private clipBindings: Map<string, Map<string, MergeFieldBinding>> = new Map();

	constructor(edit: Edit, bindings?: Map<string, Map<string, MergeFieldBinding>>) {
		this.data = ingest(edit);
		this.hydrateIds();
		if (bindings) bindings.forEach((bound, clipId) => this.setClipBindingsForClip(clipId, bound));
		else this.bindAllMergeFields();
	}

	/**
	 * Hydrate clips with unique IDs.
	 */
	private hydrateIds(): void {
		const seenClips = new Set<InternalClip>();

		for (const track of this.data.timeline.tracks) {
			for (let i = 0; i < track.clips.length; i += 1) {
				const clip = track.clips[i] as InternalClip;

				if (seenClips.has(clip)) {
					const cloned = structuredClone(clip) as InternalClip;
					cloned.id = generateUuid();
					track.clips[i] = cloned;
				} else {
					seenClips.add(clip);
					if (!clip.id) {
						clip.id = generateUuid();
					}
				}
			}
		}
	}

	// ─── Timeline Accessors ───────────────────────────────────────────────────

	/**
	 * Get the raw timeline configuration
	 */
	getTimeline(): Edit["timeline"] {
		return this.data.timeline;
	}

	/**
	 * Get timeline background color
	 */
	getBackground(): string | undefined {
		return this.data.timeline.background;
	}

	/**
	 * Get all tracks
	 */
	getTracks(): Track[] {
		return this.data.timeline.tracks;
	}

	/**
	 * Get a specific track by index
	 */
	getTrack(index: number): Track | null {
		return this.data.timeline.tracks[index] ?? null;
	}

	/**
	 * Get total number of tracks
	 */
	getTrackCount(): number {
		return this.data.timeline.tracks.length;
	}

	/**
	 * Get soundtrack configuration
	 */
	getSoundtrack(): Soundtrack | undefined {
		return this.data.timeline.soundtrack;
	}

	// ─── Clip Accessors ───────────────────────────────────────────────────────

	/**
	 * Get a specific clip by track and clip index
	 */
	getClip(trackIndex: number, clipIndex: number): Clip | null {
		const track = this.data.timeline.tracks[trackIndex];
		if (!track) return null;
		return track.clips[clipIndex] ?? null;
	}

	/**
	 * Get all clips in a track
	 */
	getClipsInTrack(trackIndex: number): Clip[] {
		const track = this.data.timeline.tracks[trackIndex];
		return track?.clips ?? [];
	}

	/**
	 * Get total number of clips across all tracks
	 */
	getClipCount(): number {
		return this.data.timeline.tracks.reduce((sum, track) => sum + track.clips.length, 0);
	}

	/**
	 * Get clip count in a specific track
	 */
	getClipCountInTrack(trackIndex: number): number {
		const track = this.data.timeline.tracks[trackIndex];
		return track?.clips.length ?? 0;
	}

	// ─── ID-Based Clip Accessors ─────────────────────────────────────────────

	/**
	 * Get a clip by its stable ID
	 */
	getClipById(clipId: string): ClipLookupResult | null {
		for (let t = 0; t < this.data.timeline.tracks.length; t += 1) {
			const clips = this.data.timeline.tracks[t].clips as InternalClip[];
			for (let c = 0; c < clips.length; c += 1) {
				if (clips[c].id === clipId) {
					return { clip: clips[c], trackIndex: t, clipIndex: c };
				}
			}
		}
		return null;
	}

	/**
	 * Update a clip by its stable ID (partial update)
	 */
	updateClipById(clipId: string, updates: Partial<Clip>): void {
		const found = this.getClipById(clipId);
		if (found) {
			Object.assign(found.clip, ingest(updates));
		}
	}

	/**
	 * Remove a clip by its stable ID
	 * @returns The removed clip, or null if not found
	 */
	removeClipById(clipId: string): Clip | null {
		const found = this.getClipById(clipId);
		if (found) {
			return this.removeClip(found.trackIndex, found.clipIndex);
		}
		return null;
	}

	/**
	 * Get the stable ID of a clip at a given position
	 */
	getClipId(trackIndex: number, clipIndex: number): string | null {
		const clip = this.getClip(trackIndex, clipIndex) as InternalClip | null;
		return clip?.id ?? null;
	}

	// ─── Output Accessors ─────────────────────────────────────────────────────

	/**
	 * Get the raw output configuration
	 */
	getOutput(): Edit["output"] {
		return this.data.output;
	}

	/**
	 * Get output size (width/height)
	 * @throws Error if size is not defined
	 */
	getSize(): Size {
		const { size } = this.data.output;
		if (!size?.width || !size?.height) {
			throw new Error("Output size is not defined");
		}
		return { width: size.width, height: size.height };
	}

	/**
	 * Get output format (mp4, gif, etc.)
	 */
	getFormat(): Edit["output"]["format"] {
		return this.data.output.format;
	}

	/**
	 * Get output FPS
	 */
	getFps(): number | undefined {
		return this.data.output.fps;
	}

	/**
	 * Get output resolution preset
	 */
	getResolution(): Edit["output"]["resolution"] {
		return this.data.output.resolution;
	}

	/**
	 * Get output aspect ratio
	 */
	getAspectRatio(): Edit["output"]["aspectRatio"] {
		return this.data.output.aspectRatio;
	}

	// ─── Merge Fields ─────────────────────────────────────────────────────────

	/**
	 * Get merge field definitions
	 */
	getMergeFields(): Edit["merge"] {
		return this.data.merge;
	}

	// ─── Track Mutations ──────────────────────────────────────────────────────

	/**
	 * Add a new track at the specified index
	 * @returns The added track
	 */
	addTrack(index: number, track?: Track): Track {
		const newTrack: Track = track ? ingest(track) : { clips: [] };
		for (const clip of newTrack.clips as InternalClip[]) {
			clip.id = this.freeId(clip.id);
			this.bindMergeFields(clip.id, clip);
		}
		this.data.timeline.tracks.splice(index, 0, newTrack);
		return newTrack;
	}

	/**
	 * Remove a track at the specified index
	 * @returns The removed track, or null if index invalid
	 */
	removeTrack(index: number): Track | null {
		if (index < 0 || index >= this.data.timeline.tracks.length) {
			return null;
		}
		const [removed] = this.data.timeline.tracks.splice(index, 1);
		removed?.clips.forEach(({ id }: InternalClip) => id && this.clipBindings.delete(id));
		return removed ?? null;
	}

	// ─── Clip Mutations ───────────────────────────────────────────────────────

	/** The id a clip comes with, unless one in the edit has it, as when a host adds a copy of a clip */
	private freeId(id?: string): string {
		return id && !this.getClipById(id) ? id : generateUuid();
	}

	/**
	 * Add a clip to a track
	 * @returns The added clip (with hydrated ID)
	 */
	addClip(trackIndex: number, clip: Clip, clipIndex?: number): Clip {
		const track = this.data.timeline.tracks[trackIndex];
		if (!track) {
			throw new Error(`Track ${trackIndex} does not exist`);
		}

		const owned = ingest(clip) as InternalClip;
		owned.id = this.freeId(owned.id);
		this.bindMergeFields(owned.id, owned);

		const insertIndex = clipIndex ?? track.clips.length;
		track.clips.splice(insertIndex, 0, owned);
		return owned;
	}

	/**
	 * Remove a clip from a track
	 * @returns The removed clip, or null if indices invalid
	 */
	removeClip(trackIndex: number, clipIndex: number): Clip | null {
		const track = this.data.timeline.tracks[trackIndex];
		if (!track || clipIndex < 0 || clipIndex >= track.clips.length) {
			return null;
		}
		const [removed] = track.clips.splice(clipIndex, 1);
		const { id } = removed as InternalClip;
		if (id) this.clipBindings.delete(id);
		return removed ?? null;
	}

	/**
	 * Update a clip's properties (partial update)
	 */
	updateClip(trackIndex: number, clipIndex: number, updates: Partial<Clip>): void {
		const clip = this.getClip(trackIndex, clipIndex);
		if (!clip) {
			throw new Error(`Clip at track ${trackIndex}, index ${clipIndex} does not exist`);
		}
		const written = ingest(updates);
		this.unbindLists(clip, written);
		this.bindMergeFields((clip as InternalClip).id, written);
		Object.assign(clip, written);
	}

	/**
	 * Replace all properties on a clip while preserving its internal ID.
	 */
	replaceClipProperties(trackIndex: number, clipIndex: number, newProperties: Partial<Clip>): void {
		const track = this.data.timeline.tracks[trackIndex];
		const existing = track?.clips[clipIndex] as (Clip & { id?: string }) | undefined;
		if (!track || !existing) {
			throw new Error(`Clip at track ${trackIndex}, index ${clipIndex} does not exist`);
		}

		const { id } = existing;
		const next = ingest(newProperties) as Clip & { id?: string };
		if (id) {
			next.id = id;
		}
		this.unbindLists(existing, next);
		this.bindMergeFields(id, next);
		track.clips[clipIndex] = next;
	}

	/**
	 * Replace a clip entirely
	 */
	replaceClip(trackIndex: number, clipIndex: number, newClip: Clip): Clip | null {
		const track = this.data.timeline.tracks[trackIndex];
		if (!track || clipIndex < 0 || clipIndex >= track.clips.length) {
			return null;
		}
		const oldClip = track.clips[clipIndex];
		track.clips[clipIndex] = ingest(newClip);
		return oldClip;
	}

	/**
	 * Move a clip to a different track and/or position, preserving its ID.
	 * @param atIndex - Index on the destination track, by default after every clip that starts at or before it
	 * @returns The moved clip, or null if source clip not found
	 */
	moveClip(fromTrackIndex: number, fromClipIndex: number, toTrackIndex: number, updates?: Partial<Clip>, atIndex?: number): Clip | null {
		// Get the source track and clip
		const fromTrack = this.data.timeline.tracks[fromTrackIndex];
		if (!fromTrack || fromClipIndex < 0 || fromClipIndex >= fromTrack.clips.length) {
			return null;
		}

		// Get destination track (create if needed)
		const toTrack = this.data.timeline.tracks[toTrackIndex];
		if (!toTrack) {
			return null;
		}

		// Remove clip from source (preserves the clip object with its ID)
		const [clip] = fromTrack.clips.splice(fromClipIndex, 1);
		if (!clip) return null;

		// Apply updates (e.g., new start time)
		if (updates) {
			const written = ingest(updates);
			this.bindMergeFields((clip as InternalClip).id, written);
			Object.assign(clip, written);
		}

		// Find insertion point based on start time
		const clipStart = typeof clip.start === "number" ? clip.start : 0;
		let insertIndex = 0;
		for (let i = 0; i < toTrack.clips.length; i += 1) {
			const existingClipStart = toTrack.clips[i].start;
			const existingStart = typeof existingClipStart === "number" ? existingClipStart : 0;
			if (clipStart < existingStart) {
				break;
			}
			insertIndex += 1;
		}

		// Insert at the correct position
		toTrack.clips.splice(atIndex ?? insertIndex, 0, clip);

		return clip;
	}

	// ─── Timeline Mutations ───────────────────────────────────────────────────

	/**
	 * Set timeline background color
	 */
	setBackground(color: string | undefined): void {
		if (color === undefined) delete this.data.timeline.background;
		else this.data.timeline.background = color;
	}

	/**
	 * Set soundtrack
	 */
	setSoundtrack(soundtrack: Soundtrack | undefined): void {
		this.data.timeline.soundtrack = soundtrack ? ingest(soundtrack) : undefined;
	}

	// ─── Font Mutations ──────────────────────────────────────────────────────

	/**
	 * Get timeline fonts
	 */
	getFonts(): Array<{ src: string }> {
		return this.data.timeline.fonts ?? [];
	}

	/**
	 * Remove a font from the timeline
	 */
	removeFont(src: string): void {
		if (this.data.timeline.fonts) {
			this.data.timeline.fonts = this.data.timeline.fonts.filter(f => f.src !== src);
		}
	}

	/** Returns the fonts it replaced. Undefined leaves the edit with no `fonts` at all. */
	replaceFonts(fonts: ReadonlyArray<{ src: string }> | undefined): Array<{ src: string }> | undefined {
		const previous = this.data.timeline.fonts;
		if (fonts) this.data.timeline.fonts = ingest([...fonts]);
		else delete this.data.timeline.fonts;
		return previous;
	}

	// ─── Output Mutations ─────────────────────────────────────────────────────

	setOutput(output: Edit["output"]): void {
		this.data.output = ingest(output);
	}

	/**
	 * Set output size
	 */
	setSize(size: Size): void {
		this.data.output.size = { width: size.width, height: size.height };
	}

	/**
	 * Set output format
	 */
	setFormat(format: Edit["output"]["format"]): void {
		this.data.output.format = format;
	}

	/**
	 * Set output FPS (must be a valid FPS value)
	 */
	setFps(fps: Edit["output"]["fps"]): void {
		this.data.output.fps = fps;
	}

	/**
	 * Set output resolution preset
	 */
	setResolution(resolution: Edit["output"]["resolution"]): void {
		this.data.output.resolution = resolution;
	}

	/**
	 * Clear output resolution preset
	 */
	clearResolution(): void {
		delete this.data.output.resolution;
	}

	/**
	 * Set output aspect ratio
	 */
	setAspectRatio(aspectRatio: Edit["output"]["aspectRatio"]): void {
		this.data.output.aspectRatio = aspectRatio;
	}

	/**
	 * Clear output aspect ratio
	 */
	clearAspectRatio(): void {
		delete this.data.output.aspectRatio;
	}

	/**
	 * Clear output size (for use when setting resolution/aspectRatio)
	 */
	clearSize(): void {
		delete this.data.output.size;
	}

	/**
	 * Set where the output is sent
	 */
	setDestinations(destinations: Edit["output"]["destinations"]): void {
		this.data.output.destinations = ingest(destinations);
	}

	// ─── Merge Field Mutations ────────────────────────────────────────────────

	/**
	 * Set merge field definitions
	 */
	setMergeFields(mergeFields: readonly MergeField[] | undefined): void {
		this.data.merge = mergeFields && ingest([...mergeFields]);
	}

	// ─── Clip Binding Management ─────────────────────────────────────────────

	/**
	 * @internal Binds every placeholder in what a clip is written with, so an edit that writes the values it shows leaves them bound.
	 * A clip that points at another finds it by its alias here, so an alias alone is written as its field's value.
	 */
	bindMergeFields(clipId: string | undefined, written: Partial<Clip>): void {
		if (!clipId) return;
		const fill = (placeholder: string, name: string): string => {
			const field = this.data.merge?.findLast(({ find }) => find.toUpperCase() === name.toUpperCase());
			return field ? fromSerialized(field).defaultValue : placeholder;
		};
		const bind = (value: unknown, path: string[]): void => {
			if (typeof value === "string" && MERGE_FIELD_TEST_PATTERN.test(value)) {
				const bound = this.getClipBinding(clipId, path.join("."));
				// The text a clip shows still holds the placeholders that no field fills
				if (bound?.resolvedValue === value && bound.placeholder !== value) return;
				const resolvedValue = value.replace(MERGE_FIELD_PATTERN, fill);
				this.setClipBinding(clipId, path.join("."), { placeholder: value, resolvedValue });
				if (path[0] === "alias") Object.assign(written, { alias: resolvedValue });
			} else if (value !== null && typeof value === "object") {
				Object.entries(value).forEach(([key, child]) => bind(child, [...path, key]));
			}
		};
		bind(written, []);
	}

	/** Gives a written list its fields back as placeholders and unbinds them, as an item can have moved: they are bound again where they stand. */
	private unbindLists(clip: InternalClip, written: Partial<Clip>): void {
		const bound = [...(this.getClipBindings(clip.id ?? "") ?? [])].flatMap(([path, binding]) => {
			const keys = path.split(".");
			const list = keys.map((_, at) => keys.slice(0, at).join(".")).find(under => Array.isArray(getNestedValue(written, under)));
			return list === undefined ? [] : [{ path, list, binding }];
		});
		if (!bound.length) return;
		const template = this.templateOf(clip);
		const shown = structuredClone(template);
		bound.forEach(({ path, binding: { placeholder, resolvedValue } }) => {
			if (getNestedValue(template, path) === placeholder) setNestedValue(shown, path, typedMergeValue(resolvedValue, path.split(".").at(-1)));
		});
		new Set(bound.map(({ list }) => list)).forEach(list => {
			const [given, seen, kept] = [written, shown, template].map(of => getNestedValue(of, list));
			setNestedValue(written, list, keepPlaceholders(given, seen, kept));
		});
		bound.forEach(({ path }) => this.removeClipBinding(clip.id!, path));
	}

	/** @internal Binds every placeholder the document holds, to its field's value as it is */
	bindAllMergeFields(): void {
		this.data.timeline.tracks.forEach(track => track.clips.forEach((clip: InternalClip) => this.bindMergeFields(clip.id, clip)));
	}

	/**
	 * Set a merge field binding for a clip property.
	 * @param clipId - The stable clip ID
	 * @param path - Property path (e.g., "asset.src")
	 * @param binding - The placeholder and resolved value
	 */
	setClipBinding(clipId: string, path: string, binding: MergeFieldBinding): void {
		let clipBindingsMap = this.clipBindings.get(clipId);
		if (!clipBindingsMap) {
			clipBindingsMap = new Map();
			this.clipBindings.set(clipId, clipBindingsMap);
		}
		clipBindingsMap.set(path, binding);
	}

	/**
	 * Get a merge field binding for a clip property.
	 * @param clipId - The stable clip ID
	 * @param path - Property path (e.g., "asset.src")
	 * @returns The binding, or undefined if not set
	 */
	getClipBinding(clipId: string, path: string): MergeFieldBinding | undefined {
		return this.clipBindings.get(clipId)?.get(path);
	}

	/**
	 * Remove a merge field binding for a clip property.
	 * @param clipId - The stable clip ID
	 * @param path - Property path (e.g., "asset.src")
	 */
	removeClipBinding(clipId: string, path: string): void {
		const clipBindingsMap = this.clipBindings.get(clipId);
		if (clipBindingsMap) {
			clipBindingsMap.delete(path);
			// Clean up empty maps
			if (clipBindingsMap.size === 0) {
				this.clipBindings.delete(clipId);
			}
		}
	}

	/**
	 * Get all bindings for a clip.
	 * @param clipId - The stable clip ID
	 * @returns Map of path → binding, or undefined if clip has no bindings
	 */
	getClipBindings(clipId: string): Map<string, MergeFieldBinding> | undefined {
		return this.clipBindings.get(clipId);
	}

	/**
	 * Set all bindings for a clip (replaces existing).
	 * @param clipId - The stable clip ID
	 * @param bindings - Map of path → binding
	 */
	setClipBindingsForClip(clipId: string, bindings: Map<string, MergeFieldBinding>): void {
		if (bindings.size === 0) {
			this.clipBindings.delete(clipId);
		} else {
			this.clipBindings.set(clipId, new Map(bindings));
		}
	}

	/**
	 * Clear all bindings for a clip.
	 * @param clipId - The stable clip ID
	 */
	clearClipBindings(clipId: string): void {
		this.clipBindings.delete(clipId);
	}

	/**
	 * Get all clip IDs that have bindings.
	 * @returns Array of clip IDs
	 */
	getClipIdsWithBindings(): string[] {
		return Array.from(this.clipBindings.keys());
	}

	// ─── Serialization ────────────────────────────────────────────────────────

	/**
	 * Export the document as raw Edit JSON (preserves "auto", "end", merge fields, aliases)
	 */
	/**
	 * Serialise the document to plain Edit JSON.
	 */
	toJSON(options?: { includeIds?: boolean }): Edit {
		const result = structuredClone(this.data);
		const includeIds = options?.includeIds ?? false;

		const fonts = result.timeline.fonts ?? [];
		const registeredSrcs = new Set(fonts.map(f => f.src));

		// Restore placeholders from document bindings before optionally stripping IDs
		for (const track of result.timeline.tracks) {
			for (const clip of track.clips) {
				this.restorePlaceholders(clip);
				if (!includeIds) {
					// Strip internal ID — render API ignores it; default keeps payloads clean.
					delete (clip as InternalClip).id;
				}

				const family = (clip.asset as { font?: { family?: string } } | undefined)?.font?.family;
				const fontSrc = family ? resolveGoogleFontUrl(family) : undefined;
				if (fontSrc && !registeredSrcs.has(fontSrc)) {
					fonts.push({ src: fontSrc });
					registeredSrcs.add(fontSrc);
				}
			}
		}

		if (fonts.length > 0) {
			result.timeline.fonts = fonts;
		}

		if (result.merge?.length === 0) {
			delete result.merge;
		}
		return result;
	}

	/** A copy of the clip as `toJSON` writes it, or null if no clip has that id */
	getTemplateClip(clipId: string): Clip | null {
		const found = this.getClipById(clipId);
		if (!found) return null;
		const clip: InternalClip = this.templateOf(found.clip);
		delete clip.id;
		return clip;
	}

	/** @internal A copy of the clip with its placeholders, which is what an undo puts back: a merge field's value can have changed by then */
	templateOf(clip: Clip): Clip {
		const copy = structuredClone(clip);
		this.restorePlaceholders(copy);
		return copy;
	}

	/** Puts the placeholders a clip still holds back into a copy of it */
	private restorePlaceholders(clip: InternalClip): void {
		if (!clip.id) return;
		this.clipBindings.get(clip.id)?.forEach((binding, path) => {
			if (holdsBinding(getNestedValue(clip, path), binding)) setNestedValue(clip, path, binding.placeholder);
		});
	}

	/**
	 * Create an EditDocument from raw Edit JSON
	 */
	static fromJSON(json: Edit): EditDocument {
		return new EditDocument(json);
	}

	/**
	 * Create a deep clone of this document
	 */
	clone(): EditDocument {
		return new EditDocument(this.data, this.clipBindings);
	}
}
