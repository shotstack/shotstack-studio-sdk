import { SetMergeFieldCommand } from "./commands/set-merge-field-command";
import { CommandNoop, type CommandResult } from "./commands/types";
import { Edit } from "./edit-session";
import { EditEvent } from "./events/edit-events";
import { parseFontFamily } from "./fonts/font-config";
import type { MergeFieldService } from "./merge";
import { ClipSchema, type Clip, type RichTextAsset, type TextAsset } from "./schemas";
import { getNestedValue, setNestedValue } from "./shared/utils";

/**
 * Type guard for empty TextAsset (used as shape).
 */
function isEmptyTextAsset(asset: unknown): asset is TextAsset {
	if (typeof asset !== "object" || asset === null) return false;
	const a = asset as { type?: string; text?: string };
	return a.type === "text" && (!a.text || a.text.trim() === "");
}

/**
 * Escape a string for use in XML/SVG attribute values.
 */
function escapeXmlAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/**
 * Build raw SVG markup from empty text asset properties.
 */
function buildSvgMarkup(textAsset: TextAsset): string {
	const width = textAsset.width ?? 100;
	const height = textAsset.height ?? 100;
	const fillColor = escapeXmlAttr(textAsset.background?.color ?? "#000000");
	const fillOpacity = textAsset.background?.opacity ?? 1;
	const borderRadius = textAsset.background?.borderRadius ?? 0;

	const rectAttrs: string[] = [`width="${width}"`, `height="${height}"`, `fill="${fillColor}"`];

	if (fillOpacity !== 1) {
		rectAttrs.push(`fill-opacity="${fillOpacity}"`);
	}

	if (borderRadius > 0) {
		rectAttrs.push(`rx="${borderRadius}"`, `ry="${borderRadius}"`);
	}

	if (textAsset.stroke?.width && textAsset.stroke.width > 0) {
		const strokeColor = escapeXmlAttr(textAsset.stroke.color ?? "#000000");
		rectAttrs.push(`stroke="${strokeColor}"`);
		rectAttrs.push(`stroke-width="${textAsset.stroke.width}"`);
	}

	return `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"><rect ${rectAttrs.join(" ")}/></svg>`;
}

/**
 * Convert an empty TextAsset clip to an SvgAsset clip (on raw JSON).
 */
function convertEmptyTextClipToSvg(clip: Clip): Clip {
	const textAsset = clip.asset as TextAsset;
	const svgMarkup = buildSvgMarkup(textAsset);

	// Build new clip with SVG asset
	const newClip: Clip = {
		...clip,
		asset: {
			type: "svg",
			src: svgMarkup
		}
	};

	// Move width/height from asset to clip level
	if (textAsset.width !== undefined && newClip.width === undefined) {
		newClip.width = textAsset.width;
	}
	if (textAsset.height !== undefined && newClip.height === undefined) {
		newClip.height = textAsset.height;
	}

	return newClip;
}

/**
 * Extended Edit with Shotstack-specific capabilities.
 *
 * This class is for Shotstack products only.
 * External SDK consumers should use the base `Edit` class.
 */
export class ShotstackEdit extends Edit {
	// ─── Merge Field API ───────────────────────────────────────────────────────

	/**
	 * Merge field service for managing dynamic content placeholders.
	 * Use this to register, update, and query merge fields in templates.
	 */
	public get mergeFields(): MergeFieldService {
		return this.mergeFieldService;
	}

	/**
	 * Apply a merge field to a clip property.
	 */
	public applyMergeField(clipId: string, propertyPath: string, fieldName: string, value: string, originalValue?: string): Promise<CommandResult> {
		const resolvedClip = this.getResolvedClipById(clipId);
		const currentValue = resolvedClip ? getNestedValue(resolvedClip, propertyPath) : null;
		const previousValue = originalValue ?? (currentValue != null ? String(currentValue) : "");

		// Check if there's already a merge field on this property
		const templateClip = this.getTemplateClipById(clipId);
		const templateValue = templateClip ? getNestedValue(templateClip, propertyPath) : null;
		const previousFieldName = typeof templateValue === "string" ? this.mergeFieldService.extractFieldName(templateValue) : null;

		const command = new SetMergeFieldCommand(clipId, propertyPath, fieldName, previousFieldName, previousValue, value);
		return this.executeCommand(command);
	}

