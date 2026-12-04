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

describe("timeline toolbar in the touch tiers", () => {
	const tiered = (rules: Rule[]) => rules.filter(rule => rule.selector.includes("data-ss-tier"));

	it("styles only the two touch tiers, only where the primary pointer is coarse", () => {
		expect(tiered(primaryCoarse).length).toBeGreaterThan(0);
		expect(tiered(rulesIn([styles]))).toEqual(tiered(primaryCoarse));
		expect(tiered(primaryCoarse).filter(rule => !/^\[data-ss-tier="(compact|touch-wide)"\] /.test(rule.selector))).toEqual([]);
	});

	it.each(["compact", "touch-wide"])("gives %s 44px toolbar buttons with their icons as they are, and no zoom slider", tier => {
		const rules = tiered(primaryCoarse).filter(rule => rule.selector.startsWith(`[data-ss-tier="${tier}"] `));

		expect(declared(rules, `[data-ss-tier="${tier}"] .ss-timeline-toolbar .ss-toolbar-btn`)).toEqual({ width: "44px", height: "44px" });
		expect(declared(rules, `[data-ss-tier="${tier}"] .ss-zoom-slider`)).toEqual({ display: "none" });
		expect(rules.filter(rule => rule.selector.includes("svg"))).toEqual([]);
	});

	it("keeps the time clear of − and + on a phone-width compact toolbar, truncating it instead", () => {
		const compact = (selector: string) => declared(tiered(primaryCoarse), `[data-ss-tier="compact"] ${selector}`);
		const button = parseFloat(compact(".ss-timeline-toolbar .ss-toolbar-btn")["width"]);

		// The zoom group is two buttons 8px apart, inset 12px from the toolbar's edge
		expect(parseFloat(compact(".ss-playback-controls")["right"])).toBeGreaterThanOrEqual(12 + 2 * button + 8);
		expect(compact(".ss-time-display")).toMatchObject({ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" });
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

describe("hover", () => {
	const all = rulesIn([styles]);
	const gated = rulesIn(mediaBlocks(styles, "@media (hover: hover)"));
	const hovers = (rules: Rule[], scope: RegExp) => rules.filter(rule => scope.test(rule.selector) && rule.selector.includes(":hover"));

	it.each([/^\.ss-toolbar-btn/, /^\.ss-action-bar /, /^\.ss-action-menu/, /^\.ss-clip-context-menu-item/])(
		"highlights %s only where the primary input can hover, so a tap leaves nothing stuck",
		scope => {
			expect(hovers(all, scope).length).toBeGreaterThan(0);
			expect(hovers(all, scope)).toEqual(hovers(gated, scope));
		}
	);
});

describe("action bar", () => {
	const all = rulesIn([styles]);
	const button = ".ss-action-bar .ss-toolbar-btn";
	const sized = (rules: Rule[]) => rules.filter(rule => rule.selector === button && "width" in rule.declarations);

	it("makes its buttons finger-sized only where the primary pointer is coarse", () => {
		expect(sized(primaryCoarse).map(rule => rule.declarations)).toEqual([{ width: "44px", height: "44px" }]);
		expect(sized(all)).toEqual(sized(primaryCoarse));
	});

	it("keeps its buttons their size in a squeezed row", () => {
		expect(declared(all, button)["flex"]).toBe("none");
	});

	it("is a 64px row that grows past the home indicator, and takes no height of its own in the toolbar", () => {
		expect(declared(all, '.ss-action-bar[data-placement="bottom"]')).toMatchObject({
			"min-height": "64px",
			"padding-bottom": "env(safe-area-inset-bottom, 0px)",
			"flex-shrink": "0",
			"box-sizing": "border-box"
		});
		expect(declared(all, '.ss-action-bar[data-placement="toolbar"]')["height"]).toBeUndefined();
	});

	it("labels its buttons in 52px columns in the bottom row, and shows icons alone in the toolbar", () => {
		const bottomButton = '.ss-action-bar[data-placement="bottom"] .ss-toolbar-btn';

		expect(declared(all, bottomButton)).toMatchObject({ height: "52px", "flex-direction": "column", "min-width": "44px" });
		expect(declared(all, ".ss-action-bar .ss-action-label")["display"]).toBe("none");
		expect(declared(all, '.ss-action-bar[data-placement="bottom"] .ss-action-label')["display"]).toBe("block");
	});

	it("takes a hidden button out of the row, which its own display would otherwise keep", () => {
		expect(declared(all, `${button}[hidden]`)["display"]).toBe("none");
	});

	it("floats the status chip clear of the row without catching a tap, and keeps it rendered when empty", () => {
		expect(declared(all, ".ss-action-bar .ss-action-status")).toMatchObject({ position: "absolute", "pointer-events": "none" });
		expect(declared(all, '.ss-action-bar[data-placement="bottom"] .ss-action-status')["bottom"]).toMatch(/^calc\(100% \+/);
		expect(declared(all, '.ss-action-bar[data-placement="toolbar"] .ss-action-status')["top"]).toMatch(/^calc\(100% \+/);
		expect(all.map(rule => rule.selector)).not.toContain(".ss-action-bar .ss-action-status:empty");
		expect(Object.values(declared(all, ".ss-action-bar .ss-action-status")).join(" ")).not.toMatch(/display:\s*none/);
	});

	it("lifts the toolbar over the ruler only while the bar sits in it, and keeps the resize divider above", () => {
		const lifted = '.ss-timeline-toolbar:has(.ss-action-bar[data-placement="toolbar"])';
		const raise = Number(declared(all, lifted)["z-index"]);

		expect(declared(all, ".ss-timeline-toolbar")["z-index"]).toBeUndefined();
		expect(raise).toBeGreaterThan(0);
		expect(raise).toBeLessThan(Number(declared(all, ".ss-timeline-divider")["z-index"]));
		expect(all.filter(rule => /^\.ss-timeline-toolbar\b/.test(rule.selector) && "z-index" in rule.declarations).map(rule => rule.selector)).toEqual([
			lifted
		]);
	});

	it("scrolls the bottom row before a button drops under 44px, outside the status chip so the chip isn't clipped", () => {
		const buttons = '.ss-action-bar[data-placement="bottom"] .ss-action-buttons';
		const bottomButton = declared(all, '.ss-action-bar[data-placement="bottom"] .ss-toolbar-btn');

		expect(declared(all, buttons)).toMatchObject({ "overflow-x": "auto", "scrollbar-width": "none" });
		expect(rulesIn([styles]).some(rule => rule.selector === `${buttons}::-webkit-scrollbar` && rule.declarations["display"] === "none")).toBe(true);
		expect(bottomButton["min-width"]).toBe("44px");
		expect(bottomButton["flex"]).toMatch(/^1 0 /);
		expect(declared(all, '.ss-action-bar[data-placement="bottom"]')["overflow"]).toBeUndefined();
		expect(declared(all, ".ss-action-bar .ss-action-status")["position"]).toBe("absolute");
	});

	it("dims a disabled button, and rings a focused one as the timeline rings its other controls", () => {
		expect(declared(all, `${button}[aria-disabled="true"]`)["opacity"]).toBeDefined();
		expect(declared(all, ".ss-clip-error-badge:focus-visible")["outline"]).toBeDefined();
		expect(declared(all, `${button}:focus-visible`)).toEqual(declared(all, ".ss-clip-error-badge:focus-visible"));
	});
});

describe("action menu", () => {
	const all = rulesIn([styles]);
	const item = ".ss-action-menu .ss-clip-context-menu-item";

	it("makes its items finger-sized only where the primary pointer is coarse", () => {
		expect(declared(primaryCoarse, item)["min-height"]).toBe("44px");
		expect(declared(all, item)["min-height"]).toBe(declared(primaryCoarse, item)["min-height"]);
	});

	it("dims an item that can't act, as the clip context menu dims a disabled one", () => {
		expect(declared(all, `${item}[aria-disabled="true"]`)["color"]).toBe(declared(all, ".ss-clip-context-menu-item:disabled")["color"]);
	});
});
