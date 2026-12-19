/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first, max-classes-per-file */

// Mock pixi.js before any imports that use it
jest.mock("pixi.js", () => ({
	Container: jest.fn().mockImplementation(() => ({
		children: [],
		parent: null,
		addChild: jest.fn(),
		removeChild: jest.fn(),
		destroy: jest.fn()
	})),
	Sprite: jest.fn(),
	Texture: jest.fn()
}));

// Mock player module
jest.mock("../src/components/canvas/players/player", () => {
	class MockPlayer {
		clipConfiguration = {};

		getMergeFieldBinding = jest.fn(() => null);
	}
	return { Player: MockPlayer, PlayerType: {} };
});

// Mock ShotstackEdit module (prevents loading pixi.js dependency chain)
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const mockGetMergeFieldForProperty = jest.fn((_clipId: string, _path: string): string | null => null);
jest.mock("../src/core/shotstack-edit", () => ({
	ShotstackEdit: class MockShotstackEdit {
		getMergeFieldForProperty = mockGetMergeFieldForProperty;
	}
}));

jest.mock("../src/core/edit-session", () => ({}));

// Mock IntersectionObserver / ResizeObserver (not provided by jsdom)
global.IntersectionObserver = jest.fn().mockImplementation(() => ({
	observe: jest.fn(),
	unobserve: jest.fn(),
	disconnect: jest.fn()
})) as unknown as typeof IntersectionObserver;
global.ResizeObserver = jest.fn().mockImplementation(() => ({
	observe: jest.fn(),
	unobserve: jest.fn(),
	disconnect: jest.fn()
})) as unknown as typeof ResizeObserver;

import { Actions } from "../src/core/actions";
import { addEditActions } from "../src/core/edit-actions";
import { TimingControl } from "../src/core/ui/composites/TimingControl";
import { ClipToolbar } from "../src/core/ui/clip-toolbar";
import { EditEvent } from "../src/core/events/edit-events";

// ============================================================================
// Helpers
// ============================================================================

function createMockEventEmitter() {
	const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
	return {
		on: jest.fn((event: string, callback: (...args: unknown[]) => void) => {
			if (!listeners[event]) listeners[event] = [];
			listeners[event].push(callback);
		}),
		off: jest.fn(),
		emit: jest.fn((event: string, ...args: unknown[]) => {
			if (listeners[event]) {
				listeners[event].forEach(cb => cb(...args));
			}
		}),
		trigger: (event: string, ...args: unknown[]) => {
			if (listeners[event]) {
				listeners[event].forEach(cb => cb(...args));
			}
		}
	};
}

function createTestContainer(): HTMLDivElement {
	const container = document.createElement("div");
	document.body.appendChild(container);
	return container;
}

function cleanupTestContainer(container: HTMLDivElement): void {
	container.remove();
}

// ============================================================================
// TimingControl merge field bound state
// ============================================================================

describe("TimingControl lock", () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = createTestContainer();
	});

	afterEach(() => {
		cleanupTestContainer(container);
	});

	it("sets data-locked when locked", () => {
		const control = new TimingControl("length");
		control.mount(container);

		control.setLocked("Merge field: {{ LENGTH }}");

		const el = container.querySelector(".ss-timing-control");
		expect(el?.hasAttribute("data-locked")).toBe(true);

		control.dispose();
	});

	it("removes data-locked when unlocked", () => {
		const control = new TimingControl("start");
		control.mount(container);

		control.setLocked("Merge field: {{ START_TIME }}");
		control.setLocked(null);

		const el = container.querySelector(".ss-timing-control");
		expect(el?.hasAttribute("data-locked")).toBe(false);

		control.dispose();
	});

	it("does not change the mode icon when locked", () => {
		const control = new TimingControl("length");
		control.mount(container);

		const svg = container.querySelector(".ss-timing-mode svg");
		const originalIcon = svg?.innerHTML;

		control.setLocked("Merge field: {{ DURATION }}");

		expect(svg?.innerHTML).toBe(originalIcon);

		control.dispose();
	});

	it("exposes merge mount point via getMergeMountPoint()", () => {
		const control = new TimingControl("start");
		control.mount(container);

		const mountPoint = control.getMergeMountPoint();
		expect(mountPoint).toBeInstanceOf(HTMLElement);
		expect(mountPoint?.classList.contains("ss-timing-merge-mount")).toBe(true);

		control.dispose();
	});

	it("shows the lock's reason in its tooltip", () => {
		const control = new TimingControl("length");
		control.mount(container);

		control.setLocked("Merge field: {{ CLIP_LENGTH }}");

		const tooltip = container.querySelector(".ss-timing-tooltip");
		expect(tooltip?.textContent).toBe("Merge field: {{ CLIP_LENGTH }}");

		control.dispose();
	});

	it("restores the mode tooltip when unlocked", () => {
		const control = new TimingControl("start");
		control.mount(container);

		const tooltip = container.querySelector(".ss-timing-tooltip");
		const originalTooltip = tooltip?.textContent;

		control.setLocked("Merge field: {{ START_TIME }}");
		control.setLocked(null);

		expect(tooltip?.textContent).toBe(originalTooltip);

		control.dispose();
	});

	it("does not emit on mode click when locked", () => {
		const control = new TimingControl("length");
		control.mount(container);
		const handler = jest.fn();
		control.onChange(handler);

		control.setLocked("Merge field: {{ LEN }}");

		// Click mode button
		const modeBtn = container.querySelector(".ss-timing-mode");
		modeBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

		// Should not have cycled mode (no emission)
		expect(handler).not.toHaveBeenCalled();

		control.dispose();
	});
});

