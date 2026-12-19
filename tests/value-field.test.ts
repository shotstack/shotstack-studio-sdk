/**
 * @jest-environment jsdom
 */
import { parseDecimal, ValueField } from "../src/core/ui/primitives/ValueField";

describe("parseDecimal", () => {
	it("accepts integers, decimals, a comma separator and U+2212 as the minus", () => {
		expect(parseDecimal("12")).toBe(12);
		expect(parseDecimal(" 1.5 ")).toBe(1.5);
		expect(parseDecimal("1,5")).toBe(1.5);
		expect(parseDecimal("−12")).toBe(-12);
		expect(parseDecimal("-0,5")).toBe(-0.5);
	});

	it("never returns negative zero", () => {
		["-0", "−0", "-0.0", "-0°"].forEach(text => expect(Object.is(parseDecimal(text, "°"), 0)).toBe(true));
	});

	it("allows one trailing unit", () => {
		expect(parseDecimal("120%", "%")).toBe(120);
		expect(parseDecimal("-45 °", "°")).toBe(-45);
		expect(parseDecimal("120%%", "%")).toBeNull();
	});

	it("rejects junk and empty input", () => {
		["", "  ", "abc", "1a2", "1.2.3", "1,2,3", "--1", "1-", "12px", "%"].forEach(text => expect(parseDecimal(text)).toBeNull());
	});
});

