import { readFileSync } from "fs";
import { join } from "path";

const styles = (file: string) => readFileSync(join(__dirname, "../src/styles", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Stylesheets whose colours all come from the theme */
const THEMED = [
	"ui/asset-toolbar.css",
	"ui/background-color-picker.css",
	"ui/buffering-notice.css",
	"ui/canvas-toolbar.css",
	"ui/canvas-zoom.css",
	"ui/clip-toolbar.css",
	"ui/duck-panel.css",
	"ui/font-color-picker.css",
	"ui/font-picker.css",
	"ui/generate-toolbar.css",
	"ui/media-toolbar.css",
	"ui/panel.css",
	"ui/properties-panel.css",
	"ui/rich-text-toolbar.css",
	"ui/scrollable-list.css",
	"ui/svg-toolbar.css",
	"ui/text-to-image-toolbar.css",
	"ui/text-to-speech-toolbar.css",
	"ui/toolbar-drag.css",
	"ui/webgl-error.css"
];

const theme = [...styles("theme.css").matchAll(/(--ss-[a-z0-9-]+):/g)].map(([, name]) => name);

describe("theme variables", () => {
	it.each(THEMED)("leaves no colour in %s to a literal", file => {
		const literals = styles(file).match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(|(?<![-\w])(?:white|black)(?![-\w])/gi);

		expect(literals).toBeNull();
	});

	it("declares every variable the themed stylesheets use", () => {
		const used = THEMED.flatMap(file => [...styles(file).matchAll(/var\((--ss-[a-z0-9-]+)\)/g)].map(([, name]) => name));

		expect([...new Set(used)].filter(name => !theme.includes(name))).toEqual([]);
	});

	it("lists every variable in the readme", () => {
		const readme = readFileSync(join(__dirname, "../readme.md"), "utf8");

		expect(theme.filter(name => !readme.includes(`| \`${name}\` |`))).toEqual([]);
	});
});