// ============================================================================
// TimingControl scrub
// ============================================================================

interface Gesture {
	clientX?: number;
	shiftKey?: boolean;
	altKey?: boolean;
}

// jsdom has no PointerEvent, so a MouseEvent carries the pointer fields the handlers read.
function fire(target: Element, type: string, init: Gesture = {}, pointerType = "mouse"): MouseEvent {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
	if (type.startsWith("pointer")) Object.assign(event, { pointerType, pointerId: 1 });
	// A MouseEvent floors clientX to a whole number; a PointerEvent keeps the fraction.
	if (type.startsWith("pointer") && init.clientX !== undefined) Object.defineProperty(event, "clientX", { value: init.clientX });
	target.dispatchEvent(event);
	return event;
}

describe("TimingControl scrub and steppers", () => {
	let container: HTMLDivElement;
	let control: TimingControl;
	let input: HTMLInputElement;
	let onChange: jest.Mock;
	let capture: jest.Mock;

	beforeEach(() => {
		container = createTestContainer();
		control = new TimingControl("start");
		control.mount(container);
		control.setFromClip(1000);
		input = container.querySelector(".ss-timing-value") as HTMLInputElement;
		capture = jest.fn();
		input.setPointerCapture = capture;
		onChange = jest.fn();
		control.onChange(onChange);
	});

	afterEach(() => {
		control.dispose();
		cleanupTestContainer(container);
	});

	function scrub(dx: number, mods: Gesture = {}, pointerType = "mouse"): void {
		fire(input, "pointerdown", { clientX: 100, ...mods }, pointerType);
		fire(input, "pointermove", { clientX: 100 + dx, ...mods }, pointerType);
		fire(input, "pointerup", { clientX: 100 + dx, ...mods }, pointerType);
	}

	it("moves 100 ms per pixel and emits once on release", () => {
		scrub(10);

		expect(control.getState().value).toBe(2000);
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(input.value).toBe("2.0s");
	});

	it("moves 1000 ms per pixel with Shift and 10 ms with Alt", () => {
		scrub(10, { shiftKey: true });
		expect(control.getState().value).toBe(11000);

		control.setFromClip(1000);
		scrub(10, { altKey: true });
		expect(control.getState().value).toBe(1100);
	});

	it("clamps at zero", () => {
		scrub(-50);

		expect(control.getState().value).toBe(0);
	});

	it("floors fractional pointer coordinates so scrubbed values stay on the grid", () => {
		fire(input, "pointerdown", { clientX: 100.5 });
		fire(input, "pointermove", { clientX: 110.9 });
		fire(input, "pointerup", { clientX: 110.9 });

		expect(control.getState().value).toBe(2000);
	});

	it("floors a coordinate left of the window like a MouseEvent did", () => {
		control.setFromClip(100000);
		fire(input, "pointerdown", { clientX: 100 });
		fire(input, "pointermove", { clientX: -10.5 });
		fire(input, "pointerup", { clientX: -10.5 });

		expect(control.getState().value).toBe(88900);
	});

	it("emits nothing on release when the pointer did not move or came back to where it started", () => {
		scrub(0);
		fire(input, "pointerdown", { clientX: 100 });
		fire(input, "pointermove", { clientX: 110 });
		fire(input, "pointermove", { clientX: 100 });
		fire(input, "pointerup", { clientX: 100 });

		expect(control.getState().value).toBe(1000);
		expect(onChange).not.toHaveBeenCalled();
	});

	// A clip dragged on the timeline lands between milliseconds, and 2.01 s is 2009.9999999999998 ms.
	it.each([2345.67, 2.01 * 1000])("emits nothing for a press or a drag back on a start of %p ms", start => {
		control.setFromClip(start);
		fire(input, "pointerdown", { clientX: 100 });
		fire(input, "pointermove", { clientX: 100.4 });
		fire(input, "pointerup", { clientX: 100.4 });
		fire(input, "pointerdown", { clientX: 100 });
		fire(input, "pointermove", { clientX: 110 });
		fire(input, "pointermove", { clientX: 100 });
		fire(input, "pointerup", { clientX: 100 });

		expect(onChange).not.toHaveBeenCalled();
	});

	it("stops tracking after release", () => {
		scrub(10);
		fire(input, "pointermove", { clientX: 300 });

		expect(control.getState().value).toBe(2000);
		expect(onChange).toHaveBeenCalledTimes(1);
	});

	it("prevents the default press action so the readonly input takes no focus", () => {
		fire(input, "pointerdown", { clientX: 100 });
		const press = fire(input, "mousedown", { clientX: 100 });

		expect(press.defaultPrevented).toBe(true);
	});

	it("captures the pointer on press", () => {
		fire(input, "pointerdown", { clientX: 100 });

		expect(capture).toHaveBeenCalledWith(1);
	});

	it("does not scrub in auto mode or when locked", () => {
		control.setFromClip("auto");
		scrub(10);
		control.setFromClip(1000);
		control.setLocked("Merge field: {{ START }}");
		scrub(10);

		expect(onChange).not.toHaveBeenCalled();
		expect(control.getState().value).toBe(1000);
	});

	function touch(...xs: number[]): void {
		fire(input, "pointerdown", { clientX: 100 }, "touch");
		xs.forEach(x => fire(input, "pointermove", { clientX: x }, "touch"));
		fire(input, "pointerup", { clientX: xs.at(-1) ?? 100 }, "touch");
	}

	const stepper = (dir: -1 | 1): HTMLButtonElement => container.querySelector(`.ss-step-btn[data-step="${dir}"]`) as HTMLButtonElement;

	it("enters edit mode on a touch tap", () => {
		touch();
		fire(input, "click");

		expect(input.readOnly).toBe(false);
		expect(onChange).not.toHaveBeenCalled();
	});

	it("prevents the compatibility mousedown after a touch tap so the click can focus the input", () => {
		touch();
		const press = fire(input, "mousedown");

		expect(press.defaultPrevented).toBe(true);
	});

	it("treats a touch move under 6 px as a tap and emits nothing", () => {
		touch(103, 105);
		fire(input, "click");

		expect(control.getState().value).toBe(1000);
		expect(onChange).not.toHaveBeenCalled();
		expect(input.readOnly).toBe(false);
	});

	it("scrubs from the point the touch leaves the 6 px slop, then does not edit on release", () => {
		touch(107, 117);
		fire(input, "click");

		expect(control.getState().value).toBe(2000);
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(input.readOnly).toBe(true);
	});

	it("ignores a touch tap in auto mode and when locked", () => {
		control.setFromClip("auto");
		touch();
		fire(input, "click");
		control.setFromClip(1000);
		control.setLocked("Merge field: {{ START }}");
		touch();
		fire(input, "click");

		expect(input.readOnly).toBe(true);
	});

	it("forgets a touch tap that never clicked, so a later mouse click does not edit a bound field", () => {
		touch();
		control.setLocked("Merge field: {{ START }}");
		fire(input, "pointerdown", { clientX: 100 });
		fire(input, "pointerup", { clientX: 100 });
		fire(input, "click");

		expect(input.readOnly).toBe(true);
	});

	it("keeps double-click for a pen: it scrubs like a mouse and a bare click does not edit", () => {
		fire(input, "pointerdown", { clientX: 100 }, "pen");
		fire(input, "pointermove", { clientX: 110 }, "pen");
		fire(input, "pointerup", { clientX: 110 }, "pen");
		fire(input, "click");
		expect(control.getState().value).toBe(2000);
		expect(input.readOnly).toBe(true);

		fire(input, "dblclick");
		expect(input.readOnly).toBe(false);
	});

	it("steps 0.1 s per tap and emits once", () => {
		stepper(1).click();
		expect(control.getState().value).toBe(1100);
		expect(onChange).toHaveBeenCalledTimes(1);

		stepper(-1).click();
		expect(control.getState().value).toBe(1000);
		expect(onChange).toHaveBeenCalledTimes(2);
	});

	describe("leaving the text field", () => {
		const press = (key: string): void => {
			input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
		};
		const typeInto = (text: string, leave: () => void = () => input.blur()): void => {
			fire(input, "dblclick");
			input.value = text;
			leave();
		};

		it("emits once when the value changed, on blur and on Enter", () => {
			typeInto("2.5");
			expect(control.getState().value).toBe(2500);
			expect(onChange).toHaveBeenCalledTimes(1);

			typeInto("3", () => press("Enter"));
			expect(control.getState().value).toBe(3000);
			expect(onChange).toHaveBeenCalledTimes(2);
		});

		it("emits nothing when the text is untouched or parses to the same value", () => {
			typeInto("1.0s");
			typeInto("1");
			typeInto("1", () => press("Enter"));

			expect(onChange).not.toHaveBeenCalled();
			expect(input.readOnly).toBe(true);
			expect(input.value).toBe("1.0s");
		});

		it.each([
			[1250, "1.3s"],
			[754500, "12:34"]
		])("leaves %p ms alone when the text it displays as %p is untouched", (start, shown) => {
			control.setFromClip(start);
			typeInto(shown);

			expect(control.getState().value).toBe(start);
			expect(onChange).not.toHaveBeenCalled();
		});

		// A linked value holds 0 only as a stand-in, so a typed 0 is a real edit.
		it("emits a typed time on a linked value even when it equals the stand-in, but not for untouched text", () => {
			control.setFromClip("alias://a" as never);
			typeInto(input.value);
			expect(onChange).not.toHaveBeenCalled();

			typeInto("0");
			expect(control.getState().value).toBe(0);
			expect(onChange).toHaveBeenCalledTimes(1);
		});

		it("emits nothing when the typed time is the one a fractional-millisecond start rounds to", () => {
			control.setFromClip(2.01 * 1000);
			typeInto("2.01");

			expect(onChange).not.toHaveBeenCalled();
		});

		it("emits nothing for text that is not a time, and keeps the value", () => {
			typeInto("soon");

			expect(control.getState().value).toBe(1000);
			expect(onChange).not.toHaveBeenCalled();
			expect(input.value).toBe("1.0s");
		});
	});

	it("emits nothing when an arrow key cannot move the value", () => {
		control.setFromClip(0);
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));

		expect(control.getState().value).toBe(0);
		expect(onChange).not.toHaveBeenCalled();
	});

	it("disables − at zero and both steppers in auto mode or when locked", () => {
		control.setFromClip(0);
		expect(stepper(-1).disabled).toBe(true);
		expect(stepper(1).disabled).toBe(false);

		control.setFromClip("auto");
		expect(stepper(1).disabled).toBe(true);

		control.setFromClip(1000);
		control.setLocked("Merge field: {{ START }}");
		expect(stepper(1).disabled).toBe(true);
		expect(stepper(-1).disabled).toBe(true);
	});

	it("disables − on a length when one more step would take it under 0.1 s", () => {
		const length = new TimingControl("length");
		const mount = container.appendChild(document.createElement("div"));
		length.mount(mount);
		const minus = mount.querySelector('.ss-step-btn[data-step="-1"]') as HTMLButtonElement;

		length.setFromClip(200);
		expect(minus.disabled).toBe(false);
		minus.click();
		expect(length.getState().value).toBe(100);
		expect(minus.disabled).toBe(true);

		length.setFromClip(150);
		expect(minus.disabled).toBe(true);
		length.dispose();
	});

	it("disables both steppers on a linked value and says why", () => {
		control.setFromClip("alias://a" as never);

		[stepper(-1), stepper(1)].forEach(button => {
			expect(button.disabled).toBe(true);
			expect(button.title).toBe("This clip's timing is linked, so it can't be stepped");
		});

		control.setFromClip(1000);
		expect(stepper(1).disabled).toBe(false);
		expect(stepper(1).title).toBe("");
	});

	it("sends only the field that changed, so a linked length is left alone", () => {
		const edit = {
			actions: new Actions(),
			events: { on: jest.fn(), off: jest.fn(), emit: jest.fn() },
			size: { width: 1920, height: 1080 },
			getInternalEvents: jest.fn(),
			getClipId: jest.fn(() => "clip"),
			getDocumentClip: jest.fn(() => ({ start: 1, length: "alias://a" })),
			getResolvedClipById: jest.fn(() => ({ start: 1, length: 4 })),
			getMergeFieldForProperty: jest.fn(() => null),
			updateClipTiming: jest.fn(),
			canDeleteClip: jest.fn(() => true)
		};
		addEditActions(edit as never);
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		(container.querySelector('[data-start-mount] .ss-step-btn[data-step="1"]') as HTMLButtonElement).click();

		expect(edit.updateClipTiming).toHaveBeenCalledTimes(1);
		expect(edit.updateClipTiming).toHaveBeenCalledWith(0, 0, { start: expect.closeTo(1.1) });
		toolbar.dispose();
	});
});

