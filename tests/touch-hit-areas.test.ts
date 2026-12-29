/**
 * Touch hit areas. jsdom has no layout and ignores media queries, so this guards the rules the design rests on:
 * everything here needs a coarse primary pointer, and the hit areas themselves only reshape boxes.
 * What a finger can actually reach is measured in a real browser.
 */

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";

/** The text between the braces of every at-rule starting with `query`, found by matching braces. */
function mediaBlocks(css: string, query: string): string[] {
	const blocks: string[] = [];
	let from = css.indexOf(query);
	while (from !== -1) {
		const open = css.indexOf("{", from);
		let depth = 1;
		let i = open + 1;
		while (depth > 0 && i < css.length) {
			if (css[i] === "{") depth += 1;
			if (css[i] === "}") depth -= 1;
			i += 1;
		}
		blocks.push(css.slice(open + 1, i - 1));
		from = css.indexOf(query, i);
	}
	return blocks;
}

interface Rule {
	selector: string;
	declarations: Record<string, string>;
}

function rulesIn(blocks: string[]): Rule[] {
	return blocks.flatMap(block =>
		[...block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
			selectors.split(",").map(selector => ({
				selector: selector.trim().replace(/\s+/g, " "),
				declarations: Object.fromEntries(
					body
						.split(";")
						.map(declaration => declaration.split(/:(.*)/s).map(part => part.trim()))
						.filter(([property, value]) => property && value)
				)
			}))
		)
	);
}

const primaryCoarse = rulesIn(mediaBlocks(styles, "@media (pointer: coarse)"));
const declared = (rules: Rule[], selector: string): Record<string, string> =>
	Object.assign({}, ...rules.filter(rule => rule.selector === selector).map(rule => rule.declarations));

// The hit areas: the touch edge, the selected clip's padded handles and the trigger's reach. Hiding handles and moving
// the trigger are visible changes, so they are not held to this.
const CLIP_RULES = primaryCoarse.filter(
	rule => rule.selector === ".ss-clip" || /^\.ss-clip\.selected \.ss-clip-(resize-handle|menu-trigger::before)/.test(rule.selector)
);
// Each property is allowed only on the selectors where it reshapes a box without painting: a handle's padding, and an
// empty pseudo-element. Anywhere else it could move the trigger or pad the label.
const RESHAPES_ONLY_ON: Record<string, RegExp> = {
	"box-sizing": /resize-handle/,
	"background-clip": /resize-handle/,
	"padding-left": /resize-handle/,
	"padding-right": /resize-handle/,
	content: /::before$/,
	position: /::before$/,
	inset: /::before$/
};
const unselectedHandle = ".ss-clip:not(.selected) .ss-clip-resize-handle";
const unselectedTrigger = ".ss-clip:not(.selected) .ss-clip-menu-trigger";
const triggerReach = ".ss-clip.selected .ss-clip-menu-trigger::before";

