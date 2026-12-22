/**
 * @jest-environment jsdom
 */
import { EditEvent, type EditEventMap } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { CanvasSettings } from "@core/ui/canvas-settings";

import contextOf from "./helpers/plugin-context";

describe("CanvasSettings", () => {
	let events: EventEmitter<EditEventMap>;
	let edit: {
		events: EventEmitter<EditEventMap>;
		getOutputSize: jest.Mock;
		getOutputFps: jest.Mock;
		getTimelineBackground: jest.Mock;
		setOutputSize: jest.Mock;
		setOutputFps: jest.Mock;
		setTimelineBackground: jest.Mock;
	};
	let commitSize: jest.Mock;
	let settings: CanvasSettings;

	const radio = (name: string, value: string) => settings.element.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!;
	const field = (label: string) => settings.element.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
	const checked = () =>
		Object.fromEntries(
			["size", "background", "fps"].map(name => [
				name,
				settings.element.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? null
			])
		);
	const fields = () => [field("Width").value, field("Height").value, field("Custom color").value];
	const fire = (input: HTMLElement, type: string) => input.dispatchEvent(new Event(type, { bubbles: true }));

	function create(overrides: Partial<typeof edit> = {}): void {
		edit = {
			events,
			getOutputSize: jest.fn(() => ({ width: 1080, height: 1920 })),
			getOutputFps: jest.fn(() => 30),
			getTimelineBackground: jest.fn(() => "#ef4444"),
			setOutputSize: jest.fn(),
			setOutputFps: jest.fn(),
			setTimelineBackground: jest.fn(),
			...overrides
		};
		commitSize = jest.fn();
		settings = new CanvasSettings(contextOf(edit), commitSize);
		document.body.append(settings.element);
	}

	beforeEach(() => {
		events = new EventEmitter<EditEventMap>();
	});

	afterEach(() => {
		settings.dispose();
	});

	it("checks the edit's size, background and frame rate, each in a group of its own", () => {
		create();

		expect([...settings.element.querySelectorAll("legend")].map(legend => legend.textContent)).toEqual(["Size", "Background", "Frame rate"]);
		expect(checked()).toEqual({ size: "1080x1920", background: "#EF4444", fps: "30" });
		expect(fields()).toEqual(["1080", "1920", "#ef4444"]);
	});

	it("checks nothing in a group whose value is off its list, keeping the size and colour in their fields", () => {
		create({
			getOutputSize: jest.fn(() => ({ width: 1000, height: 1000 })),
			getTimelineBackground: jest.fn(() => "123456"),
			getOutputFps: jest.fn(() => 50)
		});

		expect(checked()).toEqual({ size: null, background: null, fps: null });
		expect(fields()).toEqual(["1000", "1000", "#123456"]);
	});

	it.each([EditEvent.OutputResized, EditEvent.OutputFpsChanged, EditEvent.TimelineBackgroundChanged, EditEvent.TimelineUpdated])(
		"follows %s",
		name => {
			create();
			edit.getOutputSize.mockReturnValue({ width: 1280, height: 720 });
			edit.getOutputFps.mockReturnValue(60);
			edit.getTimelineBackground.mockReturnValue("#3B82F6");

			events.emit(name, {} as never);

			expect(checked()).toEqual({ size: "1280x720", background: "#3B82F6", fps: "60" });
		}
	);

	it("writes 25 fps once: choosing it calls setOutputFps(25), and choosing it again writes nothing", () => {
		create();

		radio("fps", "25").click();
		radio("fps", "25").click();

		expect(edit.setOutputFps.mock.calls).toEqual([[25]]);
	});

	it("writes a chosen size and swatch through the edit", () => {
		create();

		radio("size", "1080x1080").click();
		radio("background", "#3B82F6").click();

		expect(edit.setOutputSize.mock.calls).toEqual([[1080, 1080]]);
		expect(edit.setTimelineBackground.mock.calls).toEqual([["#3B82F6"]]);
	});

	it("commits the colour field on change, not on each input", () => {
		create();
		const colour = field("Custom color");

		["#111111", "#222222"].forEach(value => {
			colour.value = value;
			fire(colour, "input");
		});
		expect(edit.setTimelineBackground).not.toHaveBeenCalled();

		fire(colour, "change");
		expect(edit.setTimelineBackground.mock.calls).toEqual([["#222222"]]);
	});

	it("hands a typed width or height, with both fields, to the custom-size commit", () => {
		create();
		field("Width").value = "1000";

		fire(field("Width"), "change");
		fire(field("Height"), "change");

		expect(commitSize.mock.calls).toEqual([
			[field("Width"), field("Height")],
			[field("Width"), field("Height")]
		]);
		expect(edit.setOutputSize).not.toHaveBeenCalled();
	});

	it("keeps a submit, such as a phone keyboard's Go, from reloading the page", () => {
		create();
		const submit = new Event("submit", { cancelable: true });

		settings.element.dispatchEvent(submit);

		expect(submit.defaultPrevented).toBe(true);
	});

	it("leaves an edit that cannot resolve its frame rate before load() to fail there", () => {
		const unresolved = jest.fn(() => {
			throw new Error("unresolved");
		});

		expect(() => create({ getOutputFps: unresolved })).not.toThrow();
		expect(checked()).toEqual({ size: "1080x1920", background: "#EF4444", fps: null });
	});

	it("removes every listener it added, and its element, when disposed", () => {
		const on = jest.spyOn(events, "on");
		const off = jest.spyOn(events, "off");
		create();

		settings.dispose();

		const added = on.mock.calls.map(([name, listener]) => [name, listener] as const);
		expect(added.map(([name]) => name)).toEqual([
			EditEvent.OutputResized,
			EditEvent.OutputFpsChanged,
			EditEvent.TimelineBackgroundChanged,
			EditEvent.TimelineUpdated
		]);
		added.forEach(([name, listener]) => expect(off).toHaveBeenCalledWith(name, listener));
		expect(settings.element.isConnected).toBe(false);
	});
});
