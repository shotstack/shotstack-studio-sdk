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
// The properties panel's own rules, on any pointer, as the panel shows only where a layout docks it
const panelRules = rulesIn(mediaBlocks(styles, "@media all"));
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

describe("canvas strip in the touch tiers", () => {
	const strip = (selector = "") => declared(primaryCoarse, `.ss-canvas-toolbar${selector}`);

	it("docks the strip 8px up from the stage, centred on it and no wider, or 8px in from its right edge when vertical", () => {
		expect(strip('[data-layout="strip"]')).toMatchObject({
			left: "calc(50% + (var(--ss-stage-left, 0px) - var(--ss-stage-right, 0px)) / 2)",
			bottom: "8px",
			"max-width": "calc(100% - var(--ss-stage-left, 0px) - var(--ss-stage-right, 0px) - 16px)",
			transform: "translateX(-50%)"
		});
		expect(strip('[data-layout="strip-vertical"]')).toMatchObject({
			right: "calc(var(--ss-properties-right, 0px) + var(--ss-panel-right, 0px) + 8px)",
			top: "50%"
		});
	});

	it("keeps the strip to one line, capped by the stage on its long side, so what overflows moves to More", () => {
		const horizontal = strip('[data-layout="strip"]');

		expect(horizontal["flex-flow"]).toBe("row nowrap");
		expect(strip('[data-layout="strip-vertical"]')).toMatchObject({ "max-height": "calc(100% - 16px)", "box-sizing": "border-box" });
		expect(horizontal["box-sizing"]).toBe("border-box");
	});

	it("hides a zoom button the strip has moved into More", () => {
		const rule = rulesIn([styles]).find(candidate => candidate.selector === ".ss-canvas-zoom-btn[hidden]");

		expect(rule && declared([rule], ".ss-canvas-zoom-btn[hidden]")).toEqual({ display: "none" });
	});

	it.each(["compact", "touch-wide"])("gives %s 44px buttons, 1 by 24 dividers, and popups that open upward", tier => {
		const rule = (selector: string) => declared(primaryCoarse, `[data-ss-tier="${tier}"] ${selector}`);

		expect(rule(".ss-canvas-toolbar-btn")).toEqual({ width: "44px", height: "44px" });
		expect(strip('[data-layout="strip"] .ss-canvas-toolbar-divider')).toMatchObject({ width: "1px", height: "24px" });
		expect(strip('[data-layout="strip"] .ss-canvas-toolbar-popup')).toMatchObject({ bottom: "calc(100% + 10px)", top: "auto" });
		expect(strip("[data-layout] .ss-canvas-toolbar-popup")).toMatchObject({
			"box-sizing": "border-box",
			"max-height": "min(240px, var(--ss-popup-room, 240px))"
		});
		expect(rule(".ss-asset-toolbar")["display"]).toMatch(/^none/);
	});

	it("shapes the strip only where the primary pointer is coarse", () => {
		const shaped = (rules: Rule[]) => rules.filter(rule => rule.selector.includes("data-layout"));

		expect(shaped(primaryCoarse).length).toBeGreaterThan(0);
		expect(shaped(rulesIn([styles]))).toEqual(shaped(primaryCoarse));
	});
});

