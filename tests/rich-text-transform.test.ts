/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first */
/* eslint-disable max-classes-per-file -- the two stub classes are jest.mock factories, not real types */

jest.mock("pixi.js", () => ({}));
jest.mock("../src/components/canvas/players/player", () => ({
	Player: class MockPlayer {},
	PlayerType: {}
}));
jest.mock("../src/core/edit-session", () => ({}));
jest.mock("../src/core/shotstack-edit", () => ({
	ShotstackEdit: class MockShotstackEdit {}
}));
jest.mock("@styles/inject", () => ({
	injectShotstackStyles: jest.fn()
}));

import type { Edit } from "@core/edit-session";
import { RichTextToolbar } from "@core/ui/rich-text-toolbar";

function createMockEdit(asset: Record<string, unknown>) {
	const clip = { id: "clip-1", start: 0, length: 5, asset };
	return {
		getClipId: jest.fn().mockReturnValue("clip-1"),
		getClip: jest.fn().mockReturnValue(clip),
		getPlayerClip: jest.fn().mockReturnValue(null),
		getResolvedClip: jest.fn().mockReturnValue(clip),
		getDocumentClip: jest.fn().mockReturnValue(clip),
		getDocument: jest.fn(() => ({
			getFonts: jest.fn(() => []),
			getClipBinding: jest.fn(() => null)
		})),
		updateClip: jest.fn(),
		updateClipInDocument: jest.fn(),
		resolveClip: jest.fn(),
		commitClipUpdate: jest.fn(),
		deleteClip: jest.fn(),
		canDeleteClip: jest.fn(() => true),
		getInternalEvents: jest.fn(() => ({ on: jest.fn(), off: jest.fn() })),
		events: { on: jest.fn(), off: jest.fn() },
		getEdit: jest.fn(() => ({ timeline: { fonts: [], tracks: [] } })),
		getFontMetadata: jest.fn(() => new Map()),
		mergeFields: { getAll: jest.fn(() => []) }
	};
}

