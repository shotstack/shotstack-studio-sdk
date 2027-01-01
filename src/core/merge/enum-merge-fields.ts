import { EventEmitter } from "@core/events/event-emitter";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import { ClipSchema, EditSchema, type Clip, type ResolvedClip } from "@schemas";
import type { z } from "zod";

import { MERGE_FIELD_TEST_PATTERN, MergeFieldService } from "./merge-field-service";

export const WHOLE_MERGE_FIELD = new RegExp(`^${MERGE_FIELD_TEST_PATTERN.source}$`, MERGE_FIELD_TEST_PATTERN.flags);

function enumMergeFields(input: unknown, issues: z.core.$ZodIssue[], parent: PropertyKey[] = []): { path: string; token: string }[] {
	return issues.flatMap(issue => {
		const keys = [...parent, ...issue.path];
		const path = keys.join(".");
		if (issue.code === "invalid_union") {
			// A union branch can contain enum fields, as tween arrays do.
			return issue.errors.flatMap(branch => enumMergeFields(input, branch, keys)).filter(field => field.path !== path);
		}
		if (issue.code !== "invalid_value" || typeof keys.at(-1) !== "string" || !issue.values.every(value => typeof value === "string")) return [];

		const token = getNestedValue(input, path);
		return typeof token === "string" && WHOLE_MERGE_FIELD.test(token) ? [{ path, token }] : [];
	});
}

export function clipEnumMergeFields(clip: unknown): { path: string; token: string }[] {
	const result = ClipSchema.safeParse(clip);
	return result.success ? [] : enumMergeFields(clip, result.error.issues);
}

export function cloneClipWithEnumMergeFields(clip: ResolvedClip, documentClip: Clip | null): ResolvedClip {
	const copy = structuredClone(clip);
	for (const { path, token } of clipEnumMergeFields(documentClip)) {
		setNestedValue(copy, path, token);
	}
	return copy;
}

export function resolveEnumMergeField(token: string, resolve: (token: string) => string): string | undefined {
	const value = resolve(token);
	return value === token || value === "" ? undefined : value;
}

function safeParseTemplate<T>(schema: z.ZodType<T>, input: unknown, resolve: (token: string) => string, prefix = ""): z.ZodSafeParseResult<T> {
	const result = schema.safeParse(input);
	if (result.success) return result;

	const fields = enumMergeFields(input, result.error.issues).filter(({ path }) => path.startsWith(prefix));
	if (fields.length === 0) return result;

	const copy = structuredClone(input);
	for (const { path, token } of fields) {
		setNestedValue(copy, path, resolveEnumMergeField(token, resolve));
	}
	return schema.safeParse(copy);
}

export function safeParseEditTemplate(input: unknown) {
	let mergeFields: MergeFieldService | undefined;
	return safeParseTemplate(
		EditSchema,
		input,
		token => {
			if (!mergeFields) {
				mergeFields = new MergeFieldService(new EventEmitter());
				const merge = EditSchema.shape.merge.safeParse(getNestedValue(input, "merge"));
				if (merge.success) mergeFields.loadFromSerialized(merge.data ?? []);
			}
			return mergeFields.resolve(token);
		},
		"timeline.tracks."
	);
}

export function parseEditTemplate(input: unknown) {
	const result = safeParseEditTemplate(input);
	if (!result.success) throw result.error;
	return result.data;
}

export function safeParseClipTemplate(clip: unknown, resolve: (token: string) => string, schema: z.ZodType = ClipSchema) {
	return safeParseTemplate(schema, clip, resolve);
}
