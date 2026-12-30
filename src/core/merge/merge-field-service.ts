/**
 * Centralized service for merge field management.
 *
 * Provides CRUD operations and string resolution for merge fields
 * throughout the SDK.
 */

import type { EditDocument, MergeFieldBinding } from "@core/edit-document";
import { getNestedValue } from "@core/shared/utils";

import { type MergeField, type SerializedMergeField, fromSerialized, toSerialized } from "./types";

/** Regex pattern for merge field detection and extraction */
export const MERGE_FIELD_PATTERN = /\{\{\s*([A-Z_0-9]+)\s*\}\}/gi;

/** Regex pattern for testing if a string contains any merge field */
export const MERGE_FIELD_TEST_PATTERN = /\{\{\s*[A-Z_0-9]+\s*\}\}/i;

const names = (text: string, fieldName: string): boolean => [...text.matchAll(MERGE_FIELD_PATTERN)].some(([, name]) => name === fieldName);

/**
 * @internal The updates with each value still as `shown` put back to the placeholder `written` for it, so changing one property leaves its neighbours bound.
 * A field in a list goes with its item: it isn't put back on an item of another type, or where the list has it already.
 */
export function keepPlaceholders<T>(updates: T, shown: unknown, written: unknown, list = ""): T {
	if (typeof written === "string") {
		const isKept = updates === shown && MERGE_FIELD_TEST_PATTERN.test(written) && !list.includes(JSON.stringify(written));
		return isKept ? (written as T) : updates;
	}
	if (!updates || typeof updates !== "object" || !written || typeof written !== "object") return updates;
	const isList = Array.isArray(updates);
	const within = list || (isList ? JSON.stringify(updates) : "");
	const kept = Object.entries(updates).map(([key, value]) => {
		const was = Reflect.get(written, key);
		const isOther = isList && Reflect.get(Object(value), "type") !== Reflect.get(Object(was), "type");
		return [key, isOther ? value : keepPlaceholders(value, Reflect.get(Object(shown), key), was, within)];
	});
	return (isList ? kept.map(([, value]) => value) : Object.fromEntries(kept)) as T;
}

/** Where a registry keeps its fields, in the API's `merge` format */
export interface MergeFieldStore {
	get(): SerializedMergeField[] | undefined;
	set(fields: SerializedMergeField[]): void;
}

export class MergeFieldService {
	private index = new Map<string, MergeField>();
	private indexed: SerializedMergeField[] | undefined;

	constructor(private readonly store: MergeFieldStore) {}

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

	/** Register or update a merge field. */
	register(field: MergeField): void {
		// A value that reads the same keeps its entry, and with it a number's or an object's JSON type
		if (this.fields.get(field.name)?.defaultValue === field.defaultValue) return;
		const stored = this.store.get() ?? [];
		const entry = toSerialized(field);
		const known = stored.some(({ find }) => find === field.name);
		this.store.set(known ? stored.map(existing => (existing.find === field.name ? entry : existing)) : [...stored, entry]);
	}

	/** Remove a merge field by name. */
	remove(name: string): void {
		const stored = this.store.get() ?? [];
		const kept = stored.filter(({ find }) => find !== name);
		if (kept.length !== stored.length) this.store.set(kept);
	}

	/** @internal Gives a field the entry and the place it has in an earlier list, or takes it out if it has none there. The others keep what they hold. */
	putBack(name: string, earlier: SerializedMergeField[] | undefined): void {
		const fields = (this.store.get() ?? []).filter(({ find }) => find !== name);
		earlier?.forEach((field, at) => {
			if (field.find === name) fields.splice(at, 0, field);
		});
		this.store.set(fields);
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
			.filter(([, , { placeholder }]) => names(placeholder, fieldName));
	}

	/** @internal Whether the output or the timeline's own settings name the field. No binding tells of those. */
	isInSettings(document: EditDocument, fieldName: string): boolean {
		return names(JSON.stringify([{ ...document.getTimeline(), tracks: [] }, document.getOutput()]), fieldName);
	}

	/** @internal Records what each placeholder shows, after an undo or a redo puts some back: the next edit unbinds a property that shows anything else */
	refreshBindings(document: EditDocument): void {
		document.getClipIdsWithBindings().forEach(clipId => {
			const clip = document.getClipById(clipId)?.clip;
			document.getClipBindings(clipId)?.forEach((binding, path) => {
				if (getNestedValue(clip, path) !== binding.placeholder) return;
				document.setClipBinding(clipId, path, { ...binding, resolvedValue: this.resolve(binding.placeholder) });
			});
		});
	}

	/** Check if a string is a merge field template (contains {{ FIELD }}) */
	isMergeFieldTemplate(input: string): boolean {
		return MERGE_FIELD_TEST_PATTERN.test(input);
	}

	/** Create a merge field template string from a field name */
	createTemplate(fieldName: string): string {
		return `{{ ${fieldName} }}`;
	}
}
