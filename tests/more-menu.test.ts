/**
 * @jest-environment jsdom
 */

import { MoreMenu, type MoreMenuItem } from "@timeline/components/action-bar/more-menu";

const ITEMS: MoreMenuItem[] = [
	{ name: "one", label: "One" },
	{ name: "two", label: "Two", keepOpen: true },
	{ name: "three", label: "Three" }
];

describe("MoreMenu", () => {
	let trigger: HTMLButtonElement;
	let onSelect: jest.Mock;
	let menu: MoreMenu;

	const open = () => document.body.querySelector<HTMLElement>('[role="menu"]');
	const items = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
	const key = (name: string) => items()[0].parentElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));

	beforeEach(() => {
		trigger = document.body.appendChild(document.createElement("button"));
		onSelect = jest.fn();
		menu = new MoreMenu(trigger, ITEMS, onSelect);
	});

	afterEach(() => {
		menu.close();
		document.body.innerHTML = "";
	});

	it("opens a menu of its items, focuses the first, and closes on a second tap", () => {
		expect([trigger.getAttribute("aria-haspopup"), trigger.getAttribute("aria-expanded")]).toEqual(["menu", "false"]);

		menu.toggle();

		expect(open()?.className).toBe("ss-clip-context-menu ss-action-menu");
		expect(open()?.parentElement).toBe(document.body);
		expect(items().map(item => [item.textContent, item.type, item.tabIndex])).toEqual([
			["One", "button", -1],
			["Two", "button", -1],
			["Three", "button", -1]
		]);
		expect(document.activeElement).toBe(items()[0]);
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(menu.isOpen).toBe(true);

		menu.toggle();
		expect(open()).toBeNull();
		expect([trigger.getAttribute("aria-expanded"), menu.isOpen]).toEqual(["false", false]);
	});

	it("leaves out the items it opens without", () => {
		menu.toggle(new Set(["two"]));

		expect(items().map(item => item.textContent)).toEqual(["One", "Three"]);
	});

	it("builds one menu per opening", () => {
		menu.toggle();
		menu.toggle();
		menu.toggle();

		expect(document.body.querySelectorAll('[role="menu"]')).toHaveLength(1);
	});

	it("dims items with aria-disabled, before it opens and while open, leaving them real and focusable", () => {
		menu.update(new Set(["two"]));
		menu.toggle();
		const before = items();
		expect(before.map(item => item.getAttribute("aria-disabled"))).toEqual(["false", "true", "false"]);

		menu.update(new Set(["one", "three"]));

		expect(items()).toEqual(before);
		expect(items().map(item => item.getAttribute("aria-disabled"))).toEqual(["true", "false", "true"]);
		expect(items().map(item => item.disabled)).toEqual([false, false, false]);
	});

	it("selects a dimmed item all the same, once, and closes", () => {
		menu.update(new Set(["one"]));
		menu.toggle();

		items()[0].click();

		expect(onSelect.mock.calls).toEqual([["one"]]);
		expect(open()).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});

	it("stays open after an item that asks to", () => {
		menu.toggle();

		items()[1].click();

		expect(onSelect.mock.calls).toEqual([["two"]]);
		expect(open()).not.toBeNull();
	});

	it("moves focus with the arrow keys, round the ends, and with Home and End", () => {
		menu.toggle();
		const focused = () => items().indexOf(document.activeElement as HTMLButtonElement);

		key("ArrowDown");
		expect(focused()).toBe(1);
		key("ArrowDown");
		key("ArrowDown");
		expect(focused()).toBe(0);
		key("ArrowUp");
		expect(focused()).toBe(2);
		key("Home");
		expect(focused()).toBe(0);
		key("End");
		expect(focused()).toBe(2);
	});

	it("lists an element as it is, its controls among the arrow keys' stops, opening past a field and leaving it its own keys", () => {
		const element = document.createElement("div");
		const field = element.appendChild(document.createElement("input"));
		const button = element.appendChild(document.createElement("button"));
		menu = new MoreMenu(trigger, [{ name: "view", label: "", element }, ...ITEMS], onSelect);
		const press = (target: HTMLElement, name: string) =>
			target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));

		menu.toggle();
		const opened = [element.parentElement?.getAttribute("role"), document.activeElement === button];
		press(button, "ArrowDown");
		const next = document.activeElement?.textContent;
		field.focus();
		const typed = press(field, "ArrowDown");

		expect([opened, next, typed, document.activeElement === field]).toEqual([["group", true], "One", true, true]);
	});

	it("dims only its own items, leaving a listed element's controls their own state", () => {
		const element = document.createElement("div");
		const [bold, play] = ["bold", "play"].map(action => {
			const control = element.appendChild(document.createElement("button"));
			control.dataset["action"] = action;
			return control;
		});
		bold.setAttribute("aria-disabled", "true");
		menu = new MoreMenu(trigger, [{ name: "view", label: "", element }, ...ITEMS], onSelect);

		menu.update(new Set(["play", "one"]));
		menu.toggle();

		expect([bold.getAttribute("aria-disabled"), play.getAttribute("aria-disabled"), items()[0].getAttribute("aria-disabled")]).toEqual([
			"true",
			null,
			"true"
		]);
	});

	it.each(["select", "range", "radio", "date"])("leaves the arrow keys to a listed %s, which moves by them itself", kind => {
		const element = document.createElement("div");
		const control = element.appendChild(
			kind === "select" ? document.createElement("select") : Object.assign(document.createElement("input"), { type: kind })
		);
		element.appendChild(document.createElement("button"));
		menu = new MoreMenu(trigger, [{ name: "view", label: "", element }, ...ITEMS], onSelect);
		menu.toggle();
		control.focus();

		const kept = control.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));

		expect([kept, document.activeElement === control]).toEqual([true, true]);
	});

	it("names a listed element's group by its label, and leaves one without a label unnamed", () => {
		const [named, unnamed] = [document.createElement("div"), document.createElement("div")];
		menu = new MoreMenu(
			trigger,
			[
				{ name: "captions", label: "Captions", element: named },
				{ name: "other", label: "", element: unnamed }
			],
			onSelect
		);

		menu.toggle();

		expect([named, unnamed].map(element => element.parentElement?.getAttribute("aria-label"))).toEqual(["Captions", null]);
	});

	it("stays open with a listed field focused when only the height changes, as a keyboard rising for the field does", () => {
		const element = document.createElement("div");
		const field = element.appendChild(document.createElement("input"));
		menu = new MoreMenu(trigger, [{ name: "view", label: "", element }, ...ITEMS], onSelect);
		menu.toggle();
		field.focus();
		const height = window.innerHeight;

		Object.defineProperty(window, "innerHeight", { configurable: true, value: height / 2 });
		window.dispatchEvent(new Event("resize"));
		Object.defineProperty(window, "innerHeight", { configurable: true, value: height });

		expect([open() !== null, document.activeElement === field]).toEqual([true, true]);
	});

	it("moves focus without scrolling, as a scroll while it opens would close it", () => {
		const focus = jest.spyOn(HTMLElement.prototype, "focus");

		menu.toggle();
		key("ArrowDown");
		key("Escape");

		expect(focus).toHaveBeenCalledTimes(3);
		expect(focus.mock.calls).toEqual([[{ preventScroll: true }], [{ preventScroll: true }], [{ preventScroll: true }]]);
		focus.mockRestore();
	});

	it("closes on Escape with focus back on its trigger", () => {
		menu.toggle();

		key("Escape");

		expect(open()).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});

	it("closes on Tab, handing focus to its trigger so Tab carries on from there", () => {
		menu.toggle();

		expect(key("Tab")).toBe(true);

		expect(open()).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});

	it("keeps the keys it handles from the editor's own shortcuts, which would move the clip or start playback", () => {
		const shortcut = jest.fn();
		document.addEventListener("keydown", shortcut);
		menu.toggle();

		["ArrowDown", "ArrowLeft", " ", "Escape"].forEach(key);

		expect(shortcut).not.toHaveBeenCalled();
		document.removeEventListener("keydown", shortcut);
	});

	it("closes on a press outside, but not on one inside or on its trigger, which toggles it", () => {
		menu.toggle();

		items()[0].dispatchEvent(new Event("pointerdown", { bubbles: true }));
		trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		expect(open()).not.toBeNull();

		document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		expect(open()).toBeNull();
	});

	it.each<[string, () => void]>([
		[
			"the window narrowing",
			() => {
				const width = window.innerWidth;
				Object.defineProperty(window, "innerWidth", { configurable: true, value: width - 100 });
				window.dispatchEvent(new Event("resize"));
				Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
			}
		],
		["anything scrolling", () => document.body.dispatchEvent(new Event("scroll"))],
		["a new placement", () => menu.setPlacement("toolbar")],
		["being closed", () => menu.close()]
	])("closes on %s", (_, close) => {
		menu.toggle();

		close();

		expect(open()).toBeNull();
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
	});

	it("stays open while its own list scrolls, as that is not the page moving", () => {
		menu.toggle();

		open()!.dispatchEvent(new Event("scroll"));
		items()[1].dispatchEvent(new Event("scroll"));

		expect(open()).not.toBeNull();
	});

	it("stays open when told the placement it already has", () => {
		menu.setPlacement("toolbar");
		menu.toggle();

		menu.setPlacement("toolbar");

		expect(open()).not.toBeNull();
	});

	it("leaves no listener behind once closed", () => {
		const added = jest.spyOn(document, "addEventListener");
		const removed = jest.spyOn(document, "removeEventListener");
		const windowAdded = jest.spyOn(window, "addEventListener");
		const windowRemoved = jest.spyOn(window, "removeEventListener");

		menu.toggle();
		menu.close();

		expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(added.mock.calls.map(([type]) => type).sort());
		expect(windowRemoved.mock.calls.map(([type]) => type).sort()).toEqual(windowAdded.mock.calls.map(([type]) => type).sort());
		jest.restoreAllMocks();
	});

	describe("position", () => {
		const size = { width: 200, height: 150 };

		beforeAll(() => {
			Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => size.width });
			Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => size.height });
		});

		afterAll(() => {
			// @ts-expect-error - restores jsdom's own layout-less defaults
			delete HTMLElement.prototype.offsetWidth;
			// @ts-expect-error - as above
			delete HTMLElement.prototype.offsetHeight;
		});

		it.each<["bottom" | "toolbar" | "above" | "left", [number, number, number, number], [number, number]]>([
			// Above the bar, leaving the status line's room between: 500 - 150 - 44
			["bottom", [400, 500, 44, 52], [322, 306]],
			["toolbar", [400, 20, 44, 44], [322, 72]],
			["bottom", [0, 500, 44, 52], [4, 306]],
			["bottom", [1000, 500, 44, 52], [820, 306]],
			["bottom", [400, 100, 44, 52], [322, 4]],
			["toolbar", [400, 700, 44, 44], [322, 614]],
			// Directly above, or beside a trigger docked at the screen's edge, 8px clear of it
			["above", [400, 500, 44, 52], [322, 342]],
			["left", [900, 300, 44, 44], [692, 247]],
			["left", [100, 300, 44, 44], [4, 247]]
		])("opens %s a trigger at %j on the screen at %j, kept inside it", (placement, [left, top, width, height], [x, y]) => {
			trigger.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
			menu.setPlacement(placement);

			menu.toggle();

			expect([open()!.style.left, open()!.style.top]).toEqual([`${x}px`, `${y}px`]);
		});

		it("follows its trigger when only the height changes, as the page settles over a rising keyboard", () => {
			const at = (top: number) => {
				trigger.getBoundingClientRect = () => ({ left: 400, top, width: 44, height: 44, right: 444, bottom: top + 44 }) as DOMRect;
			};
			const height = window.innerHeight;
			at(500);
			menu.setPlacement("above");
			menu.toggle();
			const opened = open()!.style.top;

			at(300);
			Object.defineProperty(window, "innerHeight", { configurable: true, value: height - 200 });
			window.dispatchEvent(new Event("resize"));
			Object.defineProperty(window, "innerHeight", { configurable: true, value: height });

			expect([opened, open()?.style.top]).toEqual(["342px", "142px"]);
		});
	});

	describe("within bounds", () => {
		const LIST = 362;
		const windowHeight = window.innerHeight;
		const at = (top: number) => {
			trigger.getBoundingClientRect = () => ({ left: 300, top, width: 44, height: 44, right: 344, bottom: top + 44 }) as DOMRect;
		};

		beforeAll(() => {
			Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 170 });
			Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
				configurable: true,
				get(this: HTMLElement) {
					return Math.min(LIST, parseFloat(this.style.maxHeight) || LIST);
				}
			});
		});

		afterAll(() => {
			// @ts-expect-error - restores jsdom's own layout-less defaults
			delete HTMLElement.prototype.offsetWidth;
			// @ts-expect-error - as above
			delete HTMLElement.prototype.offsetHeight;
		});

		beforeEach(() => {
			Object.defineProperty(window, "innerHeight", { configurable: true, value: 714 });
		});

		afterEach(() => {
			Object.defineProperty(window, "innerHeight", { configurable: true, value: windowHeight });
			jest.restoreAllMocks();
		});

		it("caps a menu above its trigger to the room between the bounds' top and the trigger, and scrolls it", () => {
			at(283);
			menu.setBounds(() => ({ top: 20, bottom: 360 }) as DOMRect);
			menu.setPlacement("above");

			menu.toggle();

			// 283 - 8 clear of the trigger - 20 - 4 clear of the top
			expect([open()!.style.maxHeight, open()!.style.boxSizing, open()!.style.overflowY, open()!.style.overscrollBehavior]).toEqual([
				"251px",
				"border-box",
				"auto",
				"contain"
			]);
			expect(open()!.style.top).toBe("24px");
		});

		it("caps a menu beside its trigger to the bounds' height and centres it within them", () => {
			at(246);
			menu.setBounds(() => ({ top: 0, bottom: 285 }) as DOMRect);
			menu.setPlacement("left");

			menu.toggle();

			expect([open()!.style.maxHeight, open()!.style.top]).toEqual(["277px", "4px"]);
		});

		it("leaves a menu with no bounds uncapped", () => {
			at(283);
			menu.setPlacement("above");

			menu.toggle();

			expect([open()!.style.maxHeight, open()!.style.overflowY]).toEqual(["", ""]);
		});

		it("brings the focused item into view as the arrow keys move through a capped list", () => {
			const scrollIntoView = jest.spyOn(HTMLElement.prototype, "scrollIntoView");
			at(283);
			menu.setBounds(() => ({ top: 20, bottom: 360 }) as DOMRect);
			menu.setPlacement("above");
			menu.toggle();

			key("ArrowDown");

			expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		});
	});
});
