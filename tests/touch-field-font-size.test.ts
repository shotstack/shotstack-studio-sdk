/**
 * @jest-environment jsdom
 */

/** iOS Safari zooms the page when a text field under 16px takes focus. */

import { TextInputHandler } from "../src/components/canvas/text/text-input-handler";
// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";

it("sets the hidden field that carries on-canvas text editing to 16px on a coarse pointer", () => {
	const handler = new TextInputHandler();
	handler.setupInput("", { autoFocus: false });
	const [cls] = document.querySelector("textarea")!.classList;
	handler.dispose();

	expect(styles).toMatch(new RegExp(`@media \\(pointer: coarse\\) \\{[^{}]*\\.${cls}[^{}]*\\{\\s*font-size: 16px`));
});