describe("RichTextToolbar text transform", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("writes textTransform on asset.style for rich-text clips", () => {
		const edit = createMockEdit({
			type: "rich-text",
			text: "Hello",
			font: { family: "Open Sans", size: 48, color: "#ffffff" },
			style: { letterSpacing: 0, lineHeight: 1.2, textTransform: "none", textDecoration: "none" }
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		const toolbar = new RichTextToolbar(edit as unknown as Edit);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const btn = container.querySelector('[data-action="transform"]') as HTMLButtonElement;
		btn.click();

		expect(edit.updateClip).toHaveBeenCalledWith(
			0,
			0,
			expect.objectContaining({
				asset: expect.objectContaining({
					style: expect.objectContaining({ textTransform: "uppercase" })
				})
			})
		);

		toolbar.dispose();
	});

	it("does not write style onto text assets (Zod rejects unrecognized style)", () => {
		const edit = createMockEdit({
			type: "text",
			text: "Hello",
			font: { family: "Open Sans", size: 48, color: "#ffffff" }
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		const toolbar = new RichTextToolbar(edit as unknown as Edit);
		toolbar.mount(container);
		toolbar.show(0, 0);

		const btn = container.querySelector('[data-action="transform"]') as HTMLButtonElement;
		btn.click();

		expect(edit.updateClip).not.toHaveBeenCalled();

		toolbar.dispose();
	});
});

// Fixtures are JSON data; jsdom does not provide structuredClone.
globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));

const fontStroke = { width: 5, color: "#00ff00", opacity: 0.5 };
const assetStroke = { width: 2, color: "#ff0000", opacity: 1 };

describe("RichTextToolbar stroke", () => {
	let toolbar: RichTextToolbar;
	let container: HTMLElement;

	function setup(withFontStroke: boolean, withAssetStroke = true) {
		const edit = createMockEdit({
			type: "rich-text",
			text: "Hello",
			font: { family: "Open Sans", size: 48, color: "#ffffff", ...(withFontStroke && { stroke: fontStroke }) },
			...(withAssetStroke && { stroke: assetStroke })
		});
		container = document.createElement("div");
		document.body.appendChild(container);
		toolbar = new RichTextToolbar(edit as unknown as Edit);
		toolbar.mount(container);
		toolbar.show(0, 0);
		const control = (name: string): HTMLInputElement => container.querySelector(`[data-stroke-${name}]`) as HTMLInputElement;
		return { edit, width: control("width-slider"), color: control("color"), opacity: control("opacity-slider") };
	}

	afterEach(() => {
		toolbar.dispose();
		document.body.innerHTML = "";
	});

	it("shows the font stroke, which is the one that renders, when a clip carries it", () => {
		const { width, color, opacity } = setup(true);

		expect([width.value, color.value, opacity.value]).toEqual(["5", "#00ff00", "50"]);
	});

	it("shows the asset stroke when the font has none", () => {
		const { width, color, opacity } = setup(false);

		expect([width.value, color.value, opacity.value]).toEqual(["2", "#ff0000", "100"]);
	});

	it("writes the asset stroke and removes the font stroke in the one update that edits the width", () => {
		const { edit, width } = setup(true);

		width.value = "8";
		width.dispatchEvent(new Event("input"));

		expect(edit.updateClip).toHaveBeenCalledTimes(1);
		const { asset } = edit.updateClip.mock.calls[0][2];
		expect(asset.stroke).toEqual({ ...fontStroke, width: 8 });
		expect(asset.font).toHaveProperty("stroke", undefined);
	});

	it("removes both strokes when the width goes to 0", () => {
		const { edit, width } = setup(true);

		width.value = "0";
		width.dispatchEvent(new Event("input"));

		const { asset } = edit.updateClip.mock.calls[0][2];
		expect(asset).toHaveProperty("stroke", undefined);
		expect(asset.font).toHaveProperty("stroke", undefined);
	});

	it("leaves the font out of the update when it carries no stroke", () => {
		const { edit, width } = setup(false);

		width.value = "8";
		width.dispatchEvent(new Event("input"));

		expect(edit.updateClip.mock.calls[0][2].asset).toEqual({ stroke: { ...assetStroke, width: 8 } });
	});

	it("previews a drag on the document and commits one entry that swaps the strokes", () => {
		const { edit, width } = setup(true);

		width.dispatchEvent(new Event("pointerdown"));
		width.value = "8";
		width.dispatchEvent(new Event("input"));

		const [clipId, { asset: live }] = edit.updateClipInDocument.mock.calls[0];
		expect(clipId).toBe("clip-1");
		expect(live.stroke).toEqual({ ...fontStroke, width: 8 });
		expect(live.font.stroke).toBeUndefined();
		expect(edit.updateClip).not.toHaveBeenCalled();

		width.dispatchEvent(new Event("change"));

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		const [id, initial, final] = edit.commitClipUpdate.mock.calls[0];
		expect(id).toBe("clip-1");
		expect(initial.asset.font.stroke).toEqual(fontStroke);
		expect(final.asset.stroke).toEqual({ ...fontStroke, width: 8 });
		expect(final.asset.font).not.toHaveProperty("stroke");
	});

	it("moves the font stroke to the asset in the history entry of a drag that leaves the stroke alone", () => {
		const { edit } = setup(true);
		const padding = container.querySelector("[data-padding-top-slider]") as HTMLInputElement;

		padding.dispatchEvent(new Event("pointerdown"));
		padding.value = "10";
		padding.dispatchEvent(new Event("input"));

		// commitClipUpdate only records history, so the document keeps font.stroke until the entry is redone.
		const live = edit.updateClipInDocument.mock.calls[0][1].asset;
		expect(live.padding.top).toBe(10);
		expect(live.font.stroke).toEqual(fontStroke);

		padding.dispatchEvent(new Event("change"));

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		const [, initial, final] = edit.commitClipUpdate.mock.calls[0];
		expect(initial.asset.font.stroke).toEqual(fontStroke);
		expect(final.asset.padding.top).toBe(10);
		expect(final.asset.stroke).toEqual(fontStroke);
		expect(final.asset.font).not.toHaveProperty("stroke");
		expect(edit.updateClip).not.toHaveBeenCalled();
	});
});
