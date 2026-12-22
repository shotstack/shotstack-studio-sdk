type Verify = (code: string, config: object) => { ruleId: string }[];
// It ships no types
const { ESLint, Linter } = jest.requireActual<{
	ESLint: new () => { calculateConfigForFile(file: string): Promise<{ rules: Record<string, unknown> }> };
	Linter: new () => { defineParser(name: string, parser: unknown): void; verify: Verify };
}>("eslint");

const PIECE = "src/core/ui/selection-handles.ts";
// One for the file: a second refuses the shared config, whose options the first filled in
const eslint = new ESLint();

/** What the rules on imports say of `code` in `file`, which need not exist */
async function lint(code: string, file = PIECE): Promise<string[]> {
	const { rules } = await eslint.calculateConfigForFile(file);
	const linter = new Linter();
	linter.defineParser("typescript", jest.requireActual("@typescript-eslint/parser"));
	return linter
		.verify(code, {
			parser: "typescript",
			parserOptions: { sourceType: "module" },
			rules: { "no-restricted-imports": rules["no-restricted-imports"], "no-restricted-syntax": rules["no-restricted-syntax"] }
		})
		.map(({ ruleId }) => ruleId);
}

describe("a piece's imports", () => {
	it.each([
		'import type { Edit } from "@core/edit-session";',
		'import { Edit } from "../edit-session";',
		'import { type Edit as Session, type Transaction } from "@core/edit-session";',
		'import * as session from "@core/edit-session";',
		'export { Edit } from "@core/edit-session";',
		'import type { Areas } from "@core/areas";',
		'import type { PluginHost } from "@core/plugins";',
		'import { EditEvent, InternalEvent } from "@core/events/edit-events";',
		'import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";'
	])("can't be `%s`", async code => {
		expect(await lint(code)).toEqual(["no-restricted-imports"]);
	});

	it("can't reach the internal Edit in a type", async () => {
		expect(await lint('type Session = import("@core/edit-session").Edit;')).toEqual(["no-restricted-syntax"]);
	});

	it.each([
		'import type { Transaction } from "@core/edit-session";',
		'type Open = import("@core/edit-session").Transaction;',
		'import * as pixi from "pixi.js";'
	])("can be `%s`", async code => {
		expect(await lint(code)).toEqual([]);
	});

	it.each([
		["src/core/ui/acme-plugin.ts", true],
		["src/core/generation/acme-plugin.ts", true],
		["src/components/timeline/components/clip/acme-plugin.ts", true],
		["src/core/ui/composites/TransformFields.ts", true],
		["src/components/timeline/components/action-bar/more-menu.ts", true],
		["src/core/ui/ui-controller.ts", false],
		["src/components/timeline/timeline.ts", false]
	])("are checked in %s: %s", async (file, checked) => {
		expect((await lint('import type { Edit } from "@core/edit-session";', file)).length > 0).toBe(checked);
	});
});
