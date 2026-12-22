import { lockReason } from "@core/edit-actions";
import type { Transaction } from "@core/edit-session";
import type { PluginContext, PluginEdit } from "@core/plugins";
import type { Clip, ResolvedClip } from "@schemas";

import { parseDecimal, ValueField, type ValueFieldConfig } from "../primitives/ValueField";

/** The clip schema allows offsets up to this many output widths or heights either way. */
const OFFSET_LIMIT = 10;

type Size = ReturnType<PluginEdit["getOutputSize"]>;

interface Row {
	field: ValueField;
	/** The property this row edits */
	path: string;
	keyframed: (clip: ResolvedClip) => string | null;
	read: (clip: ResolvedClip, size: Size) => number;
	write: (doc: Clip, value: number, size: Size) => Partial<ResolvedClip>;
}

const asNumber = (value: unknown, fallback: number): number => (typeof value === "number" ? value : fallback);
const clampOffset = (value: number): number => Math.min(OFFSET_LIMIT, Math.max(-OFFSET_LIMIT, value));
const whole = (value: number): string => String(Math.round(value));

interface Session {
	row: Row;
	clipId: string;
	transaction: Transaction;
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

	constructor(private readonly context: PluginContext) {
		// Heard ahead of the transactions begun later, which cancel as the plugin goes
		context.signal.addEventListener("abort", () => this.endDrags());
		// A refused move by nothing means a plugin holds the clip where it is
		const positionLocked = (): string | null =>
			(this.clipId ? context.unstable_actions.can("clip.move", { clipId: this.clipId, x: 0, y: 0 }) : undefined) ?? null;

		this.rows = [
			this.row(
				{ label: "X", step: 10, format: whole, parse: t => parseDecimal(t, "px") },
				"offset.x",
				positionLocked,
				(clip, size) => asNumber(clip.offset?.x, 0) * size.width,
				(doc, value, size) => ({ offset: { ...doc.offset, x: clampOffset(value / size.width) } })
			),
			this.row(
				{ label: "Y", step: 10, format: whole, parse: t => parseDecimal(t, "px") },
				"offset.y",
				positionLocked,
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

	/** Shows `clipId`'s values. Call again after the edit changes; a drag on the same clip is left alone, a drag on another clip ends first. */
	show(clipId: string): void {
		if (this.session && this.session.clipId !== clipId) this.endDrags();
		this.clipId = clipId;
		if (this.session) return;

		const clip = this.context.unstable_getResolvedClip(clipId);
		if (!clip) return;
		this.rows.forEach(row => {
			row.field.setValue(row.read(clip, this.context.edit.getOutputSize()));
			row.field.setDisabled(row.keyframed(clip) ?? lockReason(this.context.unstable_actions, clipId, row.path));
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
				path,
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

	private begin(row: Row): Session | null {
		return this.clipId ? { row, clipId: this.clipId, transaction: this.context.unstable_beginTransaction() } : null;
	}

	private apply({ clipId, transaction }: Session, row: Row, value: number): void {
		const doc = this.context.edit.getClipById(clipId);
		if (doc) transaction.update(clipId, row.write(doc, value, this.context.edit.getOutputSize()));
	}

	private endDrags(): void {
		this.rows.forEach(row => row.field.endDrag());
	}

	private sync(row: Row): void {
		const clip = this.clipId ? this.context.unstable_getResolvedClip(this.clipId) : null;
		if (clip) row.field.setValue(row.read(clip, this.context.edit.getOutputSize()));
	}

	private preview(row: Row, value: number): void {
		this.session ??= this.begin(row);
		if (this.session) this.apply(this.session, row, value);
	}

	private commit(row: Row, value: number): void {
		// A second finger on another field ends the drag first, so each entry holds one change.
		if (this.session && this.session.row !== row) this.session.row.field.endDrag();
		const session = this.session ?? this.begin(row);
		this.session = null;
		if (!session) return;

		this.apply(session, row, value);
		const sync = (): void => {
			if (session.clipId === this.clipId && !this.session) this.sync(row);
		};
		// The edit can still refuse the value
		session.transaction.commit().then(sync);
		sync();
	}

	/** A drag that ends where it began leaves no trace: the clip goes back to exactly what it was. */
	private rollback(): void {
		const { session } = this;
		this.session = null;
		session?.transaction.cancel();
	}
}
