/**
 * @jest-environment jsdom
 */
import type { MergeField } from "../src/core/merge/types";
import { CanvasToolbar } from "../src/core/ui/canvas-toolbar";
import { MergeFieldLabel } from "../src/core/ui/primitives/MergeFieldLabel";
import { RichTextToolbar } from "../src/core/ui/rich-text-toolbar";

// Template strings that would create markup if written as HTML: an element with a
// handler, and a value that closes a double- or single-quoted attribute.
const ELEMENT_TEXT = `<img src=x onerror="window.__ran=1">`;
const ATTRIBUTE_TEXT = `x" onmouseover="window.__ran=1" y="`;
const SINGLE_QUOTE_TEXT = `x' onmouseover='window.__ran=1' y='`;

function createMockEdit(overrides: Record<string, unknown> = {}) {
	return {
		getInternalEvents: jest.fn(() => ({ on: jest.fn(), off: jest.fn(), emit: jest.fn() })),
		getPlayerClip: jest.fn(() => null),
		getClipId: jest.fn((t: number, c: number) => `clip-${t}-${c}`),
		getResolvedClip: jest.fn(() => ({ asset: { type: "rich-caption" }, start: 0, length: 5 })),
		getDocumentClip: jest.fn(() => ({ asset: { type: "rich-caption" }, start: 0, length: 5 })),
		getEdit: jest.fn(() => ({ timeline: { fonts: [], tracks: [] } })),
		getDocument: jest.fn(() => ({ getFonts: jest.fn(() => []), getClipBinding: jest.fn(() => null), getTrackCount: jest.fn(() => 0) })),
		getFontMetadata: jest.fn(() => new Map()),
		getMergeFieldForProperty: jest.fn(() => null),
		focusClip: jest.fn(),
		blurClip: jest.fn(),
		updateClip: jest.fn(),
		canDeleteClip: jest.fn(() => true),
		getTimelineBackground: jest.fn(() => "#000000"),
		getOutputFps: jest.fn(() => 25),
		mergeFields: { getAll: jest.fn((): MergeField[] => []), register: jest.fn(), get: jest.fn() },
		isSrcMergeField: jest.fn(() => false),
		events: { on: jest.fn(), off: jest.fn() },
		size: { width: 1920, height: 1080 },
		...overrides
	};
}

const markupFields: MergeField[] = [
	{ name: ELEMENT_TEXT, defaultValue: ATTRIBUTE_TEXT },
	{ name: ATTRIBUTE_TEXT, defaultValue: ELEMENT_TEXT },
	{ name: SINGLE_QUOTE_TEXT, defaultValue: SINGLE_QUOTE_TEXT }
];

/** Fires the events a browser would, so any handler the text created runs. */
function expectInert(root: Element): void {
	const elements = [root, ...root.querySelectorAll("*")];
	elements.forEach(el => {
		el.dispatchEvent(new Event("error"));
		el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
	});
	expect(Reflect.get(window, "__ran")).toBeUndefined();
	expect(root.querySelector("img")).toBeNull();
	expect(elements.flatMap(el => el.getAttributeNames().filter(name => name.startsWith("on")))).toEqual([]);
}

describe("template strings written into editor markup", () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		Reflect.deleteProperty(window, "__ran");
		container = document.createElement("div");
		document.body.appendChild(container);
	});

	afterEach(() => {
		jest.useRealTimers();
		document.body.innerHTML = "";
	});

	it("canvas variables panel shows merge field names and values as text", () => {
		const edit = createMockEdit();
		edit.mergeFields.getAll.mockReturnValue(markupFields);
		const toolbar = new CanvasToolbar(edit as never, { mergeFields: true });
		toolbar.mount(container);

		container.querySelector<HTMLElement>('[data-action="variables"]')!.click();

		expectInert(container);
		const items = [...container.querySelectorAll<HTMLElement>(".ss-variable-item")];
		expect(items.map(item => item.dataset["varName"])).toEqual(markupFields.map(f => f.name));
		expect(items.map(item => item.querySelector(".ss-variable-name")!.textContent)).toEqual(markupFields.map(f => `{{ ${f.name} }}`));
		expect(items.map(item => item.querySelector<HTMLInputElement>(".ss-variable-value")!.value)).toEqual(markupFields.map(f => f.defaultValue));
		expect(items.map(item => item.querySelector<HTMLElement>("[data-delete-var]")!.dataset["deleteVar"])).toEqual(markupFields.map(f => f.name));
		toolbar.dispose();
	});

	it("merge field autocomplete shows field names and values as text", () => {
		// The typed text stays pending: applying it needs a whole edit
		jest.useFakeTimers();
		const edit = createMockEdit({ getResolvedClip: jest.fn(() => ({ asset: { type: "rich-text", text: "" }, start: 0, length: 5 })) });
		edit.mergeFields.getAll.mockReturnValue(markupFields);
		const toolbar = new RichTextToolbar(edit as never, { mergeFields: true });
		toolbar.mount(container);

		const textArea = container.querySelector<HTMLTextAreaElement>("[data-text-edit-area]")!;
		textArea.value = "{{";
		textArea.setSelectionRange(2, 2);
		textArea.dispatchEvent(new Event("input"));

		expectInert(container);
		const items = [...container.querySelectorAll<HTMLElement>(".ss-autocomplete-item")];
		expect(items.map(item => item.dataset["varName"])).toEqual(markupFields.map(f => f.name));
		expect(items.map(item => item.querySelector(".ss-autocomplete-var")!.textContent)).toEqual(markupFields.map(f => `{{ ${f.name} }}`));
		expect(items.map(item => item.querySelector(".ss-autocomplete-preview")!.textContent)).toEqual(markupFields.map(f => f.defaultValue));
	});

	it("merge field label dropdown shows field names and values as text", () => {
		const label = new MergeFieldLabel({ label: "Opacity", propertyPath: "opacity", namePrefix: "OPACITY" });
		label.mount(container);
		label.setFields(markupFields, null);

		container.querySelector<HTMLElement>(".ss-merge-label__icon")!.click();

		expectInert(container);
		const items = [...container.querySelectorAll<HTMLElement>(".ss-merge-label__field")];
		expect(items.map(item => item.querySelector(".ss-merge-label__field-name")!.textContent)).toEqual(markupFields.map(f => `{{ ${f.name} }}`));
		expect(items.map(item => item.querySelector(".ss-merge-label__field-value")!.textContent)).toEqual(markupFields.map(f => f.defaultValue));
		label.dispose();
	});
});