describe("properties sheet and pane", () => {
	const panel = (rules: Rule[]) => rules.filter(rule => rule.selector.includes("ss-properties"));
	// What a coarse pointer gets
	const coarse = (selector: string) => declared([...primaryCoarse, ...panelRules], selector);

	it("styles the sheet and its launcher with the panel's own rules", () => {
		expect(panel(panelRules).length).toBeGreaterThan(0);
		expect(panel(rulesIn([styles]))).toEqual(panel(panelRules));
	});

	// A held layout can outlast the tier, so the panel styles itself
	it("keys on the panel, not the tier", () => {
		expect(panel(panelRules).filter(rule => rule.selector.includes("data-ss-tier"))).toEqual([]);
	});

	it("wraps X, Y, Scale and Rotation to the panel on any pointer, each field capped at its width so its range wraps under the input", () => {
		expect(declared(panelRules, ".ss-properties .ss-value-field")).toMatchObject({
			"box-sizing": "border-box",
			"max-width": "100%",
			"flex-wrap": "wrap",
			height: "auto"
		});
		expect(declared(panelRules, ".ss-properties .ss-transform-fields")).toEqual({ "flex-wrap": "wrap" });
		expect(declared(panelRules, ".ss-properties .ss-clip-toolbar-transform")).toEqual({ flex: "1 1 100%", "margin-left": "0" });
	});

	it("keeps a value field 28px high with a mouse and 44px on touch, which the panel's stronger selector would override", () => {
		const heights = (rules: Rule[], selector: string) =>
			rules.filter(rule => rule.selector === selector).flatMap(({ declarations }) => declarations["min-height"] ?? []);
		const mouse = rulesIn(mediaBlocks(styles, "@media not all and (pointer: coarse)"));

		expect(heights(mouse, ".ss-properties .ss-value-field")).toEqual(["28px"]);
		expect(heights(rulesIn([styles]), ".ss-properties .ss-value-field")).toEqual(["28px"]);
		expect(heights(primaryCoarse, ".ss-value-field")).toEqual(["44px"]);
	});

	it("pins the sheet to the screen's bottom edge, out of the canvas's flow, clear of the home indicator", () => {
		expect(coarse('.ss-properties[data-position="bottom"]')).toMatchObject({
			position: "fixed",
			left: "0",
			right: "0",
			bottom: "0",
			height: "35vh",
			"max-height": "50vh",
			"padding-bottom": "env(safe-area-inset-bottom)",
			"border-radius": "12px 12px 0 0"
		});
		expect(coarse(".ss-properties-body")).toMatchObject({ "overflow-y": "auto" });
		expect(coarse(".ss-properties-launcher")).toMatchObject({ position: "absolute", top: "8px" });
	});

	it("docks the side pane 8px inside the root, as wide as the room it claims less 8px either side, clear of a landscape notch", () => {
		expect(coarse('.ss-properties[data-position="side"]')).toMatchObject({
			position: "absolute",
			top: "8px",
			right: "8px",
			bottom: "8px",
			width: "calc(var(--ss-properties-right, 0px) - 16px)",
			"padding-right": "max(12px, env(safe-area-inset-right))"
		});
	});

	it("docks a pane on the left as on the right, clear of a notch on that edge", () => {
		expect(coarse('.ss-properties[data-side="left"]')).toMatchObject({
			left: "8px",
			right: "auto",
			width: "calc(var(--ss-properties-left, 0px) - 16px)",
			"padding-left": "max(12px, env(safe-area-inset-left))",
			"padding-right": "12px"
		});
	});

	it("centres the launcher on the stage the pane and the vertical strip leave, no wider than it less a margin", () => {
		expect(coarse(".ss-properties-launcher")).toMatchObject({
			left: "calc(50% + (var(--ss-stage-left, 0px) - var(--ss-stage-right, 0px)) / 2)",
			"box-sizing": "border-box",
			"max-width": "calc(100% - var(--ss-stage-left, 0px) - var(--ss-stage-right, 0px) - 16px)"
		});
	});

	it("lays a wrapper's sections out in the bar's column as the bar's own, while a hidden wrapper stays hidden", () => {
		[
			".ss-properties .ss-media-toolbar-visual:not(.hidden)",
			".ss-properties .ss-media-toolbar-volume:not(.hidden)",
			".ss-properties .ss-media-toolbar-speed:not(.hidden)",
			".ss-properties .ss-media-toolbar-audio:not(.hidden)",
			".ss-properties .ss-tti-dimensions-section",
			".ss-properties .ss-tti-visual-section"
		].forEach(selector => expect(coarse(selector)).toEqual({ display: "contents" }));
	});

	it("scrolls a tool row that doesn't fit sideways with no scrollbar, and gives it a line of its own in the pane's header", () => {
		expect(coarse(".ss-properties-tools")).toMatchObject({
			display: "flex",
			gap: "4px",
			"min-width": "0",
			"overflow-x": "auto",
			"scrollbar-width": "none"
		});
		expect(coarse(".ss-properties-tools::-webkit-scrollbar")).toEqual({ display: "none" });
		expect(coarse(".ss-properties-tools[hidden]")).toEqual({ display: "none" });
		expect(coarse(".ss-properties-header .ss-properties-tools")).toEqual({ flex: "1 0 100%" });
	});

	it("hides a hosted bar's own mode toggle and drag handle, and undoes its floating position", () => {
		[
			".ss-properties-body .ss-toolbar-mode-toggle",
			".ss-properties-body .ss-toolbar-mode-divider",
			".ss-properties-body .ss-toolbar-drag-handle"
		].forEach(selector => expect(coarse(selector)["display"]).toBe("none"));
		[
			".ss-properties .ss-clip-toolbar",
			".ss-properties .ss-media-toolbar",
			".ss-properties .ss-toolbar",
			".ss-properties .ss-tti-toolbar",
			".ss-properties .ss-tts-toolbar",
			".ss-properties .ss-generate-toolbar"
		].forEach(selector => expect(coarse(selector)).toMatchObject({ position: "static", transform: "none !important" }));
	});

	it("lays a hosted generate bar out as the prompt across the line, then the model giving way to Options and Generate, all 44px buttons a tap reaches", () => {
		expect(coarse(".ss-properties .ss-generate-toolbar")).toMatchObject({ "flex-wrap": "wrap" });
		expect(coarse(".ss-properties .ss-ai-prompt-input")).toMatchObject({ flex: "1 0 100%", width: "auto", height: "44px" });
		expect(coarse(".ss-properties .ss-ai-picker-wrap")).toMatchObject({ flex: "1 1 0", "min-width": "0" });
		expect(coarse(".ss-properties .ss-ai-picker-wrap:has(> .visible)")).toMatchObject({ "flex-basis": "100%" });
		expect(coarse(".ss-properties .ss-ai-picker")).toMatchObject({ "max-width": "100%" });
		expect(coarse(".ss-properties .ss-generate-toolbar .ss-media-toolbar-btn")).toMatchObject({
			"flex-wrap": "nowrap",
			height: "44px",
			"pointer-events": "auto"
		});
		// A disabled Options would otherwise show its tooltip as a label
		expect(coarse(".ss-properties .ss-generate-toolbar .ss-media-toolbar-btn:disabled::after")["content"]).toBe("none");
	});

	it("keeps Options red in the sheet while the model lacks a setting, the only sign a touch gets of why Generate is dimmed", () => {
		expect(coarse(".ss-properties .ss-generate-toolbar .ss-media-toolbar-btn:enabled:not(.has-error)")["background"]).toBe(
			"rgba(255, 255, 255, 0.08)"
		);
		expect(coarse(".ss-properties .ss-generate-toolbar .ss-ai-picker.has-error")["background"]).toBe("rgba(248, 113, 113, 0.12)");
	});

	it("keeps the model list shut in the sheet until its button opens it, the chevron showing it can", () => {
		expect(coarse(".ss-properties .ss-ai-model-popup:not(.visible)")["display"]).toBe("none");
		expect(coarse(".ss-properties .ss-ai-picker .chevron")["display"]).toBe("inline");
	});

	it("wraps a generation's status and error in the sheet, where a touch can't hover for the rest, and gives the status's action 44px", () => {
		[".ss-properties .ss-ai-note", ".ss-properties .ss-ai-error"].forEach(selector =>
			expect(coarse(selector)).toMatchObject({ "max-width": "none", "white-space": "normal" })
		);
		expect(coarse(".ss-properties .ss-ai-error")).toMatchObject({ "box-sizing": "border-box", flex: "1 0 100%" });
		expect(coarse(".ss-properties .ss-ai-generate-group.has-status > .ss-ai-note:not([hidden])")).toMatchObject({
			height: "auto",
			"min-height": "44px"
		});
	});

	it("lays a hosted media bar out as one column of open sections, each label only naming its own", () => {
		expect(coarse(".ss-properties .ss-media-toolbar")).toMatchObject({ "flex-direction": "column", "align-items": "stretch" });
		expect(coarse(".ss-properties .ss-media-toolbar-popup")).toMatchObject({
			position: "static",
			display: "block",
			transform: "none",
			width: "100%",
			"min-width": "0"
		});
		[
			".ss-properties .ss-media-toolbar-divider",
			".ss-properties .ss-media-toolbar-popup::before",
			".ss-properties .ss-media-toolbar-btn .chevron"
		].forEach(selector => expect(coarse(selector)["display"]).toBe("none"));
		expect(coarse(".ss-properties .ss-media-toolbar-btn")).toMatchObject({ background: "none", "pointer-events": "none" });
	});

	it("hides a locked section's controls and puts the reason on its label", () => {
		expect(coarse(".ss-properties .ss-media-toolbar-btn:disabled + .ss-media-toolbar-popup")["display"]).toBe("none");
		expect(coarse(".ss-properties .ss-media-toolbar-btn:disabled::after")).toMatchObject({
			content: "attr(title)",
			color: "rgba(255, 255, 255, 0.6)"
		});
	});

	it("gives the media sections 44px targets, with preset rows that wrap to the pane", () => {
		[
			".ss-properties .ss-transition-tab",
			".ss-properties .ss-transition-effect",
			".ss-properties .ss-transition-dir",
			".ss-properties .ss-effect-type",
			".ss-properties .ss-effect-variant",
			".ss-properties .ss-effect-dir",
			".ss-properties .ss-media-toolbar-preset",
			".ss-properties .ss-duck-clip",
			".ss-properties .ss-advanced-option"
		].forEach(selector => expect(coarse(selector)).toMatchObject({ "box-sizing": "border-box", "min-height": "44px" }));
		[".ss-properties .ss-transition-speed-btn", ".ss-properties .ss-effect-speed-btn", ".ss-properties .ss-media-toolbar-keyframe-btn"].forEach(
			selector => expect(coarse(selector)).toMatchObject({ "flex-basis": "44px", width: "44px", height: "44px" })
		);
		[
			".ss-properties input.ss-media-toolbar-slider-value",
			".ss-properties input.ss-toolbar-popup-value",
			".ss-properties .ss-dynamic-input",
			".ss-properties .ss-toolbar-slider",
			".ss-properties .ss-media-toolbar-slider"
		].forEach(selector => expect(coarse(selector)["height"]).toBe("44px"));
		expect(coarse(".ss-properties .ss-media-toolbar-slider")["background"]).toBe("none");
		expect(coarse(".ss-properties .ss-media-toolbar-presets")["grid-template-columns"]).toBe("repeat(auto-fit, minmax(52px, 1fr))");
		expect(coarse(".ss-properties .ss-media-toolbar-keyframe-header")["flex-wrap"]).toBe("wrap");
		expect(coarse(".ss-properties .ss-toggle::after")).toMatchObject({ position: "absolute", inset: "-12px 0 -12px -8px" });
	});

	it("borders the media fields at 3:1, fits 100% in a value at the touch font, and rings each focused control inside its own box, which the pane body would clip", () => {
		[
			".ss-properties input.ss-media-toolbar-slider-value",
			".ss-properties input.ss-toolbar-popup-value",
			".ss-properties .ss-dynamic-input:not(.error)"
		].forEach(selector => expect(coarse(selector)["border-color"]).toBe("rgba(255, 255, 255, 0.4)"));
		[".ss-properties input.ss-media-toolbar-slider-value", ".ss-properties input.ss-toolbar-popup-value"].forEach(selector =>
			expect(coarse(selector)["max-width"]).toBe("64px")
		);
		[".ss-properties .ss-media-toolbar :focus-visible", ".ss-properties .ss-toggle input:focus-visible + .ss-toggle-slider"].forEach(selector =>
			expect(coarse(selector)).toMatchObject({ outline: "2px solid #2563eb", "outline-offset": "-2px" })
		);
	});

	it("lays a hosted text bar out in wrapped rows, each popup open as a full-width section under the label naming it", () => {
		expect(coarse(".ss-properties .ss-toolbar")).toMatchObject({ "flex-wrap": "wrap" });
		[
			".ss-properties .ss-toolbar > .ss-toolbar-dropdown",
			".ss-properties .ss-toolbar > .ss-toolbar-color-wrap",
			".ss-properties .ss-toolbar > .ss-toolbar-group"
		].forEach(selector => expect(coarse(selector)).toMatchObject({ "flex-basis": "100%", "min-width": "0" }));
		expect(coarse(".ss-properties .ss-toolbar-popup")).toMatchObject({
			position: "static",
			display: "block",
			transform: "none",
			width: "100%",
			"min-width": "0"
		});
		expect(coarse('.ss-properties .ss-toolbar [data-action$="-toggle"]')).toMatchObject({ "pointer-events": "none", background: "none" });
		['.ss-properties .ss-toolbar [data-action="weight-toggle"]::before', '.ss-properties .ss-toolbar [data-action="font-toggle"]::before'].forEach(
			selector => expect(coarse(selector)["content"]).toBe("attr(title)")
		);
	});

	it("hides the size presets, the dividers, a header its label repeats, and a label that is only an icon, a swatch or a value", () => {
		[
			".ss-properties .ss-toolbar-divider",
			".ss-properties .ss-toolbar-popup::before",
			".ss-properties .ss-toolbar-popup--size",
			".ss-properties .ss-toolbar-btn--text-edit + .ss-toolbar-popup > .ss-toolbar-popup-header",
			...["font-color", "spacing", "background", "stroke"].map(name => `.ss-properties .ss-toolbar [data-action="${name}-toggle"]`),
			...["weight", "font"].map(name => `.ss-properties .ss-toolbar [data-action="${name}-toggle"] > *`)
		].forEach(selector => expect(coarse(selector)["display"]).toBe("none"));
	});

	it("fits the pickers and the style tabs to the narrowest pane, with a font list shorter than the phone sheet", () => {
		expect(coarse(".ss-properties .ss-font-picker")).toMatchObject({ width: "auto", height: "auto", "box-shadow": "none" });
		expect(coarse(".ss-properties .ss-font-picker-list")).toMatchObject({ flex: "none", height: "20vh" });
		[".ss-properties .ss-font-picker-categories", ".ss-properties .ss-font-picker-recent-list", ".ss-properties .ss-style-tabs"].forEach(selector =>
			expect(coarse(selector)["flex-wrap"]).toBe("wrap")
		);
		[".ss-properties .ss-font-color-picker", ".ss-properties .ss-toolbar .ss-toolbar-slider"].forEach(selector =>
			expect(coarse(selector)["min-width"]).toBe("0")
		);
		// The media and clip bars use the same slider class, and keep their own width
		expect(coarse(".ss-properties .ss-toolbar-slider")["min-width"]).toBeUndefined();
		expect(coarse(".ss-properties .ss-gradient-swatches")["grid-template-columns"]).toBe("repeat(auto-fit, minmax(44px, 1fr))");
	});

	it("gives the text sections 44px targets, a checkbox's label row included, and a bare checkbox the 24px floor", () => {
		[".ss-properties .ss-toolbar-btn", ".ss-properties .ss-toolbar-color-wrap", ".ss-properties .ss-toolbar-color"].forEach(selector =>
			expect(coarse(selector)).toMatchObject({ width: "44px", height: "44px" })
		);
		[
			".ss-properties .ss-toolbar-size-input",
			".ss-properties .ss-toolbar-anchor-btn",
			".ss-properties .ss-font-color-input",
			".ss-properties .ss-font-color-opacity",
			".ss-properties .ss-color-picker-color",
			".ss-properties .ss-font-picker-search-input"
		].forEach(selector => expect(coarse(selector)["height"]).toBe("44px"));
		[
			".ss-properties .ss-toolbar-weight-item",
			".ss-properties .ss-toolbar-font-item",
			".ss-properties .ss-animation-preset",
			".ss-properties .ss-style-tab",
			".ss-properties .ss-font-color-tab",
			".ss-properties .ss-source-item",
			".ss-properties .ss-autocomplete-item",
			".ss-properties .ss-color-picker-enable-label"
		].forEach(selector => expect(coarse(selector)).toEqual({ "box-sizing": "border-box", "min-height": "44px" }));
		[".ss-properties .ss-font-picker-category", ".ss-properties .ss-font-picker-recent-chip"].forEach(selector =>
			expect(coarse(selector)).toEqual({ "box-sizing": "border-box", "min-width": "44px", "min-height": "44px" })
		);
		expect(coarse(".ss-properties .ss-merge-label__icon::after")).toMatchObject({ position: "absolute", inset: "-12px 0 -8px -4px" });
		expect(coarse(".ss-properties .ss-toolbar-checkbox")).toMatchObject({ width: "24px", height: "24px" });
	});

	it("borders the text fields at 3:1 and rings each focused text control inside its own box", () => {
		[".ss-properties .ss-toolbar-text-area", ".ss-properties .ss-toolbar-size-input"].forEach(selector =>
			expect(coarse(selector)["border"]).toBe("1px solid rgba(255, 255, 255, 0.4)")
		);
		expect(coarse(".ss-properties .ss-toolbar :focus-visible")).toMatchObject({ outline: "2px solid #2563eb", "outline-offset": "-2px" });
	});

	it("lays the SVG and generated bars out as one column of open sections with 44px targets, a voice list shorter than the phone sheet, and no label that is only an icon", () => {
		[".ss-properties .ss-tti-toolbar", ".ss-properties .ss-tts-toolbar"].forEach(selector =>
			expect(coarse(selector)).toMatchObject({ "flex-direction": "column", "align-items": "stretch" })
		);
		expect(coarse(".ss-properties .ss-toolbar > .ss-media-toolbar-dropdown")).toMatchObject({ "flex-basis": "100%", "min-width": "0" });
		[".ss-properties .ss-tti-dim-icon", ".ss-properties .ss-tti-dim-separator"].forEach(selector => expect(coarse(selector)["display"]).toBe("none"));
		expect(coarse(".ss-properties .ss-scrollable-list")["max-height"]).toBe("max(20vh, 168px)");
		expect(coarse(".ss-properties .ss-tts-voice-popup .ss-media-toolbar-popup-header")["padding"]).toBe("0");
		[".ss-properties .ss-media-toolbar-popup-item", ".ss-properties .ss-scrollable-list-item"].forEach(selector =>
			expect(coarse(selector)).toMatchObject({ "box-sizing": "border-box", "min-height": "44px" })
		);
		expect(coarse(".ss-properties .ss-toolbar-color-input")).toMatchObject({ width: "44px", height: "44px" });
		expect(coarse(".ss-properties .ss-toolbar-number-input")).toMatchObject({ "box-sizing": "border-box", height: "44px" });
	});

	it("rings each focused SVG and generated control inside its own box, and lifts their secondary text, media's fit sublabels included, to 4.5:1", () => {
		[
			".ss-properties .ss-tti-toolbar :focus-visible",
			".ss-properties .ss-tts-toolbar :focus-visible",
			".ss-properties .ss-generate-toolbar :focus-visible"
		].forEach(selector => expect(coarse(selector)).toMatchObject({ outline: "2px solid #2563eb", "outline-offset": "-2px" }));
		[
			".ss-properties .ss-tti-dim-description",
			".ss-properties .ss-media-toolbar-popup-item-sublabel",
			".ss-properties .ss-scrollable-list-group-header",
			".ss-properties .ss-scrollable-list-group-detail"
		].forEach(selector => expect(coarse(selector)["color"]).toBe("rgba(255, 255, 255, 0.6)"));
	});

	it("gives each tool a labelled column no narrower than a finger, as the action bar's, and Done a 44px target", () => {
		expect(coarse(".ss-properties-tool")).toMatchObject({
			flex: "1 0 44px",
			"flex-direction": "column",
			"min-width": "44px",
			"max-width": "64px",
			height: "52px"
		});
		expect(coarse(".ss-properties-tool span")).toMatchObject({ "font-size": "10px", "white-space": "nowrap" });
		expect(coarse('.ss-properties-tools[data-generating] [data-tool="generation:prompt"]')).toEqual({
			animation: "ss-generate-pulse 1.4s ease-in-out infinite"
		});
		expect(coarse(".ss-properties-done")).toMatchObject({ "min-width": "44px", height: "44px" });
	});

	it("hides each bar's own trash in the panel only, the header's Delete standing in for it", () => {
		expect(coarse(".ss-properties .ss-toolbar-delete-wrap")).toEqual({ display: "none" });
		expect(declared(rulesIn([styles]), ".ss-toolbar-delete-wrap")["display"]).toBe("flex");
	});

	it("gives the header's Undo, Redo and Delete 44px targets labelled under their icons, dimmed like the action bar's", () => {
		expect(coarse(".ss-properties-action")).toMatchObject({ "flex-direction": "column", "min-width": "44px", height: "44px" });
		expect(coarse(".ss-properties-action span")).toMatchObject({ "font-size": "10px" });
		expect(coarse('.ss-properties-action[aria-disabled="true"]')["opacity"]).toBe("0.3");
		expect(coarse(".ss-properties-action[hidden]")["display"]).toBe("none");
	});

	it("truncates the sheet's title before its header would wrap, and lets the side panel's header wrap the actions under the title or tabs", () => {
		expect(coarse(".ss-properties-header")["flex-wrap"]).toBe("wrap");
		expect(coarse(".ss-properties-title")).toMatchObject({
			"min-width": "0",
			overflow: "hidden",
			"white-space": "nowrap",
			"text-overflow": "ellipsis"
		});
		expect(coarse('.ss-properties[data-position="bottom"] .ss-properties-title')["flex-basis"]).toBe("0");
		expect(coarse(".ss-properties-actions")["margin-left"]).toBe("auto");
	});

	it("gives the canvas settings 44px targets, styled with the panel that holds them", () => {
		const settings = (rules: Rule[]) => rules.filter(rule => rule.selector.includes("ss-canvas-settings"));
		expect(settings(panelRules).length).toBeGreaterThan(0);
		expect(settings(rulesIn([styles]))).toEqual(settings(panelRules));
		expect(coarse(".ss-canvas-settings-option")).toMatchObject({ "min-height": "44px" });
		expect(coarse(".ss-canvas-settings .ss-canvas-toolbar-custom-input")).toMatchObject({ height: "44px" });
		[".ss-canvas-settings-swatch", ".ss-canvas-settings-color"].forEach(selector =>
			expect(coarse(selector)).toMatchObject({ width: "44px", height: "44px" })
		);
	});

	it("borders the pane's size fields at 3:1 and rings them inside their own box, leaving the popup's error border alone", () => {
		const field = ".ss-canvas-settings .ss-canvas-toolbar-custom-input";
		expect(coarse(`${field}:not(.error)`)["border-color"]).toBe("rgba(255, 255, 255, 0.4)");
		expect(coarse(`${field}:focus-visible`)).toMatchObject({ outline: "2px solid #2563eb", "outline-offset": "-2px" });
		expect(coarse(field)["border-color"]).toBeUndefined();
	});

	it("rings a swatch outside its box, where a ring of the swatch's own colour still shows, with room for it inside the pane body", () => {
		expect(coarse(".ss-canvas-settings-swatches")["padding"]).toBe("0 4px");
		[".ss-canvas-settings-swatch:checked", ".ss-canvas-settings-swatch:focus-visible"].forEach(selector =>
			expect(coarse(selector)["outline-offset"]).toBe("2px")
		);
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
		const lifted = '.ss-timeline-header:has(.ss-action-bar[data-placement="toolbar"])';
		const raise = Number(declared(all, lifted)["z-index"]);

		expect(declared(all, ".ss-timeline-header")["z-index"]).toBeUndefined();
		expect(raise).toBeGreaterThan(0);
		expect(raise).toBeLessThan(Number(declared(all, ".ss-timeline-divider")["z-index"]));
		expect(
			all.filter(rule => /^\.ss-timeline-(toolbar|header)\b/.test(rule.selector) && "z-index" in rule.declarations).map(rule => rule.selector)
		).toEqual([lifted]);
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

describe("canvas root", () => {
	const canvas = "[data-shotstack-studio] > canvas";
	const rootCanvas = (rules: Rule[]): Rule[] => rules.filter(rule => rule.selector === canvas);

	it("makes the canvas a block that keeps its box beside a docked pane and the strip, only where the primary pointer is coarse, the one place the canvas refits itself", () => {
		expect(rootCanvas(primaryCoarse)).toEqual([
			{
				selector: canvas,
				declarations: {
					display: "block",
					"margin-right": "var(--ss-stage-right, 0px)"
				}
			}
		]);
	});

	it("starts the canvas past a pane docked on the left on any pointer, as a plugin's panel docks there on a desktop too", () => {
		expect(rootCanvas(rulesIn([styles]))).toEqual([
			{ selector: canvas, declarations: { "margin-left": "var(--ss-stage-left, 0px)" } },
			...rootCanvas(primaryCoarse)
		]);
	});

	it("holds the room under the canvas in a block of its own, as a bottom margin would collapse through a root sized by its canvas", () => {
		const below = (rules: Rule[]) => rules.filter(rule => rule.selector === "[data-shotstack-studio]::after");

		expect(below(primaryCoarse)).toEqual([
			{
				selector: "[data-shotstack-studio]::after",
				declarations: { content: '""', display: "block", height: "var(--ss-stage-bottom, 0px)" }
			}
		]);
		expect(below(rulesIn([styles]))).toHaveLength(1);
		expect(rootCanvas(rulesIn([styles])).flatMap(rule => Object.keys(rule.declarations))).not.toContain("margin-bottom");
	});

	it("takes the room on each edge of the stage from what is claimed there", () => {
		expect(declared(rulesIn([styles]), "[data-shotstack-studio]")).toMatchObject({
			"--ss-stage-left": "var(--ss-stage-claim-left, 0px)",
			"--ss-stage-right": "var(--ss-stage-claim-right, 0px)",
			"--ss-stage-bottom": "var(--ss-stage-claim-bottom, 0px)"
		});
	});

	it("holds plugins' room in the flow of a root marked as holding some on any pointer, as their claims refit the stage on any pointer", () => {
		const marked = rulesIn([styles]).filter(rule => rule.selector.includes("data-ss-claimed"));

		expect(marked).toEqual([
			{ selector: "[data-ss-claimed] > canvas", declarations: declared(primaryCoarse, canvas) },
			{ selector: "[data-ss-claimed]::after", declarations: declared(primaryCoarse, "[data-shotstack-studio]::after") }
		]);
		expect(rulesIn(mediaBlocks(styles, "@media")).filter(rule => rule.selector.includes("data-ss-claimed"))).toEqual([]);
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

describe("clip menu button while the action bar shows", () => {
	const marked = (rules: Rule[]) => rules.filter(rule => rule.selector.includes("data-ss-action-bar"));
	const trigger = ".ss-html-timeline[data-ss-action-bar] .ss-clip-menu-trigger";
	const content = ".ss-html-timeline[data-ss-action-bar] .ss-clip.selected .ss-clip-content";
	const menuless = ".ss-html-timeline:not([data-ss-clip-menu]) .ss-clip.selected .ss-clip-content";

	it("hides the button and reclaims its room, only where the primary pointer is coarse", () => {
		expect(declared(primaryCoarse, trigger)["display"]).toBe("none");
		expect(declared(primaryCoarse, content)["padding-right"]).toBe("var(--ss-touch-edge)");
		expect(marked(rulesIn([styles]))).toEqual(marked(primaryCoarse));
	});

	it("leaves the button and its room alone without the action bar", () => {
		expect(declared(primaryCoarse, ".ss-clip-menu-trigger")["display"]).toBeUndefined();
		expect(declared(primaryCoarse, ".ss-clip.selected .ss-clip-content")["padding-right"]).toBe("calc(var(--ss-touch-edge) + 24px)");
		expect(
			rulesIn([styles]).filter(rule => rule.selector.endsWith(".ss-clip-content") && rule.declarations["padding-right"] === "var(--ss-touch-edge)")
		).toEqual(primaryCoarse.filter(rule => [content, menuless].includes(rule.selector)));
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

describe("folded timeline", () => {
	const all = rulesIn([styles]);
	const folded = (rules: Rule[]) => rules.filter(rule => rule.selector.includes("data-ss-folded"));
	// Everything a fold adds: the attribute's own rules, the transport's time, the Tracks toggle and the ruler's span
	const foldChrome = (rules: Rule[]) =>
		rules.filter(rule => /data-ss-folded|\.ss-action-time|data-action="tracks"|\.ss-ruler-span/.test(rule.selector));
	const row = '[data-ss-folded] .ss-action-bar[data-placement="bottom"] .ss-action-buttons';
	const tracks = '.ss-action-bar[data-placement="bottom"] .ss-toolbar-btn[data-action="tracks"]';

	it("styles a fold only where the primary pointer is coarse, and hides nothing but the toolbar", () => {
		expect(foldChrome(primaryCoarse).map(rule => rule.selector)).toEqual(
			expect.arrayContaining([
				"[data-ss-folded] .ss-timeline-header",
				".ss-action-time",
				".ss-ruler-span",
				tracks,
				'.ss-action-bar .ss-toolbar-btn[data-action="tracks"][aria-expanded="true"]',
				row
			])
		);
		expect(foldChrome(all)).toEqual(foldChrome(primaryCoarse));
		expect(declared(primaryCoarse, "[data-ss-folded] .ss-timeline-header")).toEqual({ display: "none" });
	});

	it("sizes the Tracks toggle to its chevron and label, not to the row's spare width", () => {
		expect(declared(primaryCoarse, tracks)["flex"]).toBe("0 0 auto");
	});

	it("keeps the Tracks toggle shown while a clip to mask is picked", () => {
		expect(declared(primaryCoarse, '.ss-action-bar[data-picking] .ss-toolbar-btn[data-action="tracks"]:not([hidden])')).toEqual({ display: "flex" });
	});

	// A compact timeline's scroll is its time, so a fold that narrowed the scroller would seek
	it("sets nothing horizontal outside the bar's own row, so the scroller keeps its width", () => {
		const horizontal = /^(width|min-width|max-width|margin(-left|-right)?|padding(-left|-right)?|left|right|inset|border(-.*)?|box-sizing)$/;

		const reaching = folded(primaryCoarse).filter(
			rule => !rule.selector.includes(".ss-action-buttons") && Object.keys(rule.declarations).some(property => horizontal.test(property))
		);

		expect(reaching).toEqual([]);
	});

	it("keeps the row clear of a notch on either side", () => {
		expect(declared(primaryCoarse, row)).toEqual({
			"padding-left": "max(12px, env(safe-area-inset-left, 0px))",
			"padding-right": "max(12px, env(safe-area-inset-right, 0px))"
		});
	});

	it("draws the selected span 5px high in the clip's colour, on the ticks' own scale", () => {
		expect(declared(all, ".ss-ruler-span")).toMatchObject({
			height: "5px",
			background: "var(--clip-border, #3b82f6)",
			left: "calc(var(--ss-span-start, 0) * var(--ss-timeline-pixels-per-second) * 1px)",
			width: "calc(var(--ss-span-length, 0) * var(--ss-timeline-pixels-per-second) * 1px)"
		});
	});
});

describe("canvas zoom buttons CSS", () => {
	const coarse: string[] = styles.match(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/g) ?? [];
	const outside = coarse.reduce((css, block) => css.replace(block, ""), styles as string);

	it("hides the buttons everywhere but under a coarse primary pointer", () => {
		const bodies = [...outside.matchAll(/[^{}]*ss-canvas-zoom[^{}]*\{([^}]*)\}/g)].map(([, body]) => body.trim());

		expect(bodies).toEqual(["display: none;"]);
		expect(coarse.join("\n")).toMatch(/\.ss-canvas-zoom \{[^}]*display: flex;/);
	});

	it("gives each button a target of at least 44px", () => {
		const [, width, height] = coarse.join("\n").match(/\.ss-canvas-zoom-btn \{[^}]*width: (\d+)px;[^}]*height: (\d+)px;/) ?? [];

		expect(Number(width)).toBeGreaterThanOrEqual(44);
		expect(Number(height)).toBeGreaterThanOrEqual(44);
	});
});
