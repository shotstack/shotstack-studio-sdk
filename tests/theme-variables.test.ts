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
