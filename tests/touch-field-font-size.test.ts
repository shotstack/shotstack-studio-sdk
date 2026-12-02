/**
 * @jest-environment jsdom
 */

/**
 * iOS Safari zooms the page when a text field under 16px takes focus. Every text-entry control
 * the SDK renders must reach 16px on a coarse pointer, and nothing may change for fine pointers.
 */

import fs from "fs";
import path from "path";

import { TextInputHandler } from "../src/components/canvas/text/text-input-handler";
// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";

const NON_TEXT_INPUT_TYPES = new Set(["range", "color", "checkbox", "radio", "button", "file"]);

function sourceFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(full);
		return /\.tsx?$/.test(entry.name) ? [full] : [];
	});
}

/** Class names of every text-entry control written into a template string under src/. */
function textEntryClasses(): Set<string> {
	const classes = sourceFiles(path.join(__dirname, "../src")).flatMap(file =>
		[...fs.readFileSync(file, "utf-8").matchAll(/<(input|textarea)\b([^>]*)>/g)]
			.filter(([, , attrs]) => !NON_TEXT_INPUT_TYPES.has(attrs.match(/\btype="([^"]+)"/)?.[1] ?? ""))
			.flatMap(([, , attrs]) => attrs.match(/\bclass="([^"]+)"/)?.[1].split(/\s+/) ?? [])
	);
	return new Set(classes);
}

/** The text between the braces of an at-rule, found by matching braces from its opening one. */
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

function selectorsSetTo16px(css: string): Set<string> {
	const selectors = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
		.filter(([, , body]) => /font-size:\s*16px/.test(body))
		.flatMap(([, selector]) => selector.replace(/\/\*[\s\S]*?\*\//g, "").split(","))
		.map(selector => selector.trim());
	return new Set(selectors);
}

const coarseBlocks = mediaBlocks(styles, "@media (pointer: coarse)");
const coarse16px = selectorsSetTo16px(coarseBlocks.join("\n"));
const outsideCoarse = coarseBlocks.reduce((css, block) => css.replace(block, ""), styles as string);

describe("touch field font size", () => {
	const classes = textEntryClasses();

	it("finds the text-entry controls it is meant to guard", () => {
		expect(classes).toContain("ss-toolbar-text-area");
		expect(classes).toContain("ss-toolbar-size-input");
	});

	it.each([...classes])("sets .%s to 16px on a coarse pointer", cls => {
		expect(coarse16px).toContain(`.${cls}`);
	});

	it("leaves fine pointers alone", () => {
		const outside = selectorsSetTo16px(outsideCoarse);
		classes.forEach(cls => expect(outside).not.toContain(`.${cls}`));
	});

	it("covers the hidden textarea that carries on-canvas text editing", () => {
		const handler = new TextInputHandler();
		handler.setupInput("", { autoFocus: false });
		const textarea = document.querySelector("textarea");

		expect(textarea).not.toBeNull();
		expect([...(textarea?.classList ?? [])].some(cls => coarse16px.has(`.${cls}`))).toBe(true);

		handler.dispose();
	});
});
