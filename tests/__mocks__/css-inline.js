// Mock for CSS ?inline imports - reads and concatenates all CSS files
const fs = require("fs");
const path = require("path");

function readCssDir(dir) {
	let css = "";
	const items = fs.readdirSync(dir, { withFileTypes: true });

	for (const item of items) {
		const fullPath = path.join(dir, item.name);
		if (item.isDirectory()) {
			css += readCssDir(fullPath);
		} else if (item.name.endsWith(".css")) {
			css += fs.readFileSync(fullPath, "utf-8") + "\n";
		}
	}
	return css;
}

const stylesDir = path.join(__dirname, "../../src/styles");
const allCss = readCssDir(stylesDir);

// Tests assert what the default theme draws, so each theme variable reads as its default
const defaults = new Map([...allCss.matchAll(/(--ss-[a-z0-9-]+):\s*(#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value]));
const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(", ");

module.exports = allCss
	.replace(
		/color-mix\(in srgb, var\((--ss-[a-z0-9-]+)\) ([\d.]+)%, transparent\)/g,
		(_, name, percent) => `rgba(${channels(defaults.get(name))}, ${Number(percent) / 100})`
	)
	.replace(/var\((--ss-[a-z0-9-]+)\)/g, (match, name) => defaults.get(name) ?? match)
	.replace(/calc\(([\d.]+px) \* var\(--ss-radius-scale\)\)/g, "$1")
	.replace(/var\(--ss-font(?:-mono)?, ([^;]*)\);/g, "$1;");
