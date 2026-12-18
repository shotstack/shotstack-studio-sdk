/**
 * Centralized service for merge field management.
 *
 * Provides CRUD operations, string resolution, and event emission
 * for merge fields throughout the SDK.
 */

import type { EditDocument, MergeFieldBinding } from "@core/edit-document";
import { EditEvent, type EditEventMap } from "@core/events/edit-events";
import type { EventEmitter } from "@core/events/event-emitter";

import { type MergeField, type SerializedMergeField, fromSerialized, toSerialized } from "./types";

/** Regex pattern for merge field detection and extraction */
export const MERGE_FIELD_PATTERN = /\{\{\s*([A-Z_0-9]+)\s*\}\}/gi;

/** Regex pattern for testing if a string contains any merge field */
export const MERGE_FIELD_TEST_PATTERN = /\{\{\s*[A-Z_0-9]+\s*\}\}/i;

/** Where a registry keeps its fields, in the API's `merge` format */
export interface MergeFieldStore {
	get(): SerializedMergeField[] | undefined;
	set(fields: SerializedMergeField[]): void;
}

export class MergeFieldService {
	private index = new Map<string, MergeField>();
	private indexed: SerializedMergeField[] | undefined;
	private events: EventEmitter<EditEventMap>;
	private store: MergeFieldStore;

	constructor(events: EventEmitter<EditEventMap>, store: MergeFieldStore) {
		this.events = events;
		this.store = store;
	}

	/** The stored fields by name, indexed again whenever the store's array changes */
	private get fields(): Map<string, MergeField> {
		const stored = this.store.get();
		if (stored !== this.indexed) {
			this.indexed = stored;
			this.index = new Map((stored ?? []).map(field => [field.find, fromSerialized(field)]));
		}
		return this.index;
	}

	// ─── CRUD Operations ────────────────────────────────────────────────────────

	/**
	 * Register or update a merge field.
	 * @param field The merge field to register
	 * @param options.silent If true, suppresses event emission (for command-based operations)
	 */
	register(field: MergeField, options?: { silent?: boolean }): void {
		// A value that reads the same keeps its entry, and with it a number's or an object's JSON type
		if (this.fields.get(field.name)?.defaultValue !== field.defaultValue) {
			const stored = this.store.get() ?? [];
			const entry = toSerialized(field);
			const known = stored.some(({ find }) => find === field.name);
			this.store.set(known ? stored.map(existing => (existing.find === field.name ? entry : existing)) : [...stored, entry]);
		}

		if (!options?.silent) {
			this.events.emit(EditEvent.MergeFieldChanged, { fields: this.getAll() });
		}
	}

	/**
	 * Remove a merge field by name.
	 * @param name The field name to remove
	 * @param options.silent If true, suppresses event emission (for command-based operations)
	 */
	remove(name: string, options?: { silent?: boolean }): boolean {
		const stored = this.store.get() ?? [];
		const kept = stored.filter(({ find }) => find !== name);
		if (kept.length === stored.length) return false;
		this.store.set(kept);
		if (!options?.silent) {
			this.events.emit(EditEvent.MergeFieldChanged, { fields: this.getAll() });
		}
		return true;
	}

	/** Get a merge field by name */
	get(name: string): MergeField | undefined {
		return this.fields.get(name);
	}

	/** Get all registered merge fields */
	getAll(): MergeField[] {
		return Array.from(this.fields.values());
	}

	// ─── String Operations ──────────────────────────────────────────────────────

	/**
	 * Apply merge field substitutions to a string.
	 * Replaces {{ FIELD_NAME }} patterns with their default values, or with a candidate field's in place of its stored one.
	 */
	resolve(input: string, candidate?: MergeField): string {
		if (!input || (this.fields.size === 0 && !candidate)) return input;

		return input.replace(MERGE_FIELD_PATTERN, (match, fieldName: string) => {
			const field = fieldName === candidate?.name ? candidate : this.fields.get(fieldName);
			return field?.defaultValue ?? match;
		});
	}

	/**
	 * Resolve a merge field template to a numeric value.
	 * Returns the number if successful, or null if:
	 * - Input is not a merge field template
	 * - Resolved value is not a valid number
	 */
	resolveToNumber(input: string): number | null {
		if (!this.isMergeFieldTemplate(input)) return null;

		// Whole-string match only: parseFloat takes a numeric prefix, so a
		// resolved "03 image of a cat" would collapse to the number 3.
		const resolved = this.resolve(input).trim();
		if (resolved === "") return null;
		const num = Number(resolved);
		return Number.isFinite(num) ? num : null;
	}

	/**
	 * Check if a string contains unresolved merge fields.
	 * Returns true if any {{ FIELD_NAME }} patterns remain after resolution.
	 */
	hasUnresolved(input: string): boolean {
		if (!input) return false;
		const resolved = this.resolve(input);
		return MERGE_FIELD_TEST_PATTERN.test(resolved);
	}

	/**
	 * Extract the first merge field name from a string.
	 * Returns null if no merge field pattern is found.
	 */
	extractFieldName(input: string): string | null {
		if (!input) return null;
		const match = MERGE_FIELD_TEST_PATTERN.exec(input);
		if (!match) return null;

		const nameMatch = match[0].match(/\{\{\s*([A-Z_0-9]+)\s*\}\}/i);
		return nameMatch ? nameMatch[1] : null;
	}

	/** @internal Every binding in the document whose placeholder names the field */
	bindingsOf(document: EditDocument, fieldName: string): Array<[clipId: string, path: string, binding: MergeFieldBinding]> {
		return document
			.getClipIdsWithBindings()
			.flatMap(clipId =>
				[...(document.getClipBindings(clipId) ?? [])].map(([path, binding]): [string, string, MergeFieldBinding] => [clipId, path, binding])
			)
			.filter(([, , { placeholder }]) => this.extractFieldName(placeholder) === fieldName);
	}

	/** Check if a string is a merge field template (contains {{ FIELD }}) */
	isMergeFieldTemplate(input: string): boolean {
		return MERGE_FIELD_TEST_PATTERN.test(input);
	}

	/** Create a merge field template string from a field name */
	createTemplate(fieldName: string): string {
		return `{{ ${fieldName} }}`;
	}

	// ─── Serialization ──────────────────────────────────────────────────────────

	/** Export fields in Shotstack API format ({ find, replace }) */
	toSerializedArray(): SerializedMergeField[] {
		return structuredClone(this.store.get() ?? []);
	}

	// ─── Utility ────────────────────────────────────────────────────────────────

	/** Generate a unique field name with a given prefix (e.g., MEDIA_1, MEDIA_2) */
	generateUniqueName(prefix: string): string {
		const existingNames = new Set(this.fields.keys());
		let counter = 1;
		while (existingNames.has(`${prefix}_${counter}`)) {
			counter += 1;
		}
		return `${prefix}_${counter}`;
	}
}