// ============================================================================
// ClipToolbar merge field integration
// ============================================================================

describe("ClipToolbar merge field integration", () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = createTestContainer();
		mockGetMergeFieldForProperty.mockReset();
	});

	afterEach(() => {
		cleanupTestContainer(container);
	});

	function createMockShotstackEdit(overrides: Record<string, unknown> = {}) {
		const events = createMockEventEmitter();
		// Plain object (no ShotstackEdit prototype) — simulates cross-bundle scenario where
		// instanceof fails but duck typing via "mergeFields" in edit succeeds.
		const edit = {
			actions: new Actions(),
			events,
			size: { width: 1920, height: 1080 },
			getInternalEvents: jest.fn(() => events),
			getClipId: jest.fn(() => "test-clip-id"),
			getDocumentClip: jest.fn(() => ({ start: 0, length: 5 })),
			getResolvedClipById: jest.fn(() => ({ start: 0, length: 5 })),
			updateClipTiming: jest.fn(),
			deleteClip: jest.fn(),
			canDeleteClip: jest.fn(() => true),
			getMergeFieldForProperty: mockGetMergeFieldForProperty,
			mergeFields: {
				getAll: jest.fn(() => []),
				get: jest.fn(() => null),
				generateUniqueName: jest.fn((prefix: string) => prefix)
			},
			isValueCompatibleWithClipProperty: jest.fn(() => true),
			applyMergeField: jest.fn(() => Promise.resolve()),
			removeMergeField: jest.fn(() => Promise.resolve()),
			...overrides
		};
		addEditActions(edit as never);
		return edit;
	}

	it("locks a start that clip.set refuses, on an edit without the merge-field calls", () => {
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => (path === "start" ? "START_TIME" : null));
		const edit = createMockShotstackEdit();
		delete (edit as { mergeFields?: unknown }).mergeFields;
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);

		toolbar.show(0, 0);

		const control = (mount: string) => container.querySelector(`[data-${mount}-mount] .ss-timing-control`)!;
		expect(
			["start", "length"].map(mount => [
				control(mount).querySelector<HTMLButtonElement>('.ss-step-btn[data-step="1"]')?.disabled,
				control(mount).querySelector(".ss-timing-tooltip")?.textContent
			])
		).toEqual([
			[true, "Merge field: {{ START_TIME }}"],
			[false, expect.not.stringContaining("Merge field")]
		]);
		toolbar.dispose();
	});

	it("marks start control as merge-bound when start has a merge field", () => {
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => {
			if (path === "start") return "START_TIME";
			return null;
		});

		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const startSection = container.querySelector("[data-start-mount]");
		const startControl = startSection?.querySelector(".ss-timing-control");
		expect(startControl?.hasAttribute("data-locked")).toBe(true);

		const lengthSection = container.querySelector("[data-length-mount]");
		const lengthControl = lengthSection?.querySelector(".ss-timing-control");
		expect(lengthControl?.hasAttribute("data-locked")).toBe(false);

		toolbar.dispose();
	});

	it("marks length control as merge-bound when length has a merge field", () => {
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => {
			if (path === "length") return "CLIP_LENGTH";
			return null;
		});

		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const startSection = container.querySelector("[data-start-mount]");
		const startControl = startSection?.querySelector(".ss-timing-control");
		expect(startControl?.hasAttribute("data-locked")).toBe(false);

		const lengthSection = container.querySelector("[data-length-mount]");
		const lengthControl = lengthSection?.querySelector(".ss-timing-control");
		expect(lengthControl?.hasAttribute("data-locked")).toBe(true);

		toolbar.dispose();
	});

	it("marks both controls as merge-bound when both have merge fields", () => {
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => {
			if (path === "start") return "START_TIME";
			if (path === "length") return "CLIP_LENGTH";
			return null;
		});

		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const startControl = container.querySelector("[data-start-mount] .ss-timing-control");
		const lengthControl = container.querySelector("[data-length-mount] .ss-timing-control");
		expect(startControl?.hasAttribute("data-locked")).toBe(true);
		expect(lengthControl?.hasAttribute("data-locked")).toBe(true);

		toolbar.dispose();
	});

	it("displays resolved merge field value instead of raw placeholder", () => {
		// Document clip has placeholder strings, resolved clip has actual values
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => {
			if (path === "start") return "START_TIME";
			if (path === "length") return "CLIP_LENGTH";
			return null;
		});

		const edit = createMockShotstackEdit({
			// Document clip has placeholder strings (not valid timing values)
			getDocumentClip: jest.fn(() => ({ start: "{{START_TIME}}", length: "{{CLIP_LENGTH}}" })),
			// Resolved clip has the merge field default values applied (10s, 20s)
			getResolvedClipById: jest.fn(() => ({ start: 10, length: 20 }))
		});

		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const startValue = container.querySelector("[data-start-mount] .ss-timing-value") as HTMLInputElement;
		const lengthValue = container.querySelector("[data-length-mount] .ss-timing-value") as HTMLInputElement;

		// Should display the resolved values (10s, 20s), not "0.0s" or garbage
		expect(startValue?.value).toBe("10.0s");
		expect(lengthValue?.value).toBe("20.0s");

		toolbar.dispose();
	});

	it("mounts MergeFieldLabel into each timing control merge mount point", () => {
		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);

		// Both merge mount points should contain a MergeFieldLabel component
		const startMergeMount = container.querySelector("[data-start-mount] .ss-timing-merge-mount");
		const lengthMergeMount = container.querySelector("[data-length-mount] .ss-timing-merge-mount");

		expect(startMergeMount?.querySelector(".ss-merge-label")).toBeTruthy();
		expect(lengthMergeMount?.querySelector(".ss-merge-label")).toBeTruthy();

		toolbar.dispose();
	});

	it("MergeFieldLabel icon button is present in each timing control", () => {
		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);

		const startIcon = container.querySelector("[data-start-mount] .ss-merge-label__icon");
		const lengthIcon = container.querySelector("[data-length-mount] .ss-merge-label__icon");

		expect(startIcon).toBeTruthy();
		expect(lengthIcon).toBeTruthy();

		toolbar.dispose();
	});

	it("clears merge-bound state when no merge fields exist", () => {
		// Initially bound
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => {
			if (path === "start") return "START_TIME";
			return null;
		});

		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const startControl = container.querySelector("[data-start-mount] .ss-timing-control");
		expect(startControl?.hasAttribute("data-locked")).toBe(true);

		// Clear binding
		mockGetMergeFieldForProperty.mockReturnValue(null);

		// Trigger syncState via MergeFieldChanged event
		edit.events.emit(EditEvent.MergeFieldChanged, {});

		expect(startControl?.hasAttribute("data-locked")).toBe(false);

		toolbar.dispose();
	});

	it("subscribes to MergeFieldChanged event", () => {
		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);

		expect(edit.events.on).toHaveBeenCalledWith(EditEvent.MergeFieldChanged, expect.any(Function));

		toolbar.dispose();
	});

	it("unsubscribes from MergeFieldChanged on dispose", () => {
		const edit = createMockShotstackEdit();
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);

		toolbar.dispose();

		expect(edit.events.off).toHaveBeenCalledWith(EditEvent.MergeFieldChanged, expect.any(Function));
	});

	// ────────────────────────────────────────────────────────────────────────
	// wireBindCallback / wireClearCallback regression tests
	// ────────────────────────────────────────────────────────────────────────

	it("bind via Create & Select generates unique name and calls applyMergeField with resolved value", async () => {
		const edit = createMockShotstackEdit({
			getResolvedClipById: jest.fn(() => ({ start: 7.5, length: 3 }))
		});
		(edit.mergeFields.get as jest.Mock).mockReturnValue(null); // no existing field
		(edit.mergeFields.generateUniqueName as jest.Mock).mockReturnValue("START_1");

		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		// Open the start merge field dropdown
		const startIcon = container.querySelector("[data-start-mount] .ss-merge-label__icon") as HTMLElement;
		startIcon.click();

		// Click "Create & Select"
		const createBtn = container.querySelector("[data-start-mount] .ss-merge-label__create") as HTMLElement;
		createBtn.click();

		// Wait for the async applyMergeField promise
		await Promise.resolve();

		expect(edit.mergeFields.generateUniqueName).toHaveBeenCalledWith("START");
		expect(edit.applyMergeField).toHaveBeenCalledWith("test-clip-id", "start", "START_1", "7.5");

		toolbar.dispose();
	});

	it("bind via existing field calls applyMergeField with existing field name and value", async () => {
		const existingField = { name: "MY_START", defaultValue: "5" };
		const edit = createMockShotstackEdit();
		(edit.mergeFields.get as jest.Mock).mockImplementation((...args: unknown[]) => (args[0] === "MY_START" ? existingField : null));
		(edit.mergeFields.getAll as jest.Mock).mockReturnValue([existingField]);

		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		// Open the start merge field dropdown
		const startIcon = container.querySelector("[data-start-mount] .ss-merge-label__icon") as HTMLElement;
		startIcon.click();

		// The field list should contain the existing field — click it
		const fieldBtn = container.querySelector("[data-start-mount] .ss-merge-label__field") as HTMLElement;
		expect(fieldBtn).toBeTruthy();
		fieldBtn.click();

		await Promise.resolve();

		expect(edit.applyMergeField).toHaveBeenCalledWith("test-clip-id", "start", "MY_START", "5");

		toolbar.dispose();
	});

	it("bind rejects incompatible existing field without calling applyMergeField", async () => {
		const incompatibleField = { name: "BAD_FIELD", defaultValue: "not-a-number" };
		const edit = createMockShotstackEdit();
		(edit.mergeFields.get as jest.Mock).mockImplementation((...args: unknown[]) => (args[0] === "BAD_FIELD" ? incompatibleField : null));
		(edit.mergeFields.getAll as jest.Mock).mockReturnValue([incompatibleField]);
		// Mark as incompatible
		(edit.isValueCompatibleWithClipProperty as jest.Mock).mockReturnValue(false);

		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		// Open the start merge field dropdown
		const startIcon = container.querySelector("[data-start-mount] .ss-merge-label__icon") as HTMLElement;
		startIcon.click();

		// The field should be rendered but disabled (no click handler attached)
		const fieldBtn = container.querySelector("[data-start-mount] .ss-merge-label__field") as HTMLElement;
		expect(fieldBtn?.classList.contains("ss-merge-label__field--disabled")).toBe(true);
		fieldBtn.click();

		await Promise.resolve();

		expect(edit.applyMergeField).not.toHaveBeenCalled();

		toolbar.dispose();
	});

	it("clear callback calls removeMergeField with field default value as restore value", async () => {
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => {
			if (path === "length") return "CLIP_LENGTH";
			return null;
		});

		const boundField = { name: "CLIP_LENGTH", defaultValue: "12" };
		const edit = createMockShotstackEdit({
			getDocumentClip: jest.fn(() => ({ start: 0, length: "{{CLIP_LENGTH}}" })),
			getResolvedClipById: jest.fn(() => ({ start: 0, length: 12 }))
		});
		(edit.mergeFields.get as jest.Mock).mockImplementation((...args: unknown[]) => (args[0] === "CLIP_LENGTH" ? boundField : null));
		(edit.mergeFields.getAll as jest.Mock).mockReturnValue([boundField]);

		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		// Open the length merge field dropdown
		const lengthIcon = container.querySelector("[data-length-mount] .ss-merge-label__icon") as HTMLElement;
		lengthIcon.click();

		// The "Clear" button should be present because the label is in bound state
		const clearBtn = container.querySelector("[data-length-mount] .ss-merge-label__clear") as HTMLElement;
		expect(clearBtn).toBeTruthy();
		clearBtn.click();

		await Promise.resolve();

		expect(edit.removeMergeField).toHaveBeenCalledWith("test-clip-id", "length", "12");

		toolbar.dispose();
	});

	it("mixed bound/unbound: bound property reads resolved clip, unbound reads document clip", () => {
		// Only start is bound, length is not
		mockGetMergeFieldForProperty.mockImplementation((_clipId: string, path: string) => {
			if (path === "start") return "MY_START";
			return null;
		});

		const edit = createMockShotstackEdit({
			// Document has placeholder for start, normal value for length
			getDocumentClip: jest.fn(() => ({ start: "{{MY_START}}", length: 8 })),
			// Resolved has merge field default applied for start
			getResolvedClipById: jest.fn(() => ({ start: 15, length: 8 }))
		});

		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const startValue = container.querySelector("[data-start-mount] .ss-timing-value") as HTMLInputElement;
		const lengthValue = container.querySelector("[data-length-mount] .ss-timing-value") as HTMLInputElement;

		// Start should read from resolved clip (15s)
		expect(startValue?.value).toBe("15.0s");
		// Length should read from document clip (8s)
		expect(lengthValue?.value).toBe("8.0s");

		toolbar.dispose();
	});

	// ────────────────────────────────────────────────────────────────────────
	// Scale
	// ────────────────────────────────────────────────────────────────────────

	const scaleField = (): HTMLElement =>
		[...container.querySelectorAll<HTMLElement>(".ss-transform-fields .ss-value-field")].find(
			el => el.querySelector(".ss-value-field__label")?.textContent === "Scale"
		) as HTMLElement;
	const scaleIcon = (): HTMLButtonElement => scaleField().querySelector(".ss-merge-label__icon") as HTMLButtonElement;
	const scaleInput = (): HTMLInputElement => scaleField().querySelector(".ss-value-field__input") as HTMLInputElement;

	function mountScale(overrides: Record<string, unknown> = {}) {
		const edit = createMockShotstackEdit(overrides);
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);
		return { edit, toolbar };
	}

	function chooseCreate(): void {
		scaleIcon().click();
		(scaleField().querySelector(".ss-merge-label__create") as HTMLElement).click();
	}

	it("mounts a merge field label on Scale and on no other transform field", () => {
		const { toolbar } = mountScale();

		const labelled = [...container.querySelectorAll(".ss-transform-fields .ss-value-field")].filter(el => el.querySelector(".ss-merge-label"));
		expect(labelled).toEqual([scaleField()]);
		toolbar.dispose();
	});

	it.each(["image", "video", "text", "rich-text", "svg", "shape", "html", "text-to-image"])("offers the Scale binding on %s clips", type => {
		const { toolbar } = mountScale({ getResolvedClipById: jest.fn(() => ({ start: 0, length: 5, asset: { type } })) });

		expect(scaleIcon().disabled).toBe(false);
		toolbar.dispose();
	});

	it("binds Scale under the SCALE prefix, starting from the clip's current scale", async () => {
		const { edit, toolbar } = mountScale({ getResolvedClipById: jest.fn(() => ({ start: 0, length: 5, scale: 0.5 })) });
		(edit.mergeFields.generateUniqueName as jest.Mock).mockReturnValue("SCALE_1");

		chooseCreate();
		await Promise.resolve();

		expect(edit.mergeFields.generateUniqueName).toHaveBeenCalledWith("SCALE");
		expect(edit.applyMergeField).toHaveBeenCalledWith("test-clip-id", "scale", "SCALE_1", "0.5");
		toolbar.dispose();
	});

	it("binds a clip with no scale at 1, never at 0", async () => {
		const { edit, toolbar } = mountScale();

		chooseCreate();
		await Promise.resolve();

		expect(edit.applyMergeField).toHaveBeenCalledWith("test-clip-id", "scale", "SCALE", "1");
		toolbar.dispose();
	});

	it("clears the Scale binding, restoring the field's value", async () => {
		const bound = { name: "SIZE", defaultValue: "1.5" };
		mockGetMergeFieldForProperty.mockImplementation((_clipId, path) => (path === "scale" ? "SIZE" : null));
		const { edit, toolbar } = mountScale({ getResolvedClipById: jest.fn(() => ({ start: 0, length: 5, scale: 1.5 })) });
		(edit.mergeFields.get as jest.Mock).mockImplementation((...args: unknown[]) => (args[0] === "SIZE" ? bound : null));
		(edit.mergeFields.getAll as jest.Mock).mockReturnValue([bound]);
		edit.events.emit(EditEvent.MergeFieldChanged, {});

		scaleIcon().click();
		(scaleField().querySelector(".ss-merge-label__clear") as HTMLElement).click();
		await Promise.resolve();

		expect(edit.removeMergeField).toHaveBeenCalledWith("test-clip-id", "scale", "1.5");
		toolbar.dispose();
	});

	it("locks a bound Scale on the public edit, without a label", () => {
		mockGetMergeFieldForProperty.mockImplementation((_clipId, path) => (path === "scale" ? "SIZE" : null));
		const edit: Partial<ReturnType<typeof createMockShotstackEdit>> = createMockShotstackEdit({
			getResolvedClipById: jest.fn(() => ({ start: 0, length: 5, scale: 0.8 }))
		});
		delete edit.mergeFields;
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		expect([scaleInput().disabled, scaleField().querySelector(".ss-merge-label")]).toEqual([true, null]);
		toolbar.dispose();
	});

	it("shows a bound Scale as locked under its field name, whatever prefix named the field", () => {
		mockGetMergeFieldForProperty.mockImplementation((_clipId, path) => (path === "scale" ? "MEDIA_SCALE_2" : null));
		const { edit, toolbar } = mountScale({ getResolvedClipById: jest.fn(() => ({ start: 0, length: 5, scale: 0.8 })) });

		expect(scaleField().querySelector(".ss-merge-label__bound-name")?.textContent).toContain("{{ MEDIA_SCALE_2 }}");
		expect(scaleInput().value).toBe("80%");
		expect(scaleInput().disabled).toBe(true);
		expect(scaleField().querySelector(".ss-value-field__reason")?.textContent).toBe("Merge field: {{ MEDIA_SCALE_2 }}");

		mockGetMergeFieldForProperty.mockReturnValue(null);
		edit.events.emit(EditEvent.MergeFieldChanged, {});

		expect(scaleField().querySelector(".ss-merge-label__bound-name")).toBeNull();
		expect(scaleInput().disabled).toBe(false);
		toolbar.dispose();
	});

	it("disables the Scale binding while Scale is keyframed", () => {
		const keyframes = [{ start: 0, length: 1, from: 1, to: 2 }];
		const { edit, toolbar } = mountScale({ getResolvedClipById: jest.fn(() => ({ start: 0, length: 5, scale: keyframes })) });

		expect(scaleIcon().disabled).toBe(true);
		expect(scaleIcon().title).toBe("Remove keyframes before using a merge field");

		(edit.getResolvedClipById as jest.Mock).mockReturnValue({ start: 0, length: 5, scale: 1 });
		edit.events.emit(EditEvent.MergeFieldChanged, {});

		expect(scaleIcon().disabled).toBe(false);
		toolbar.dispose();
	});
});

