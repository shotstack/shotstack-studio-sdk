import { UIComponent } from "./UIComponent";

export interface ValueFieldConfig {
	label: string;
	value: number;
	step: number;
	min?: number;
	max?: number;
	format: (value: number) => string;
	/** Returns null for text that is not a value; nothing is committed then. */
	parse: (text: string) => number | null;
	/** Fires on every range `input`, before the `onCommit` or `onCancel` that ends the drag. */
	onPreview?: (value: number) => void;
	onCommit: (value: number) => void;
	/** A range drag ended where it began, so nothing changed. */
	onCancel?: () => void;
}

/** Accepts "," as the decimal separator, U+2212 as the minus and one trailing `unit`. */
export function parseDecimal(text: string, unit = ""): number | null {
	const t = text.trim().replace("−", "-").replace(",", ".");
	const body = unit && t.endsWith(unit) ? t.slice(0, -unit.length).trim() : t;
	// `|| 0` folds -0 into 0.
	return /^-?(\d+\.?\d*|\.\d+)$/.test(body) ? Number(body) || 0 : null;
}

/**
 * A number with − and + steppers, a text field and an optional range.
 * Stepper taps and typed text commit once; a range drag previews, then commits once on release or cancels if it returns to where it started.
 */
export class ValueField extends UIComponent {
	private value: number;
	/** What the range shows at rest; the browser rounds it to its step, so it can differ from `value`. */
	private resting = 0;
	private previewing = false;
	private pointerDown = false;
	/** The rest of the current gesture is ignored once `endDrag` has ended it early. */
	private abandoned = false;
	private skipBlurCommit = false;
	private textOnFocus = "";
	private reason: string | null = null;

	private input: HTMLInputElement | null = null;
	private range: HTMLInputElement | null = null;
	private decBtn: HTMLButtonElement | null = null;
	private incBtn: HTMLButtonElement | null = null;
	private reasonEl: HTMLElement | null = null;

	constructor(private spec: ValueFieldConfig) {
		super({ className: "ss-value-field" });
		this.value = spec.value;
	}

	render(): string {
		const { label, min, max, format } = this.spec;
		// The iOS decimal pad has no minus key, so a field that takes negatives gets the full keyboard.
		const inputMode = min !== undefined && min >= 0 ? "decimal" : "text";
		const range =
			min !== undefined && max !== undefined
				? `<input type="range" class="ss-toolbar-slider ss-value-field__range" min="${min}" max="${max}" step="1" value="${this.value}" aria-label="${label}" />`
				: "";
		// The merge span borrows ss-timing-merge-mount for the merge-label styles it shares with the timing control.
		return `
			<span class="ss-value-field__label">${label}</span>
			<span class="ss-value-field__merge ss-timing-merge-mount"></span>
			<button type="button" class="ss-step-btn" data-step="-1" aria-label="Decrease ${label}">−</button>
			<input type="text" class="ss-value-field__input" inputmode="${inputMode}" autocomplete="off" aria-label="${label}" value="${format(this.value)}" />
			<button type="button" class="ss-step-btn" data-step="1" aria-label="Increase ${label}">+</button>
			${range}
			<div class="ss-value-field__reason"></div>
		`;
	}

	protected bindElements(): void {
		this.input = this.container?.querySelector(".ss-value-field__input") ?? null;
		this.range = this.container?.querySelector('input[type="range"]') ?? null;
		this.decBtn = this.container?.querySelector('.ss-step-btn[data-step="-1"]') ?? null;
		this.incBtn = this.container?.querySelector('.ss-step-btn[data-step="1"]') ?? null;
		this.reasonEl = this.container?.querySelector(".ss-value-field__reason") ?? null;
		this.syncRange(this.value);
		this.syncControls();
	}