	/**
	 * Remove a merge field from a clip property, restoring the original value.
	 */
	public removeMergeField(clipId: string, propertyPath: string, restoreValue: string): Promise<CommandResult> {
		const currentFieldName = this.getMergeFieldForProperty(clipId, propertyPath);
		if (!currentFieldName) return Promise.resolve(CommandNoop("No merge field on this property"));

		const command = new SetMergeFieldCommand(clipId, propertyPath, null, currentFieldName, restoreValue, restoreValue);
		return this.executeCommand(command);
	}

	/**
	 * Get the merge field name for a clip property, if any.
	 */
	public getMergeFieldForProperty(clipId: string, propertyPath: string): string | null {
		const templateClip = this.getTemplateClipById(clipId);
		if (!templateClip) return null;

		const value = getNestedValue(templateClip, propertyPath);
		if (typeof value === "string") return this.mergeFieldService.extractFieldName(value);
		return null;
	}

	/**
	 * Update the placeholder value of a merge field.
	 */
	public updateMergeFieldValueLive(fieldName: string, newValue: string): CommandResult {
		if (!this.mergeFieldService.get(fieldName)) return CommandNoop(`No merge field "${fieldName}"`);
		try {
			return this.writeMergeValue(fieldName, newValue);
		} catch (error) {
			// Inputs call this as the user types, so a plugin that fails refuses the value rather than throwing into them
			console.warn("Kept the previous merge value after a plugin failed:", error);
			return CommandNoop(error instanceof Error ? error.message : String(error));
		}
	}

	/** Sets a merge field's value, adding the field when it's missing. It lands at once, and undo leaves it alone. */
	public setMergeFieldValue(fieldName: string, value: string): CommandResult {
		return this.writeMergeValue(fieldName, value);
	}

	/**
	 * Check if a merge field is used for asset.src in any clip.
	 * Used by UI to determine if URL validation should be applied.
	 */
	public isSrcMergeField(fieldName: string): boolean {
		for (const [clipId, player] of this.getPlayerMap()) {
			if (player.clipId) {
				const templateClip = this.getTemplateClipById(clipId);
				if (templateClip) {
					const assetType = (templateClip.asset as { type?: string })?.type;
					const isUrlBasedAsset = assetType === "image" || assetType === "video" || assetType === "audio";
					if (isUrlBasedAsset) {
						const usageInfo = this.getMergeFieldUsage(templateClip, fieldName);
						if (usageInfo.used && usageInfo.isSrcField) {
							return true;
						}
					}
				}
			}
		}
		return false;
	}

	/**
	 * Check if a value is type-compatible with all properties a merge field is bound to.
	 * Resolves each bound clip with the candidate value, which is never stored, and validates
	 * against ClipSchema — the same Zod schema used at load time.
	 */
	public validateMergeFieldValue(fieldName: string, value: string): string | null {
		const document = this.getDocument();
		if (!document) return null;

		const field = this.mergeFieldService.get(fieldName);
		if (!field) return null;

		const candidate = { ...field, defaultValue: value };
		for (const clipId of document.getClipIdsWithBindings()) {
			const bindings = document.getClipBindings(clipId);
			if (bindings && this.clipUsesField(bindings, fieldName)) {
				const lookup = document.getClipById(clipId);
				if (lookup) {
					// Build a validation clip by resolving bindings directly.
					// Each binding has a placeholder (e.g. "{{ START }}") — resolve it
					// with the candidate value and set the raw string on the clip.
					// ClipSchema's z.preprocess handles type coercion (string → number, etc.) during safeParse.
					const clipForValidation = structuredClone(lookup.clip) as Record<string, unknown>;
					for (const [path, binding] of bindings) {
						const resolved = this.mergeFieldService.resolve(binding.placeholder, candidate);
						setNestedValue(clipForValidation, path, resolved);
					}

					delete clipForValidation["id"];
					const result = ClipSchema.safeParse(clipForValidation);
					if (!result.success) {
						return result.error.issues[0]?.message ?? "Invalid value";
					}
				}
			}
		}
		return null;
	}

	/**
	 * Check if a value is compatible with a specific clip property via Zod schema validation.
	 * Used by the merge field label manager to filter compatible fields in dropdowns.
	 */
	public isValueCompatibleWithClipProperty(clipId: string, propertyPath: string, value: string): boolean {
		const clip = this.getResolvedClipById(clipId);
		if (!clip) return true;

		const testClip = structuredClone(clip) as Record<string, unknown>;
		setNestedValue(testClip, propertyPath, value);
		delete testClip["id"];
		return ClipSchema.safeParse(testClip).success;
	}

	/** Check if any binding in a clip references the given field name. */
	private clipUsesField(bindings: Map<string, { placeholder: string }>, fieldName: string): boolean {
		for (const [, binding] of bindings) {
			if (this.mergeFieldService.extractFieldName(binding.placeholder) === fieldName) return true;
		}
		return false;
	}

