/**
 * Merge field replacement utility for Shotstack Studio SDK.
 * Applies merge field substitutions to entire data structures.
 * @internal
 */

import { typedMergeValue } from "@core/resolver";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import { EditSchema } from "@schemas";
import type { z } from "zod";

import { MERGE_FIELD_TEST_PATTERN, MergeFieldService } from "./merge-field-service";
import type { SerializedMergeField } from "./types";

/**
 * Escapes special regex characters in a string.
 */
function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceMergeFieldsRecursive<T>(obj: T, fields: SerializedMergeField[]): T {
	if (typeof obj === "string") {
		let result: string = obj;
		for (const { find, replace } of fields) {
			// Convert replace value to string (handles unknown type from external schema)
			const replaceStr = typeof replace === "string" ? replace : JSON.stringify(replace);
			result = result.replace(new RegExp(`\\{\\{\\s*${escapeRegExp(find)}\\s*\\}\\}`, "gi"), replaceStr);
		}
		return result as unknown as T;
	}

	if (Array.isArray(obj)) {
		return obj.map(item => replaceMergeFieldsRecursive(item, fields)) as unknown as T;
	}

	if (obj !== null && typeof obj === "object") {
		const result = obj as Record<string, unknown>;
		for (const key of Object.keys(result)) {
			result[key] = replaceMergeFieldsRecursive(result[key], fields);
		}
	}

	return obj;
}

/**
 * Applies merge field replacements to any data structure.
 * Recursively traverses objects and arrays, replacing placeholders in strings.
 *
 * @param data - The data structure to process
 * @param mergeFields - Array of { find, replace } pairs
 * @returns A deep clone of the data with all merge fields replaced
 */
export function applyMergeFields<T>(data: T, mergeFields: SerializedMergeField[]): T {
	if (!mergeFields?.length) return data;
	return replaceMergeFieldsRecursive(structuredClone(data), mergeFields);
}

/** Where a value is refused. One of several kinds is refused as each of them, at paths inside it. */
const refusedPaths = (issue: z.core.$ZodIssue, under: PropertyKey[] = []): string[] => {
	const path = [...under, ...issue.path];
	const inside = issue.code === "invalid_union" ? issue.errors.flat().flatMap(within => refusedPaths(within, path)) : [];
	return [path.join("."), ...inside];
};

/**
 * @internal Checks a value as a render does, with the values of the `merge` fields in it. A placeholder that the schema takes stays, as its field can still be blank.
 * `checked` is what the schema was given in the end, and `data` holds every placeholder. `filled` has those put in so far.
 */
export function checkMerged<T extends z.ZodType>(
	schema: T,
	checked: unknown,
	merge: unknown,
	filled: ReadonlyMap<string, string> = new Map()
): z.ZodSafeParseResult<z.output<T>> & { checked: unknown } {
	const result = schema.safeParse(checked);
	const held = (result.error?.issues ?? [])
		.flatMap(issue => refusedPaths(issue))
		.map(path => [path, getNestedValue(checked, path)] as const)
		.filter((at): at is [string, string] => !filled.has(at[0]) && typeof at[1] === "string" && MERGE_FIELD_TEST_PATTERN.test(at[1]));
	if (!held.length) {
		filled.forEach((placeholder, path) => setNestedValue(result.data, path, placeholder));
		return { ...result, checked };
	}
	const { data } = EditSchema.shape.merge.safeParse(merge);
	const fields = new MergeFieldService({ get: () => data, set: () => {} });
	const next = structuredClone(checked);
	held.forEach(([path, placeholder]) => {
		// The resolver goes by a list's name for what is in it
		const key = path.split(".").findLast(part => Number.isNaN(Number(part)));
		setNestedValue(next, path, typedMergeValue(fields.resolve(placeholder), key));
	});
	return checkMerged(schema, next, merge, new Map([...filled, ...held]));
}
