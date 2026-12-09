import type { Edit } from "@core/edit-session";
import type { ShotstackEdit } from "@core/shotstack-edit";
import type { Clip, ResolvedClip } from "@schemas";

import { parseDecimal, ValueField, type ValueFieldConfig } from "../primitives/ValueField";

/** The clip schema allows offsets up to this many output widths or heights either way. */
const OFFSET_LIMIT = 10;

interface Row {
	field: ValueField;
	/** Merge-field binding path of the property this row edits. */
	path: string;
	keyframed: (clip: ResolvedClip) => string | null;
	read: (clip: ResolvedClip, size: Edit["size"]) => number;
	write: (doc: Clip, value: number, size: Edit["size"]) => Partial<ResolvedClip>;
}

const asNumber = (value: unknown, fallback: number): number => (typeof value === "number" ? value : fallback);
const clampOffset = (value: number): number => Math.min(OFFSET_LIMIT, Math.max(-OFFSET_LIMIT, value));
const whole = (value: number): string => String(Math.round(value));

interface Session {
	row: Row;
	clipId: string;
	initial: ResolvedClip;
}

/**
 * X, Y, Scale and Rotation for the selected clip. Each commit is one history entry;
 * a slider drag writes to the document as it moves, then either commits once or,
 * when it ends where it began, restores the clip with no history.
 */
export class TransformFields {
	private root: HTMLElement | null = null;
	private clipId: string | null = null;
	private session: Session | null = null;
	private rows: Row[];

	constructor(private edit: Edit) {
		const offsetKeyframed = (clip: ResolvedClip): string | null =>
			Array.isArray(clip.offset?.x) || Array.isArray(clip.offset?.y) ? "Position is keyframed" : null;

		this.rows = [
			this.row(
				{ label: "X", step: 10, format: whole, parse: t => parseDecimal(t, "px") },
				"offset.x",
				offsetKeyframed,
				(clip, size) => asNumber(clip.offset?.x, 0) * size.width,
				(doc, value, size) => ({ offset: { ...doc.offset, x: clampOffset(value / size.width) } })
			),
			this.row(
				{ label: "Y", step: 10, format: whole, parse: t => parseDecimal(t, "px") },
				"offset.y",
				offsetKeyframed,
				// Y reads downwards like screen coordinates; the stored offset is positive upwards.
				(clip, size) => -asNumber(clip.offset?.y, 0) * size.height || 0,
				(doc, value, size) => ({ offset: { ...doc.offset, y: clampOffset(-value / size.height || 0) } })
			),
			this.row(
				{
					label: "Scale",
					step: 5,
					min: 10,
					max: 200,
					format: v => `${Math.round(v)}%`,
					parse: t => parseDecimal(t, "%")
				},
				"scale",
				clip => (Array.isArray(clip.scale) ? "Scale is keyframed" : null),
				clip => asNumber(clip.scale, 1) * 100,
				(_doc, value) => ({ scale: value / 100 })
			),
			this.row(
				{
					label: "Rotation",
					step: 5,
					min: -360,
					max: 360,
					format: v => `${Math.round(v * 10) / 10}°`,
					parse: t => parseDecimal(t, "°")
				},
				"transform.rotate.angle",
				clip => (Array.isArray(clip.transform?.rotate?.angle) ? "Rotation is keyframed" : null),
				clip => asNumber(clip.transform?.rotate?.angle, 0),
				(doc, value) => ({ transform: { ...doc.transform, rotate: { angle: value } } })
			)
		];
	}

	mount(parent: HTMLElement): void {
		this.root = document.createElement("div");
		this.root.className = "ss-transform-fields";
		this.rows.forEach(row => row.field.mount(this.root as HTMLElement));
		parent.appendChild(this.root);
	}

	getMergeMountPoint(path: string): HTMLElement | null {
		return this.rows.find(row => row.path === path)?.field.getMergeMountPoint() ?? null;
	}

