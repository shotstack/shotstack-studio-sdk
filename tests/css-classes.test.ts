import { readdirSync, readFileSync } from "fs";
import { join } from "path";

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";

const src = join(__dirname, "../src");
const written = readdirSync(src, { recursive: true, encoding: "utf8" })
	.filter(file => file.endsWith(".ts"))
	.map(file => readFileSync(join(src, file), "utf8"))
	.join("\n");

it("styles no class that nothing in the source writes", () => {
	const classes = [...(styles as string).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.(ss-[a-z0-9_-]+)/g)].map(([, name]) => name);

	expect(classes).toContain("ss-clip");
	expect([...new Set(classes)].filter(name => !new RegExp(`${name}(?![\\w-])`).test(written))).toEqual([]);
});
