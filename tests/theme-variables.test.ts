import { readFileSync } from "fs";
import { join } from "path";

const styles = (file: string) => readFileSync(join(__dirname, "../src/styles", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every stylesheet the bundle injects, but the theme itself */
const SHEETS = [...styles("index.css").matchAll(/@import "\.\/(.+?)";/g)].map(([, file]) => file).filter(file => file !== "theme.css");

const theme = [...styles("theme.css").matchAll(/(--ss-[a-z0-9-]+):/g)].map(([, name]) => name);

describe("theme variables", () => {
	it.each(SHEETS)("leaves no colour in %s to a literal", file => {
		const literals = styles(file).match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(|(?<![-\w])(?:white|black)(?![-\w])/gi);

		expect(literals).toBeNull();
	});

	it("declares every variable the themed stylesheets use", () => {
		const css = SHEETS.map(file => styles(file)).join("\n");
		// The timeline's layout variables, declared beside their use or set from script
		const layout = [...css.matchAll(/(--ss-[a-z0-9-]+):/g)].map(([, name]) => name).concat("--ss-timeline-padding");
		const used = [...css.matchAll(/var\((--ss-[a-z0-9-]+)\)/g)].map(([, name]) => name);

		expect([...new Set(used)].filter(name => !theme.includes(name) && !layout.includes(name))).toEqual([]);
	});

	it("declares none that nothing reads", () => {
		const read = SHEETS.map(file => styles(file)).join("\n");

		// The canvas draws the selection, so its script reads those
		expect(theme.filter(name => !name.startsWith("--ss-selection") && !read.includes(`var(${name})`))).toEqual([]);
	});

	it.each(SHEETS)("scales every corner in %s", file => {
		const radii = [...styles(file).matchAll(/border(?:-[a-z]+)*-radius:([^;}]+)/g)].map(([, value]) =>
			value.replace(/calc\([\d.]+px \* var\(--ss-radius-scale\)\)/g, "")
		);

		expect(radii.filter(value => /(?<![\w.])(?!0px)\d*\.?\d+px/.test(value))).toEqual([]);
	});

	it.each(SHEETS)("lets a font variable replace every font stack in %s", file => {
		const stacks = [...styles(file).matchAll(/font-family:([^;}]+)/g)].map(([, value]) => value.trim());

		expect(stacks.filter(stack => stack !== "inherit" && !/^var\(--ss-font(-mono)?,/.test(stack))).toEqual([]);
	});

	it("lists every variable in the readme", () => {
		const readme = readFileSync(join(__dirname, "../readme.md"), "utf8");

		expect(theme.filter(name => !readme.includes(`| \`${name}\``))).toEqual([]);
	});
});

describe("the timeline's rows and playhead", () => {
	const timeline = styles("timeline/timeline.css");
	const blocks = (selector: RegExp) => [...timeline.matchAll(new RegExp(`${selector.source}[^{]*\\{([^}]*)\\}`, "g"))].map(([, body]) => body);

	it("draws each row's band from the theme", () => {
		const [band] = blocks(/\.ss-track::before/);

		expect(band).toMatch(/background:\s*var\(--ss-timeline-track,/);
		expect(band).toMatch(/border-radius:\s*var\(--ss-timeline-track-radius,/);
		expect(band).toMatch(/inset:\s*calc\(var\(--ss-timeline-track-gap,/);
	});

	it("tints the band, never the row, by asset type", () => {
		expect(blocks(/\.ss-track\[data-asset-type="[a-z0-9-]+"\]/).filter(body => body.includes("background"))).toEqual([]);
	});

	it("colours the playhead from its own variable", () => {
		const playhead = blocks(/\.ss-playhead[a-z-]*/);

		expect(playhead.some(body => body.includes("var(--ss-timeline-playhead,"))).toBe(true);
		expect(playhead.filter(body => /(?<!--ss-timeline-playhead, )var\(--ss-accent\)/.test(body))).toEqual([]);
	});

	it.each([
		["--ss-timeline-ruler-height", "32px", ".ss-timeline-ruler", "height"],
		["--ss-timeline-ruler-font-size", "10px", ".ss-ruler-marker-label", "font-size"],
		["--ss-timeline-ruler-direction", "column", ".ss-ruler-marker", "flex-direction"],
		["--ss-timeline-playhead-size", "12px", ".ss-playhead-handle", "width"],
		["--ss-timeline-playhead-size", "12px", ".ss-playhead-handle", "height"],
		["--ss-timeline-playhead-shape", "none", ".ss-playhead-handle", "clip-path"]
	])("takes %s, %s by default, as the %s's %s", (name, value, selector, property) => {
		const [body] = blocks(new RegExp(`\\n\\${selector}(?= \\{)`));

		expect(styles("theme.css")).toContain(`\t${name}: ${value};`);
		expect(body).toContain(`\t${property}: var(${name});`);
	});

	it("rings the selected clip from its own variable, and from the clip's border where that is unset", () => {
		const rings = blocks(/\.ss-clip\.(?:selected|resizing|ss-clip--lifted)/).filter(body => body.includes("outline:"));

		expect(rings.map(body => /outline: 2px solid ([^;]+);/.exec(body)?.[1])).toEqual(Array(3).fill("var(--clip-ring)"));
		expect(blocks(/\n\.ss-clip(?= \{)/)[0]).toMatch(/--clip-ring:\s*var\(--ss-clip-selected, var\(--clip-border, var\(--ss-accent\)\)\);/);
	});
});