	/** Shows `clipId`'s values. Call again after the edit changes; a drag on the same clip is left alone, a drag on another clip ends first. */
	show(clipId: string): void {
		if (this.session && this.session.clipId !== clipId) this.endDrags();
		this.clipId = clipId;
		if (this.session) return;

		const clip = this.edit.getResolvedClipById(clipId);
		if (!clip) return;
		this.rows.forEach(row => {
			row.field.setValue(row.read(clip, this.edit.size));
			row.field.setDisabled(row.keyframed(clip) ?? this.mergeReason(row.path));
		});
	}

	dropTyped(): void {
		this.rows.forEach(row => row.field.dropTyped());
	}

	dispose(): void {
		this.endDrags();
		this.clipId = null;
		this.rows.forEach(row => row.field.dispose());
		this.root?.remove();
		this.root = null;
	}

	private row(
		spec: Omit<ValueFieldConfig, "value" | "onPreview" | "onCommit" | "onCancel">,
		path: string,
		keyframed: Row["keyframed"],
		read: Row["read"],
		write: Row["write"]
	): Row {
		const row: Row = {
			field: new ValueField({
				value: 0,
				...spec,
				onPreview: value => this.preview(row, value),
				onCommit: value => this.commit(row, value),
				onCancel: () => this.rollback()
			}),
			path,
			keyframed,
			read,
			write
		};
		return row;
	}

	private mergeReason(path: string): string | null {
		const lookup = (this.edit as Partial<ShotstackEdit>).getMergeFieldForProperty;
		const name = this.clipId ? lookup?.call(this.edit, this.clipId, path) : null;
		return name ? `Merge field: {{ ${name} }}` : null;
	}

	/** Document values, not resolved ones, so "auto" timing and merge placeholders survive undo. */
	private snapshot(clipId: string): ResolvedClip | null {
		const doc = this.edit.getDocument()?.getClipById(clipId)?.clip;
		return doc ? ({ ...structuredClone(doc), id: clipId } as ResolvedClip) : null;
	}

	private apply(clipId: string, row: Row, value: number): void {
		const doc = this.edit.getDocument()?.getClipById(clipId)?.clip;
		if (!doc) return;
		this.edit.updateClipInDocument(clipId, row.write(doc, value, this.edit.size));
		this.edit.resolveClip(clipId);
	}

	private endDrags(): void {
		this.rows.forEach(row => row.field.endDrag());
	}

	private sync(row: Row): void {
		const clip = this.clipId ? this.edit.getResolvedClipById(this.clipId) : null;
		if (clip) row.field.setValue(row.read(clip, this.edit.size));
	}

	private preview(row: Row, value: number): void {
		if (!this.session) {
			const { clipId } = this;
			const initial = clipId ? this.snapshot(clipId) : null;
			if (!clipId || !initial) return;
			this.session = { row, clipId, initial };
		}
		this.apply(this.session.clipId, row, value);
	}

	private commit(row: Row, value: number): void {
		// A second finger on another field ends the drag first, so each entry holds one change.
		if (this.session && this.session.row !== row) this.session.row.field.endDrag();
		const clipId = this.session?.clipId ?? this.clipId;
		const initial = this.session?.initial ?? (clipId ? this.snapshot(clipId) : null);
		this.session = null;
		if (!clipId || !initial) return;

		this.apply(clipId, row, value);
		const final = this.snapshot(clipId);
		if (final && JSON.stringify(initial) !== JSON.stringify(final)) this.edit.commitClipUpdate(clipId, initial, final);
		if (clipId === this.clipId) this.sync(row);
	}

	/** A drag that ends where it began leaves no trace: the clip goes back to exactly what it was. */
	private rollback(): void {
		const { session } = this;
		this.session = null;
		const at = session ? this.edit.getDocument()?.getClipById(session.clipId) : null;
		if (!session || !at) return;

		this.edit.getDocument()?.replaceClipProperties(at.trackIndex, at.clipIndex, session.initial);
		this.edit.resolveClip(session.clipId);
	}
}
