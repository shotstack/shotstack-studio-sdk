/**
 * @jest-environment jsdom
 */
import { ClipComponent } from "@timeline/components/clip/clip-component";
import { RulerComponent } from "@timeline/components/ruler/ruler-component";
import type { ClipState } from "@timeline/timeline.types";

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";

// jsdom has no PointerEvent
function pointerEvent(type: string, pointerType: string, clientX = 0): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		pointerType: { value: pointerType },
		pointerId: { value: 1 },
		clientX: { value: clientX },
		button: { value: 0 },
		shiftKey: { value: false },
		ctrlKey: { value: false },
		metaKey: { value: false }
	});
	return event;
}

describe("ClipComponent selection by pointer type", () => {
	const clip = {
		id: "clip-0-2",
		trackIndex: 0,
		clipIndex: 2,
		config: { start: 0, length: 1, asset: { type: "image", src: "image.png" } },
		visualState: "normal",
		timingIntent: { start: 0, length: 1 }
	} as ClipState;

	const createClip = () => {
		const onSelect = jest.fn();
		const { element } = new ClipComponent(clip, {
			showBadges: false,
			onSelect,
			getRenderer: () => undefined,
			getDecorations: () => [],
			getRows: () => [],
			aiAssetNumbers: new Map()
		});
		return { onSelect, element };
	};

	it("selects on a touch tap, not when the touch lands", () => {
		const { onSelect, element } = createClip();

		element.dispatchEvent(pointerEvent("pointerdown", "touch"));
		expect(onSelect).not.toHaveBeenCalled();

		element.dispatchEvent(pointerEvent("pointerup", "touch"));
		expect(onSelect).toHaveBeenCalledWith(0, 2, false);
	});

	it("leaves the selection alone when the browser takes a touch pan", () => {
		const { onSelect, element } = createClip();

		element.dispatchEvent(pointerEvent("pointerdown", "touch"));
		element.dispatchEvent(pointerEvent("pointercancel", "touch"));

		expect(onSelect).not.toHaveBeenCalled();
	});

	it("selects when a mouse button goes down", () => {
		const { onSelect, element } = createClip();

		element.dispatchEvent(pointerEvent("pointerdown", "mouse"));
		expect(onSelect).toHaveBeenCalledWith(0, 2, false);

		element.dispatchEvent(pointerEvent("pointerup", "mouse"));
		expect(onSelect).toHaveBeenCalledTimes(1);
	});
});

describe("clip touch-action", () => {
	const appended: Element[] = [];

	afterEach(() => {
		appended.splice(0).forEach(element => element.remove());
	});

	/** Mounts the SDK stylesheet and a clip in `visualState`, returning the clip's element. */
	const mountClip = (visualState: string): HTMLElement => {
		const sheet = document.createElement("style");
		sheet.textContent = styles;
		document.head.appendChild(sheet);
		const component = new ClipComponent(
			{
				id: "clip-1-0",
				trackIndex: 1,
				clipIndex: 0,
				config: { start: 5, length: 4, asset: { type: "image", src: "image.png" } },
				visualState,
				isFocused: false,
				timingIntent: { start: 5, length: 4 }
			} as ClipState,
			{
				showBadges: true,
				onSelect: jest.fn(),
				onMenuClick: jest.fn(),
				getRenderer: () => undefined,
				getDecorations: () => [],
				getRows: () => [],
				aiAssetNumbers: new Map()
			}
		);
		component.draw();
		document.body.appendChild(component.element);
		appended.push(sheet, component.element);
		return component.element;
	};

	/** Style rules that set `property` to `value`. */
	const rulesSetting = (property: string, value: string): CSSStyleRule[] =>
		[...document.styleSheets]
			.flatMap(styleSheet => [...styleSheet.cssRules])
			.filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.style.getPropertyValue(property) === value);

	/** Every element of a clip in `visualState`, with whether a `touch-action: none` rule matches it. */
	const touchActionNone = (visualState: string) => {
		const clip = mountClip(visualState);
		const noneRules = rulesSetting("touch-action", "none");
		return [clip, ...clip.querySelectorAll("*")].map(element => ({
			name: element.getAttribute("class") ?? element.tagName.toLowerCase(),
			none: noneRules.some(rule => element.matches(rule.selectorText))
		}));
	};

	// iOS Safari keeps panning from a child of the selected clip when the clip's own touch-action is all that changed
	it("is none on every element of the selected clip a finger can land on", () => {
		expect(touchActionNone("selected").filter(({ none }) => !none)).toEqual([]);
	});

	it("leaves every element of an unselected clip free to pan", () => {
		expect(touchActionNone("normal").filter(({ none }) => none)).toEqual([]);
	});

	it("passes a touch on the icon through to the clip", () => {
		const icon = mountClip("selected").querySelector(".ss-clip-icon") as Element;

		expect(rulesSetting("pointer-events", "none").filter(rule => icon.matches(rule.selectorText))).not.toEqual([]);
	});
});

describe("RulerComponent touch scrub", () => {
	const createRuler = () => {
		const onSeek = jest.fn();
		const ruler = new RulerComponent({ onSeek });
		let captured: number | null = null;
		ruler.element.setPointerCapture = (id: number) => {
			captured = id;
		};
		ruler.element.hasPointerCapture = (id: number) => captured === id;
		return { onSeek, element: ruler.element };
	};

	// 16px timeline padding at the default 50px per second
	it("seeks where a touch lands and follows it across the ruler", () => {
		const { onSeek, element } = createRuler();

		element.dispatchEvent(pointerEvent("pointerdown", "touch", 116));
		element.dispatchEvent(pointerEvent("pointermove", "touch", 266));

		expect(onSeek.mock.calls).toEqual([[2], [5]]);
	});

	it("leaves the mouse to click to seek", () => {
		const { onSeek, element } = createRuler();

		element.dispatchEvent(pointerEvent("pointerdown", "mouse", 116));
		element.dispatchEvent(pointerEvent("pointermove", "mouse", 266));
		expect(onSeek).not.toHaveBeenCalled();

		element.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 266 }));
		expect(onSeek).toHaveBeenCalledWith(5);
	});
});