	protected setupEvents(): void {
		this.events.on(this.decBtn, "click", () => this.commit(this.value - this.spec.step));
		this.events.on(this.incBtn, "click", () => this.commit(this.value + this.spec.step));

		this.events.on(this.input, "focus", () => {
			this.textOnFocus = this.input?.value ?? "";
			this.skipBlurCommit = false;
			this.input?.select();
		});
		this.events.on(this.input, "blur", () => {
			const typed = this.input?.value !== this.textOnFocus;
			if (typed && !this.skipBlurCommit) {
				const parsed = this.spec.parse(this.input?.value ?? "");
				if (parsed !== null) this.commit(parsed);
			}
			this.skipBlurCommit = false;
			this.showValue();
		});
		this.events.on(this.input, "keydown", e => {
			if (e.key === "Enter") {
				e.preventDefault();
				this.input?.blur();
			} else if (e.key === "Escape") {
				e.preventDefault();
				this.skipBlurCommit = true;
				this.input?.blur();
			}
		});

		// No pointer capture: WebKit's thumb stops following a captured pointer, and browsers already route a thumb drag's release here.
		this.events.on(this.range, "pointerdown", () => {
			this.pointerDown = true;
			this.abandoned = false;
		});
		this.events.on(this.range, "input", () => {
			if (this.abandoned) {
				this.syncRange(this.resting);
				return;
			}
			const value = Number(this.range?.value);
			this.previewing = true;
			if (this.input) this.input.value = this.spec.format(value);
			this.spec.onPreview?.(value);
		});
		// `change` ends a keyboard adjustment, which has no pointer gesture.
		this.events.on(this.range, "change", () => {
			this.abandoned = false;
			this.endPreview();
		});
		const release = (): void => {
			this.pointerDown = false;
			this.abandoned = false;
			this.endPreview();
		};
		this.events.on(this.range, "pointerup", release);
		this.events.on(this.range, "pointercancel", release);
	}

	getMergeMountPoint(): HTMLElement | null {
		return this.container?.querySelector(".ss-value-field__merge") ?? null;
	}

	/** Shows an externally changed value. A drag or the text being typed keeps what is on screen. */
	setValue(value: number): void {
		if (this.previewing) return;
		this.value = value;
		this.syncRange(value);
		this.syncControls();
		if (document.activeElement !== this.input) this.showValue();
	}

	/** Replaces the text being typed with the value, so leaving the field commits nothing. */
	dropTyped(): void {
		if (document.activeElement !== this.input) return;
		this.showValue();
		this.textOnFocus = this.input?.value ?? "";
	}

	/** Ends a drag in progress as if the pointer were released, then ignores the rest of that gesture. */
	endDrag(): void {
		this.abandoned = this.pointerDown;
		this.endPreview();
	}

	/** Disables the field and shows `reason` under it; null re-enables. */
	setDisabled(reason: string | null): void {
		this.reason = reason;
		this.syncControls();
	}

	private syncRange(value: number): void {
		if (!this.range) return;
		this.range.value = String(value);
		this.resting = Number(this.range.value);
	}

	private syncControls(): void {
		const off = this.reason !== null;
		const { min = -Infinity, max = Infinity } = this.spec;
		if (this.decBtn) this.decBtn.disabled = off || this.value <= min;
		if (this.incBtn) this.incBtn.disabled = off || this.value >= max;
		if (this.input) this.input.disabled = off;
		if (this.range) this.range.disabled = off;
		this.container?.classList.toggle("is-disabled", off);
		this.container?.setAttribute("title", this.reason ?? "");
		if (this.reasonEl) this.reasonEl.textContent = this.reason ?? "";
	}

	private endPreview(): void {
		if (!this.previewing) return;
		this.previewing = false;
		const value = Number(this.range?.value);
		if (value === this.resting) {
			this.showValue();
			this.spec.onCancel?.();
		} else {
			this.commit(value);
		}
	}

	private commit(raw: number): void {
		const { min = -Infinity, max = Infinity } = this.spec;
		const next = Math.min(max, Math.max(min, raw));
		const changed = next !== this.value;
		this.value = next;
		this.syncRange(next);
		this.syncControls();
		this.showValue();
		if (changed) this.spec.onCommit(next);
	}

	private showValue(): void {
		if (this.input) this.input.value = this.spec.format(this.value);
	}
}
