import { EventEmitter } from "@core/events/event-emitter";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import { ClipSchema, EditSchema } from "@schemas";
import { audioAssetSchema, soundtrackSchema } from "@shotstack/schemas/zod";
import { z } from "zod";

import { MERGE_FIELD_TEST_PATTERN, MergeFieldService } from "./merge-field-service";

export const WHOLE_MERGE_FIELD = new RegExp(`^${MERGE_FIELD_TEST_PATTERN.source}$`, MERGE_FIELD_TEST_PATTERN.flags);

const soundtrackPreviewSchema = soundtrackSchema.extend({
	src: soundtrackSchema.shape.src.optional(),
	volume: soundtrackSchema.shape.volume.pipe(z.number().optional())
});
const linkedVolumeSoundtrackSchema = soundtrackPreviewSchema.extend({
	volume: audioAssetSchema.shape.volume.pipe(z.number()).optional()
});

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

export function resolveEnumMergeField(token: string, resolve: (token: string) => string): string | undefined {
	const value = resolve(token);
	return value === token || value === "" ? undefined : value;
}

export function safeParseSoundtrackPreview(soundtrack: z.output<typeof soundtrackSchema>, mergeFields: MergeFieldService) {
	const { src, effect, volume } = soundtrack;
	const resolve = (value: string) => mergeFields.resolve(value);
	const resolvedSrc = resolve(src);
	const hasVolumeToken = typeof volume === "string" && WHOLE_MERGE_FIELD.test(volume);
	const schema = hasVolumeToken ? linkedVolumeSoundtrackSchema : soundtrackPreviewSchema;
	return schema.safeParse({
		src: mergeFields.isMergeFieldTemplate(src) && (!resolvedSrc.trim() || mergeFields.isMergeFieldTemplate(resolvedSrc)) ? undefined : resolvedSrc,
		effect: effect && WHOLE_MERGE_FIELD.test(effect) ? resolveEnumMergeField(effect, resolve) : effect,
		volume: hasVolumeToken ? resolveEnumMergeField(volume, resolve)?.trim() || undefined : volume
	});
}

export function safeParseTemplate<T>(
	schema: z.ZodType<T>,
	input: unknown,
	resolve: (token: string) => string = token => token,
	acceptsEnumField: (path: string) => boolean = () => true
): z.ZodSafeParseResult<T> {
	const result = schema.safeParse(input);
	if (result.success) return result;

	const fields = enumMergeFields(input, result.error.issues).filter(({ path }) => acceptsEnumField(path));
	if (fields.length === 0) return result;

	const copy = structuredClone(input);
	for (const { path, token } of fields) {
		setNestedValue(copy, path, resolveEnumMergeField(token, resolve));
	}
	const parsed = schema.safeParse(copy);
	// Clipboard callers need the parsed data with the original placeholders.
	if (parsed.success) {
		for (const { path, token } of fields) setNestedValue(parsed.data, path, token);
	}
	return parsed;
}

export function safeParseEditTemplate(input: unknown) {
	let mergeFields: MergeFieldService | undefined;
	const getMergeFields = () => {
		if (!mergeFields) {
			mergeFields = new MergeFieldService(new EventEmitter());
			const merge = EditSchema.shape.merge.safeParse(getNestedValue(input, "merge"));
			if (merge.success) mergeFields.loadFromSerialized(merge.data ?? []);
		}
		return mergeFields;
	};
	const result = safeParseTemplate(
		EditSchema,
		input,
		token => getMergeFields().resolve(token),
		path => path.startsWith("timeline.tracks.") || path === "timeline.soundtrack.effect"
	);
	if (!result.success || !result.data.timeline.soundtrack) return result;

	const preview = safeParseSoundtrackPreview(result.data.timeline.soundtrack, getMergeFields());
	if (preview.success) return result;
	return {
		success: false as const,
		error: new z.ZodRealError(preview.error.issues.map(issue => ({ ...issue, path: ["timeline", "soundtrack", ...issue.path] })))
	};
}

export function parseEditTemplate(input: unknown) {
	const result = safeParseEditTemplate(input);
	if (!result.success) throw result.error;
	return result.data;
}

export function safeParseClipTemplate(clip: unknown, resolve: (token: string) => string, schema: z.ZodType = ClipSchema) {
	return safeParseTemplate(schema, clip, resolve);
}