describe("ClipToolbar timing updates", () => {
	it("leaves a linked length alone when the start changes", () => {
		const container = createTestContainer();
		const edit = {
			actions: new Actions(),
			events: { on: jest.fn(), off: jest.fn(), emit: jest.fn() },
			size: { width: 1920, height: 1080 },
			getInternalEvents: jest.fn(),
			getClipId: jest.fn(() => "clip"),
			getDocumentClip: jest.fn(() => ({ start: 1, length: "alias://a" })),
			getResolvedClipById: jest.fn(() => ({ start: 1, length: 4 })),
			getMergeFieldForProperty: jest.fn(() => null),
			updateClipTiming: jest.fn(),
			canDeleteClip: jest.fn(() => true)
		};
		addEditActions(edit as never);
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const startValue = container.querySelector("[data-start-mount] .ss-timing-value") as HTMLInputElement;
		startValue.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));

		expect(edit.updateClipTiming).toHaveBeenCalledTimes(1);
		expect(edit.updateClipTiming).toHaveBeenCalledWith(0, 0, { start: expect.closeTo(1.1) });
		toolbar.dispose();
		cleanupTestContainer(container);
	});
});

// ============================================================================
// ClipToolbar transform fields
// ============================================================================

describe("ClipToolbar transform fields", () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = createTestContainer();
		mockGetMergeFieldForProperty.mockReset();
	});

	afterEach(() => {
		cleanupTestContainer(container);
	});

	function createEdit(state: { offset?: { x: number }; scale?: number }) {
		const events = createMockEventEmitter();
		const edit = {
			actions: new Actions(),
			events,
			size: { width: 1920, height: 1080 },
			getInternalEvents: jest.fn(() => events),
			getClipId: jest.fn(() => "test-clip-id"),
			getDocumentClip: jest.fn(() => ({ start: 0, length: 5 })),
			getResolvedClipById: jest.fn(() => ({ id: "test-clip-id", start: 0, length: 5, ...state })),
			canDeleteClip: jest.fn(() => true)
		};
		addEditActions(edit as never);
		return edit;
	}

	const valueOf = (label: string): string => {
		const fields = [...container.querySelectorAll(".ss-transform-fields .ss-value-field")];
		const match = fields.find(el => el.querySelector(".ss-value-field__label")?.textContent === label);
		return (match?.querySelector(".ss-value-field__input") as HTMLInputElement).value;
	};

	it("shows X, Y, Scale and Rotation in the clip mode and follows an undo", () => {
		const state = { offset: { x: 0.1 }, scale: 1 };
		const edit = createEdit(state);
		const toolbar = new ClipToolbar(edit as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		expect(valueOf("X")).toBe("192");
		expect(valueOf("Scale")).toBe("100%");

		state.offset = { x: 0.5 };
		state.scale = 0.5;
		edit.events.emit(EditEvent.EditChanged, { source: "undo:setUpdatedClip" });

		expect(valueOf("X")).toBe("960");
		expect(valueOf("Scale")).toBe("50%");
		toolbar.dispose();
	});

	it("shows no merge field label on an edit without merge fields", () => {
		const toolbar = new ClipToolbar(createEdit({ scale: 1 }) as never);
		toolbar.mount(container);
		toolbar.show(0, 0);

		expect(container.querySelector(".ss-transform-fields .ss-merge-label")).toBeNull();
		toolbar.dispose();
	});
});