	/**
	 * Track/clip index of the first clip bound to the given merge field, or
	 * null if none. Pairs with `getClipViewportRect` so an overlay can anchor
	 * UI to the clip a variable drives (e.g. a coach-mark on `{{ADDRESS}}`).
	 * @internal
	 */
	public getMergeFieldClipLocation(fieldName: string): { trackIndex: number; clipIndex: number } | null {
		const document = this.getDocument();
		if (!document) return null;
		for (const clipId of document.getClipIdsWithBindings()) {
			const bindings = document.getClipBindings(clipId);
			if (bindings && this.clipUsesField(bindings, fieldName)) {
				return this.getClipPositionById(clipId);
			}
		}
		return null;
	}

	/**
	 * Remove a merge field globally from all clips and the registry.
	 */
	public async deleteMergeFieldGlobally(fieldName: string): Promise<void> {
		const field = this.mergeFieldService.get(fieldName);
		if (!field) return;

		const template = this.mergeFieldService.createTemplate(fieldName);
		const restoreValue = field.defaultValue;

		// Find and restore all clips using this merge field
		for (const [clipId] of this.getPlayerMap()) {
			const templateClip = this.getTemplateClipById(clipId);
			if (templateClip) {
				await this.restoreMergeFieldInClip(clipId, templateClip, template, restoreValue); // eslint-disable-line no-await-in-loop
			}
		}

		// Taking the field off a property removes it from the edit, so it may be gone already
		if (this.mergeFieldService.get(fieldName)) this.writeMergeValue(fieldName, null);
		else this.getInternalEvents().emit(EditEvent.MergeFieldChanged, { fields: this.mergeFieldService.getAll() });
	}

	// ─── Text Conversion API ───────────────────────────────────────────────────

	/**
	 * Convert all text assets and log the resulting template JSON to console.
	 */
	public async convertAllTextAssets(): Promise<{ richText: number; svg: number }> {
		const document = this.getDocument();
		if (!document) {
			console.error("No document available for conversion");
			return { richText: 0, svg: 0 };
		}

		// Deep clone the current document state (preserves "auto"/"end" keywords)
		const template = JSON.parse(JSON.stringify(document.toJSON())) as { timeline?: { tracks?: { clips?: Clip[] }[] } };

		let richTextCount = 0;
		let svgCount = 0;

		// Transform tracks
		const tracks = template.timeline?.tracks;
		if (tracks) {
			for (const track of tracks) {
				if (track.clips) {
					for (let clipIdx = 0; clipIdx < track.clips.length; clipIdx += 1) {
						const clip = track.clips[clipIdx];
						const asset = clip.asset as { type?: string; text?: string } | undefined;

						if (asset?.type === "text") {
							if (isEmptyTextAsset(asset)) {
								// Convert empty text to SVG
								track.clips[clipIdx] = convertEmptyTextClipToSvg(clip);
								svgCount += 1;
							} else {
								// Convert text with content to rich-text
								track.clips[clipIdx] = this.convertTextClipToRichText(clip);
								richTextCount += 1;
							}
						}
					}
				}
			}
		}

		// Note: We skip strict Zod validation here because templates contain
		// merge field placeholders (e.g., "{{ FONT_COLOR_1 }}") that don't pass
		// strict schema validation until resolved at runtime.

		// Log the converted template to console
		console.log("CONVERTED TEMPLATE - Copy the JSON below:");
		console.log(JSON.stringify(template, null, "\t"));

		return { richText: richTextCount, svg: svgCount };
	}

	/**
	 * Map TextAsset vertical alignment to RichTextAsset vertical alignment.
	 * TextAsset uses "center", RichTextAsset uses "middle".
	 */
	private mapVerticalAlign(textAlign: string | undefined): "top" | "middle" | "bottom" {
		if (textAlign === "center") return "middle";
		if (textAlign === "top" || textAlign === "bottom") return textAlign;
		return "middle"; // default
	}

