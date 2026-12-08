/**
 * @jest-environment jsdom
 */
import { trackRangeDrag } from "@core/ui/range-drag";

describe("trackRangeDrag", () => {
	it.each([
		["a tap", ["pointerdown", "pointerup"], []],
		[
			"an Android vertical swipe, whose touch the browser cancels to scroll",
			["pointerdown:touch", "touchstart", "pointercancel:touch", "lostpointercapture:touch", "touchend"],
			[]
		],
		["keyboard input", ["input", "change"], ["input"]],
		["a drag released without a change", ["pointerdown", "input", "pointerup"], ["start", "input", "end"]],
		["a drag whose change comes before its release", ["pointerdown", "input", "change", "pointerup"], ["start", "input", "end"]],
		["a drag whose release comes before its change", ["pointerdown", "input", "pointerup", "change"], ["start", "input", "end"]],
		["a mouse drag the browser cancels", ["pointerdown:mouse", "input", "pointercancel:mouse"], ["start", "input", "end"]],
		["a mouse drag that loses its capture", ["pointerdown:mouse", "input", "lostpointercapture:mouse"], ["start", "input", "end"]],
		[
			"an Android drag on a styled range, whose touch is cancelled early and which ends at touchend before a late change",
			["pointerdown:touch", "touchstart", "input", "pointercancel:touch", "lostpointercapture:touch", "input", "input", "touchend", "change"],
			["start", "input", "input", "input", "end"]
		],
		[
			"an Android stylus drag on a styled range, a pen pointer that also sends touch events",
			["pointerdown:pen", "touchstart", "input", "pointercancel:pen", "lostpointercapture:pen", "input", "input", "touchend", "change"],
			["start", "input", "input", "input", "end"]
		],
		[
			"an Android drag back to the start, which ends at touchend alone",
			["pointerdown:touch", "touchstart", "input", "pointercancel:touch", "lostpointercapture:touch", "input", "touchend"],
			["start", "input", "input", "end"]
		],
		[
			"a touch drag the browser cancels outright",
			["pointerdown:touch", "touchstart", "input", "pointercancel:touch", "input", "touchcancel"],
			["start", "input", "input", "end"]
		],
		[
			"an iOS drag",
			["pointerdown:touch", "touchstart", "input", "input", "pointerup:touch", "lostpointercapture:touch", "touchend", "change"],
			["start", "input", "input", "end"]
		],
		[
			"an iOS track tap, whose input follows its release",
			["pointerdown:touch", "touchstart", "pointerup:touch", "lostpointercapture:touch", "touchend", "input", "change"],
			["input"]
		],
		[
			"a mouse drag the browser cancels after a touch drag",
			["pointerdown:touch", "touchstart", "input", "pointerup:touch", "touchend", "pointerdown:mouse", "input", "pointercancel:mouse"],
			["start", "input", "end", "start", "input", "end"]
		],
		["keyboard input after a drag", ["pointerdown", "input", "input", "pointerup", "input"], ["start", "input", "input", "end", "input"]],
		["two drags", ["pointerdown", "input", "pointerup", "pointerdown", "input", "change"], ["start", "input", "end", "start", "input", "end"]]
	])("%s", (_name, events, expected) => {
		const range = document.createElement("input");
		const calls: string[] = [];
		trackRangeDrag(
			range,
			(type, handler) => range.addEventListener(type, handler),
			() => calls.push("start"),
			() => calls.push("end")
		);
		// The caller's own listener, registered after the helper's, sees the drag already open
		range.addEventListener("input", () => calls.push("input"));

		// "type:pointerType" gives a pointer event its pointerType, which jsdom's Event lacks
		events.forEach(event => {
			const [type, pointerType] = event.split(":");
			range.dispatchEvent(Object.assign(new Event(type), { pointerType }));
		});

		expect(calls).toEqual(expected);
	});

	it("leaves the pointer uncaptured, so WebKit's thumb follows it", () => {
		const range = document.createElement("input");
		range.setPointerCapture = jest.fn();
		trackRangeDrag(range, (type, handler) => range.addEventListener(type, handler), jest.fn(), jest.fn());

		range.dispatchEvent(new Event("pointerdown"));

		expect(range.setPointerCapture).not.toHaveBeenCalled();
	});

	it("listens for touchstart passively, so a swipe that starts on the range scrolls without waiting for it", () => {
		const listen = jest.fn();
		trackRangeDrag(document.createElement("input"), listen, jest.fn(), jest.fn());

		expect(listen).toHaveBeenCalledWith("touchstart", expect.any(Function), { passive: true });
	});
});