describe("touch hit areas", () => {
	it("finds the rules it guards", () => {
		expect(CLIP_RULES.length).toBeGreaterThan(0);
		expect(primaryCoarse.length).toBeGreaterThan(0);
	});

	it("only reshapes boxes for the hit areas, painting nothing", () => {
		const disallowed = CLIP_RULES.flatMap(rule =>
			Object.keys(rule.declarations)
				.filter(property => !property.startsWith("--") && !RESHAPES_ONLY_ON[property]?.test(rule.selector))
				.map(property => `${rule.selector} { ${property} }`)
		);

		expect(disallowed).toEqual([]);
		expect(CLIP_RULES.flatMap(rule => (rule.declarations["content"] ? [rule.declarations["content"]] : []))).toEqual(['""']);
	});

	it("leaves every mouse-first machine alone, touchscreen or not", () => {
		// any-pointer also matches a touchscreen laptop driven by a mouse, in whatever media condition it appears
		const anyPointerQueries = [...new Set<string>(styles.match(/@media[^{]*any-pointer[^{]*/g) ?? [])];
		expect(
			rulesIn(anyPointerQueries.flatMap(query => mediaBlocks(styles, query)))
				.map(rule => rule.selector)
				.filter(selector => selector.startsWith(".ss-clip"))
		).toEqual([]);
		[".ss-clip.selected .ss-clip-resize-handle.left", ".ss-clip.selected .ss-clip-resize-handle.right", triggerReach].forEach(selector =>
			expect(primaryCoarse.map(rule => rule.selector)).toContain(selector)
		);
	});

	it("keeps each handle's fill on its outer edge, with no background shorthand on hover and no !important", () => {
		expect(declared(CLIP_RULES, ".ss-clip.selected .ss-clip-resize-handle")["background-clip"]).toBe("content-box");
		// The `background` shorthand would reset background-clip on hover
		const hoverHandles = rulesIn(mediaBlocks(styles, "@media (hover: hover)")).filter(rule => rule.selector.includes("ss-clip-resize-handle"));
		expect(hoverHandles.length).toBeGreaterThan(0);
		expect(hoverHandles.filter(rule => "background" in rule.declarations)).toEqual([]);
		expect(CLIP_RULES.flatMap(rule => Object.values(rule.declarations)).filter(value => value.includes("!important"))).toEqual([]);
	});

	it("styles a trim handle's hover only where the primary pointer hovers", () => {
		// Chrome's touch adjustment pulls a nearby touch onto an element with hover styles. Rules are compared as a list,
		// not by name, because the same selector outside the hover block is exactly the rule this guards against.
		const handleHover = (rules: Rule[]) =>
			rules.map(rule => rule.selector).filter(selector => /ss-clip-resize-handle.*:(hover|active)/.test(selector));
		const scoped = handleHover(rulesIn(mediaBlocks(styles, "@media (hover: hover)")));

		expect(scoped.length).toBeGreaterThan(0);
		expect(handleHover(rulesIn([styles]))).toEqual(scoped);
	});

	it("gives each handle at least 24px, under half the clip", () => {
		const edge = declared(CLIP_RULES, ".ss-clip")["--ss-touch-edge"];

		expect(Number(edge.match(/clamp\((\d+)px/)?.[1])).toBeGreaterThanOrEqual(24);
		expect(Number(edge.match(/(\d+)cqw\)$/)?.[1])).toBeLessThan(50);
	});

	it("reaches the trigger's hit area to 24px, away from the handle", () => {
		const [top, right, bottom, left] = declared(CLIP_RULES, triggerReach)["inset"].split(" ").map(parseFloat);

		expect(16 - left - right).toBeGreaterThanOrEqual(24);
		expect(16 - top - bottom).toBeGreaterThanOrEqual(24);
		expect(right).toBe(0);
	});

	it("hides handles and the trigger on unselected clips only where the primary pointer is coarse", () => {
		[unselectedHandle, unselectedTrigger].forEach(selector => expect(declared(primaryCoarse, selector)["display"]).toBe("none"));
	});

	it("moves the menu trigger out of the handle's reach where the primary pointer is coarse", () => {
		expect(declared(primaryCoarse, ".ss-clip-menu-trigger")["right"]).toBe("var(--ss-touch-edge)");
	});
});

describe("compact timeline", () => {
	const compact = (selector: string) => declared(primaryCoarse, `[data-ss-tier="compact"] ${selector}`);

	it("gives the content a right gutter as wide as the left, counted once whether or not an engine counts end margins", () => {
		expect({ "box-sizing": declared(rulesIn([styles]), ".ss-tracks-content")["box-sizing"], ...compact(".ss-tracks-content") }).toEqual({
			"box-sizing": "content-box",
			"margin-right": "0",
			"padding-right": "var(--ss-timeline-padding)"
		});
	});

	it("turns off the playhead's handle and the hover ghost, and stops the scroller bouncing past either end", () => {
		expect(compact(".ss-playhead-handle")).toEqual({ "pointer-events": "none" });
		expect(compact(".ss-playhead-ghost")).toEqual({ display: "none" });
		expect(compact(".ss-timeline-tracks")).toEqual({ "overscroll-behavior-x": "none" });
	});
});

describe("lifted clip look", () => {
	const lifted = (rules: Rule[]) => rules.filter(rule => rule.selector.includes("ss-clip--lifted"));

	it("styles a lifted clip only where the primary pointer is coarse", () => {
		expect(lifted(primaryCoarse).length).toBeGreaterThan(0);
		expect(lifted(rulesIn([styles]))).toEqual(lifted(primaryCoarse));
	});

	it("animates only its scale, and not for reduced motion", () => {
		const reduced = lifted(rulesIn(mediaBlocks(styles, "@media (pointer: coarse) and (prefers-reduced-motion: reduce)")));

		expect(lifted(primaryCoarse)[0].declarations["transition"]).toMatch(/^transform [^,]+$/);
		expect(reduced.map(rule => rule.declarations["transition"])).toEqual(["none"]);
	});

	it("comes after the selected and dragging rules, which share its specificity", () => {
		const order = rulesIn([styles]).map(rule => rule.selector);
		const rivals = [order.lastIndexOf(".ss-clip.selected"), order.lastIndexOf(".ss-clip.dragging")];

		expect(Math.min(...rivals)).toBeGreaterThanOrEqual(0);
		expect(order.indexOf(".ss-clip.ss-clip--lifted")).toBeGreaterThan(Math.max(...rivals));
	});
});

describe("trim handle tabs", () => {
	const all = rulesIn([styles]);
	const tabs = (rules: Rule[]) => rules.filter(rule => /ss-clip-resize-handle[^ ]*::(before|after)$/.test(rule.selector));
	const tab = (side: "left" | "right") => declared(primaryCoarse, `.ss-clip-resize-handle.${side}::before`);
	const grip = ".ss-clip-resize-handle::after";

	it("draws a 12px tab in the clip's colour on each handle, only where the primary pointer is coarse", () => {
		expect(tabs(primaryCoarse).length).toBeGreaterThan(0);
		expect(tabs(all)).toEqual(tabs(primaryCoarse));
		expect(declared(primaryCoarse, ".ss-clip-resize-handle::before")).toMatchObject({
			width: "12px",
			top: "-2px",
			bottom: "-2px",
			background: "var(--clip-border, #3b82f6)"
		});
		expect(tab("left")["border-radius"]).toBe("5px 0 0 5px");
		expect(tab("right")["border-radius"]).toBe("0 5px 5px 0");
	});

	it("puts each tab outside its edge, the left one clear of the clip's 3px left border as well", () => {
		expect(tab("left")["right"]).toBe("calc(100% + 5px)");
		expect(tab("right")["left"]).toBe("calc(100% + 2px)");
	});

	it("centres a 2px grip in each tab", () => {
		expect(declared(primaryCoarse, grip)).toMatchObject({ width: "2px", height: "clamp(14px, 26%, 18px)", background: "rgba(255, 255, 255, 0.9)" });
		// The grip sits 5px in from the tab's inner edge, so its 2px centres in the 12px tab
		const [left, right] = ["left", "right"].map(side => declared(primaryCoarse, `.ss-clip-resize-handle.${side}::after`));
		expect(left["right"]).toBe("calc(100% + 10px)");
		expect(right["left"]).toBe("calc(100% + 7px)");
	});

	it("lets a selected or trimming clip overflow only where the primary pointer is coarse, its content clipping instead", () => {
		const overflowing = (rules: Rule[]) => rules.filter(rule => rule.selector.startsWith(".ss-clip") && rule.declarations["overflow"] === "visible");

		["selected", "resizing"].forEach(state => {
			expect(declared(primaryCoarse, `.ss-clip.${state}`)).toMatchObject({ overflow: "visible", "z-index": "1" });
			expect(declared(primaryCoarse, `.ss-clip.${state} .ss-clip-content`)["overflow"]).toBe("hidden");
		});
		expect(overflowing(primaryCoarse).length).toBeGreaterThan(0);
		expect(overflowing(all)).toEqual(overflowing(primaryCoarse));
		expect(declared(all, ".ss-clip")["overflow"]).toBe("hidden");
	});

	it("keeps the handles and the selection ring of a clip being trimmed, only where the primary pointer is coarse", () => {
		const trimming = (rules: Rule[]) =>
			rules.filter(
				rule =>
					rule.selector.startsWith(".ss-clip.resizing") &&
					["overflow", "z-index", "display", "outline", "outline-offset", "box-shadow"].some(property => property in rule.declarations)
			);
		const ring = (selector: string) => {
			const { outline, "outline-offset": offset, "box-shadow": shadow } = declared(all, selector);
			return { outline, offset, shadow: shadow?.replace(/\s+/g, " ") };
		};

		expect(declared(primaryCoarse, ".ss-clip.resizing .ss-clip-resize-handle")["display"]).toBe("block");
		// The tabs are placed against the selected ring, so the trimming clip draws the same one, halo included
		expect(ring(".ss-clip.resizing")).toEqual(ring(".ss-clip.selected"));
		expect(ring(".ss-clip.resizing").shadow).toContain("color-mix");
		expect(trimming(all)).toEqual(trimming(primaryCoarse));
	});

	it("shows a trimming clip's handles by coming after the rule that hides an unselected clip's, which shares its specificity", () => {
		const order = rulesIn([styles]).map(rule => rule.selector);
		const rival = order.lastIndexOf(unselectedHandle);

		expect(rival).toBeGreaterThanOrEqual(0);
		expect(order.indexOf(".ss-clip.resizing .ss-clip-resize-handle")).toBeGreaterThan(rival);
	});

	it("keeps the grip at 3:1 or better on every clip colour, going dark where white falls short", () => {
		const channels = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
		const luminance = (rgb: number[]) => {
			const [r, g, b] = rgb.map(channel => channel / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		const contrast = (a: number[], b: number[]) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
		const whiteGrip = (colour: number[]) => colour.map(channel => 0.9 * 255 + 0.1 * channel);
		const darkGrip = (colour: number[]) => colour.map(channel => 0.45 * channel);
		const colours = all.flatMap(rule =>
			rule.declarations["--clip-border"] ? [{ selector: rule.selector, hex: rule.declarations["--clip-border"] }] : []
		);
		const fallback = declared(primaryCoarse, ".ss-clip-resize-handle::before")["background"].match(/#[0-9a-f]{6}/)?.[0] ?? "";
		const dark = primaryCoarse
			.filter(rule => rule.selector.endsWith(" .ss-clip-resize-handle::after") && rule.declarations["background"] === "rgba(0, 0, 0, 0.55)")
			.map(rule => rule.selector.replace(" .ss-clip-resize-handle::after", ""));

		expect(colours.length).toBeGreaterThan(10);
		expect(colours.filter(({ hex }) => !/^#[0-9a-f]{6}$/.test(hex))).toEqual([]);
		expect(contrast(whiteGrip(channels(fallback)), channels(fallback))).toBeGreaterThanOrEqual(3);
		expect(
			colours
				.filter(({ hex }) => contrast(whiteGrip(channels(hex)), channels(hex)) < 3)
				.map(({ selector }) => selector)
				.sort()
		).toEqual([...dark].sort());
		expect(colours.filter(({ selector, hex }) => dark.includes(selector) && contrast(darkGrip(channels(hex)), channels(hex)) < 3)).toEqual([]);
	});
});

describe("a timeline without the mark it carries while it has the clip menu", () => {
	const all = rulesIn([styles]);
	const unmarked = ".ss-html-timeline:not([data-ss-clip-menu])";

	it("gives a clip no menu button, on any pointer", () => {
		expect(declared(all, `${unmarked} .ss-clip-menu-trigger`)["display"]).toBe("none");
		expect(declared(primaryCoarse, `${unmarked} .ss-clip-menu-trigger`)).toEqual({});
	});

	it("keeps a clip's timing badge on hover and selection, as only the mark fades it, and adds no weight to the rule", () => {
		const fades = all.filter(({ selector, declarations }) => selector.endsWith(".ss-clip-badge") && declarations["opacity"] === "0");

		expect(fades.map(({ selector }) => selector)).toEqual(
			[".ss-clip:hover .ss-clip-menu-trigger ~", ".ss-clip.selected .ss-clip-menu-trigger ~", ".ss-clip:hover", ".ss-clip.selected"].map(
				clip => `:where([data-ss-clip-menu]) ${clip} .ss-clip-badge`
			)
		);
	});

	it("takes back the button's room in a selected clip, where the primary pointer is coarse", () => {
		expect(declared(primaryCoarse, `${unmarked} .ss-clip.selected .ss-clip-content`)["padding-right"]).toBe("var(--ss-touch-edge)");
	});
});

it("makes the canvas a block on touch, where a root sized by its canvas would otherwise grow on every refit", () => {
	const canvas = (rules: Rule[]): Rule[] => rules.filter(rule => rule.selector === "[data-shotstack-studio] > canvas");

	expect(canvas(primaryCoarse)).toEqual([{ selector: "[data-shotstack-studio] > canvas", declarations: { display: "block" } }]);
	expect(canvas(rulesIn([styles]))).toEqual(canvas(primaryCoarse));
});