	/**
	 * Convert a text clip to rich-text format (pure JSON transformation).
	 */
	private convertTextClipToRichText(clip: Clip): Clip {
		const textAsset = clip.asset as TextAsset;

		// Extract weight from font family suffix (e.g., "Montserrat ExtraBold" → 800)
		const fontFamily = textAsset.font?.family ?? "Open Sans";
		const { fontWeight } = parseFontFamily(fontFamily);

		// Build font object
		const font: RichTextAsset["font"] = {
			family: fontFamily,
			size: typeof textAsset.font?.size === "string" ? Number(textAsset.font.size) : (textAsset.font?.size ?? 32),
			weight: textAsset.font?.weight ?? fontWeight,
			color: textAsset.font?.color ?? "#ffffff",
			opacity: textAsset.font?.opacity ?? 1
		};

		// Build style object
		const style: RichTextAsset["style"] = {
			letterSpacing: 0,
			wordSpacing: 0,
			lineHeight: textAsset.font?.lineHeight ?? 1.2,
			textTransform: "none",
			textDecoration: "none"
		};

		// Build the RichTextAsset
		const richTextAsset: RichTextAsset = {
			type: "rich-text",
			text: textAsset.text ?? "",
			font,
			style,
			align: {
				horizontal: textAsset.alignment?.horizontal ?? "center",
				vertical: this.mapVerticalAlign(textAsset.alignment?.vertical)
			}
		};

		// asset.stroke is the field the toolbar edits and the canvas reads.
		if (textAsset.stroke?.width && textAsset.stroke.width > 0) {
			richTextAsset.stroke = {
				width: textAsset.stroke.width,
				color: textAsset.stroke.color ?? "#000000",
				opacity: 1
			};
		}

		// Map background
		if (textAsset.background) {
			richTextAsset.background = {
				color: textAsset.background.color,
				opacity: textAsset.background.opacity ?? 1,
				borderRadius: textAsset.background.borderRadius ?? 0
			};

			// Extract padding from background to top-level
			if (textAsset.background.padding) {
				richTextAsset.padding = textAsset.background.padding;
			}
		}

		// Map animation
		if (textAsset.animation) {
			richTextAsset.animation = {
				preset: textAsset.animation.preset,
				duration: textAsset.animation.duration
			};
		}

		// Warn if ellipsis is dropped
		if (textAsset.ellipsis !== undefined) {
			console.warn("TextAsset ellipsis property not supported in RichTextAsset, value dropped");
		}

		const newClip: Clip = {
			...clip,
			asset: richTextAsset
		};

		// Move width/height to clip level
		if (textAsset.width !== undefined && newClip.width === undefined) {
			newClip.width = textAsset.width;
		}
		if (textAsset.height !== undefined && newClip.height === undefined) {
			newClip.height = textAsset.height;
		}

		return newClip;
	}

	// ─── Private Helpers ───────────────────────────────────────────────────────

	/** Helper: Check if and how a clip uses a specific merge field */
	private getMergeFieldUsage(clip: unknown, fieldName: string, path: string = ""): { used: boolean; isSrcField: boolean } {
		if (!clip || typeof clip !== "object") return { used: false, isSrcField: false };

		for (const [key, value] of Object.entries(clip as Record<string, unknown>)) {
			const currentPath = path ? `${path}.${key}` : key;

			if (typeof value === "string") {
				const extractedField = this.mergeFieldService.extractFieldName(value);
				if (extractedField === fieldName) {
					// Check if this is an asset.src property
					const isSrcField = currentPath === "asset.src" || currentPath.endsWith(".src");
					return { used: true, isSrcField };
				}
			} else if (typeof value === "object" && value !== null) {
				const nested = this.getMergeFieldUsage(value, fieldName, currentPath);
				if (nested.used) return nested;
			}
		}
		return { used: false, isSrcField: false };
	}

	/**
	 * Helper: Find and restore merge field occurrences in a clip
	 */
	private async restoreMergeFieldInClip(
		clipId: string,
		templateClip: unknown,
		template: string,
		restoreValue: string,
		path: string = ""
	): Promise<void> {
		if (!templateClip || typeof templateClip !== "object") return;

		for (const key of Object.keys(templateClip as Record<string, unknown>)) {
			const value = (templateClip as Record<string, unknown>)[key];
			const propertyPath = path ? `${path}.${key}` : key;

			if (typeof value === "string") {
				const extractedField = this.mergeFieldService.extractFieldName(value);
				const templateFieldName = this.mergeFieldService.extractFieldName(template);
				if (extractedField && templateFieldName && extractedField === templateFieldName) {
					const substitutedValue = value.replace(new RegExp(`\\{\\{\\s*${extractedField}\\s*\\}\\}`, "gi"), restoreValue);
					await this.removeMergeField(clipId, propertyPath, substitutedValue); // eslint-disable-line no-await-in-loop
				}
			} else if (typeof value === "object" && value !== null) {
				await this.restoreMergeFieldInClip(clipId, value, template, restoreValue, propertyPath); // eslint-disable-line no-await-in-loop
			}
		}
	}
}