describe("ValueField", () => {
	let host: HTMLDivElement;
	let field: ValueField;
	let onCommit: jest.Mock;
	let onPreview: jest.Mock;
	let onCancel: jest.Mock;

	function make(overrides: Partial<ConstructorParameters<typeof ValueField>[0]> = {}): void {
		field = new ValueField({
			label: "Scale",
			value: 100,
			step: 5,
			min: 10,
			max: 200,
			format: v => `${Math.round(v)}%`,
			parse: text => parseDecimal(text, "%"),
			onCommit,
			onPreview,
			onCancel,
			...overrides
		});
		field.mount(host);
	}

	const text = (): HTMLInputElement => host.querySelector(".ss-value-field__input") as HTMLInputElement;
	const range = (): HTMLInputElement => host.querySelector('input[type="range"]') as HTMLInputElement;
	const step = (dir: -1 | 1): HTMLButtonElement => host.querySelector(`.ss-step-btn[data-step="${dir}"]`) as HTMLButtonElement;

	// jsdom has no PointerEvent, so a MouseEvent carries the pointer id the handlers read.
	function pointer(kind: "pointerdown" | "pointerup" | "pointercancel", id = 1): void {
		const event = new MouseEvent(kind, { bubbles: true });
		Object.assign(event, { pointerId: id });
		range().dispatchEvent(event);
	}

	function slide(...values: number[]): void {
		values.forEach(v => {
			range().value = String(v);
			range().dispatchEvent(new Event("input", { bubbles: true }));
		});
	}

	function type(value: string, end: "blur" | "Enter" = "blur"): void {
		text().focus();
		text().value = value;
		if (end === "Enter") text().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		else text().blur();
	}

	beforeEach(() => {
		host = document.createElement("div");
		document.body.appendChild(host);
		onCommit = jest.fn();
		onPreview = jest.fn();
		onCancel = jest.fn();
		make();
	});

	afterEach(() => {
		field.dispose();
		host.remove();
	});

	it("renders the formatted value with a decimal keyboard by default", () => {
		expect(text().value).toBe("100%");
		expect(text().getAttribute("inputmode")).toBe("decimal");
	});

	it("takes a text keyboard when the field takes negatives", () => {
		field.dispose();
		make({ min: -10 });

		expect(text().getAttribute("inputmode")).toBe("text");
	});

	it("steps by its step and commits once per tap", () => {
		step(1).click();
		expect(onCommit).toHaveBeenLastCalledWith(105);
		expect(text().value).toBe("105%");

		step(-1).click();
		step(-1).click();
		expect(onCommit).toHaveBeenLastCalledWith(95);
		expect(onCommit).toHaveBeenCalledTimes(3);
	});

	it("disables + at or above the maximum and steps - from above it to the maximum", () => {
		field.setValue(200);
		expect(step(1).disabled).toBe(true);
		expect(step(-1).disabled).toBe(false);

		field.setValue(300);
		expect(step(1).disabled).toBe(true);
		step(-1).click();

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(200);
	});

	it("disables - at or below the minimum and steps + from below it to the minimum", () => {
		field.setValue(10);
		expect(step(-1).disabled).toBe(true);
		expect(step(1).disabled).toBe(false);

		field.setValue(5);
		expect(step(-1).disabled).toBe(true);
		step(1).click();

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(10);
	});

	it("enables both steppers again once the value is back inside the range", () => {
		field.setValue(300);
		field.setValue(100);

		expect(step(1).disabled).toBe(false);
		expect(step(-1).disabled).toBe(false);
	});

	it("commits typed text once on blur, clamped", () => {
		type("500");

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(200);
		expect(text().value).toBe("200%");
	});

	it("commits once on Enter", () => {
		type("1,5", "Enter");

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(10);
	});

	it("rejects junk and empty input without committing and restores the text", () => {
		["abc", ""].forEach(junk => {
			type(junk);
			expect(onCommit).not.toHaveBeenCalled();
			expect(text().value).toBe("100%");
		});
	});

	it("restores the value on Escape without committing", () => {
		text().focus();
		text().value = "150";
		text().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

		expect(onCommit).not.toHaveBeenCalled();
		expect(text().value).toBe("100%");
	});

	it("commits nothing when typed text clamps to the current value", () => {
		field.setValue(200);
		type("999");

		expect(onCommit).not.toHaveBeenCalled();
		expect(text().value).toBe("200%");
	});

	it("keeps a value it only rounds for display when focus leaves untouched", () => {
		field.dispose();
		make({ value: 33.4 });
		text().focus();
		text().blur();

		expect(onCommit).not.toHaveBeenCalled();
	});

	it("previews on every range input and commits once on change", () => {
		slide(120, 130, 140);
		expect(onPreview.mock.calls.map(c => c[0])).toEqual([120, 130, 140]);
		expect(text().value).toBe("140%");
		expect(onCommit).not.toHaveBeenCalled();

		range().dispatchEvent(new Event("change", { bubbles: true }));
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(140);
	});

	it("commits a cancelled drag once and ignores the change that may follow", () => {
		slide(150);
		range().dispatchEvent(new Event("pointercancel", { bubbles: true }));
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(150);

		range().dispatchEvent(new Event("change", { bubbles: true }));
		expect(onCommit).toHaveBeenCalledTimes(1);
	});

	it("leaves the pointer uncaptured on press, so WebKit's thumb keeps following it", () => {
		const capture = jest.fn();
		range().setPointerCapture = capture;

		pointer("pointerdown", 7);

		expect(capture).not.toHaveBeenCalled();
	});

	it("commits a drag once on pointerup, without a change event, and ignores a change that follows", () => {
		pointer("pointerdown");
		slide(120, 140);
		expect(onCommit).not.toHaveBeenCalled();

		pointer("pointerup");
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(140);

		range().dispatchEvent(new Event("change", { bubbles: true }));
		expect(onCommit).toHaveBeenCalledTimes(1);
	});

	it("reports a drag that ends where it began as cancelled, not committed", () => {
		pointer("pointerdown");
		slide(150, 100);
		pointer("pointerup");

		expect(onCommit).not.toHaveBeenCalled();
		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(text().value).toBe("100%");
	});

	it("starts the next drag cleanly after one has ended", () => {
		pointer("pointerdown");
		slide(150, 100);
		pointer("pointerup");
		pointer("pointerdown");
		slide(120);
		pointer("pointerup");

		expect(onPreview.mock.calls.map(c => c[0])).toEqual([150, 100, 120]);
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(120);
	});

	it("ends a drag on request, commits it once and ignores the rest of the gesture", () => {
		pointer("pointerdown");
		slide(150);
		field.endDrag();

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(150);

		slide(170);
		pointer("pointerup");

		expect(onPreview.mock.calls.map(c => c[0])).toEqual([150]);
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(range().value).toBe("150");
	});

	it("cancels, rather than commits, a drag that is ended on request where it began", () => {
		pointer("pointerdown");
		slide(150, 100);
		field.endDrag();

		expect(onCommit).not.toHaveBeenCalled();
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it("does nothing when asked to end a drag that is not in progress", () => {
		field.endDrag();

		expect(onCommit).not.toHaveBeenCalled();
		expect(onCancel).not.toHaveBeenCalled();
	});

	it("ignores setValue during a drag and keeps typed text while focused", () => {
		slide(150);
		field.setValue(60);
		expect(text().value).toBe("150%");
		range().dispatchEvent(new Event("change", { bubbles: true }));

		text().focus();
		text().value = "77";
		field.setValue(60);
		expect(text().value).toBe("77");
		text().blur();
	});

	it("drops typed text on request, so leaving commits nothing, even for a value it only rounds for display", () => {
		text().focus();
		text().value = "77";
		field.setValue(33.4);
		field.dropTyped();
		expect(text().value).toBe("33%");
		text().blur();

		expect(onCommit).not.toHaveBeenCalled();
	});

	it("leaves a drag's preview on screen when asked to drop typed text", () => {
		slide(150);
		field.dropTyped();

		expect(text().value).toBe("150%");
	});

	it("disables every control with a visible reason and re-enables on null", () => {
		field.setDisabled("Scale is keyframed");

		[step(-1), step(1), text(), range()].forEach(el => expect(el.disabled).toBe(true));
		expect(host.querySelector(".ss-value-field__reason")?.textContent).toBe("Scale is keyframed");
		expect(host.firstElementChild?.getAttribute("title")).toBe("Scale is keyframed");

		field.setDisabled(null);
		[step(-1), step(1), text(), range()].forEach(el => expect(el.disabled).toBe(false));
		expect(host.querySelector(".ss-value-field__reason")?.textContent).toBe("");
	});

	it("has no range without both bounds", () => {
		field.dispose();
		make({ max: undefined });

		expect(range()).toBeNull();
	});

	it("marks the mount beside its label with the property it edits", () => {
		field.dispose();
		make({ path: "scale" });

		expect(host.querySelector('[data-path="scale"]')?.previousElementSibling?.classList.contains("ss-value-field__label")).toBe(true);
	});
});
