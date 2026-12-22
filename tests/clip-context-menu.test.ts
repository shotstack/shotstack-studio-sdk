/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first, max-classes-per-file */

/**
 * The menu `clip.menu` opens for a timeline clip. The presses that send it are in plugin-timeline-calls.test.ts.
 *
 * Covers:
 *   - Delete item is enabled when Edit.canDeleteClip returns true
 *   - Delete item is disabled (with explanatory title) when canDeleteClip returns false
 *   - Clicking enabled Delete invokes edit.deleteClipById and closes the menu
 *   - Split sits before Delete, carries the split refusal as its title, and splits at the playhead it opened with
 *   - Escape, outside click, scroll, and resize all close the menu
 *   - Asked again for the same clip it closes, and for a different one it switches
 */

import { EditorStateStore } from "@core/editor-state";
import { Actions } from "@core/actions";
import { Areas } from "@core/areas";

if (typeof structuredClone === "undefined") {
	global.structuredClone = (obj: unknown) => JSON.parse(JSON.stringify(obj));
}

jest.mock("pixi.js", () => ({}));
jest.mock("../src/components/canvas/players/player", () => ({ Player: class MockPlayer {}, PlayerType: {} }));
jest.mock("../src/core/edit-session", () => ({}));

import { addEditActions, DELETE_DISABLED_REASON } from "@core/edit-actions";
import { clipMenu } from "@timeline/components/clip/clip-menu-plugin";

import contextOf from "./helpers/plugin-context";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function createMockEdit(canDelete = true, splitRefusal: string | null = null) {
	const edit = {
		actions: new Actions(),
		areas: new Areas(),
		editorState: new EditorStateStore(),
		canDeleteClip: jest.fn(() => canDelete),
		deleteClipById: jest.fn().mockResolvedValue(undefined),
		getClipId: (trackIndex: number, clipIndex: number) => `${trackIndex}:${clipIndex}`,
		getClipPositionById: (clipId: string) => {
			const [trackIndex, clipIndex] = clipId.split(":").map(Number);
			return { trackIndex, clipIndex };
		},
		getSplitRefusal: jest.fn(() => splitRefusal),
		splitClip: jest.fn().mockResolvedValue({ status: "success" }),
		playbackTime: 4.2
	};
	addEditActions(edit as never);
	return edit;
}

function setup(canDelete = true, splitRefusal: string | null = null) {
	const mockEdit = createMockEdit(canDelete, splitRefusal);
	const context = contextOf(mockEdit);
	context.unstable_use(clipMenu());

	return {
		mockEdit,
		open: (trackIndex: number, clipIndex: number) =>
			context.unstable_actions.run("clip.menu", { clipId: `${trackIndex}:${clipIndex}`, x: 50, y: 50 }),
		getMenuEl: () => document.querySelector<HTMLDivElement>(".ss-clip-context-menu"),
		getDeleteItem: () => document.querySelector<HTMLButtonElement>(".ss-clip-context-menu [data-action='delete']"),
		getSplitItem: () => document.querySelector<HTMLButtonElement>(".ss-clip-context-menu [data-action='split']")
	};
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("clip menu", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	describe("delete item state", () => {
		it("renders the Delete item enabled when canDeleteClip returns true", () => {
			const { open, getDeleteItem, mockEdit } = setup(true);
			open(0, 0);

			const item = getDeleteItem()!;
			expect(item.disabled).toBe(false);
			expect(mockEdit.canDeleteClip).toHaveBeenCalledWith(0, 0);
		});

		it("renders the Delete item disabled with the shared tooltip when canDeleteClip returns false", () => {
			const { open, getDeleteItem } = setup(false);
			open(0, 0);

			const item = getDeleteItem()!;
			expect(item.disabled).toBe(true);
			expect(item.title).toBe(DELETE_DISABLED_REASON);
		});

		it("includes a Delete label and a Del shortcut hint", () => {
			const { open, getDeleteItem } = setup();
			open(0, 0);

			const item = getDeleteItem()!;
			expect(item.querySelector(".ss-clip-context-menu-label")?.textContent).toBe("Delete");
			expect(item.querySelector(".ss-clip-context-menu-shortcut")?.textContent).toBe("Del");
		});
	});

	describe("split item", () => {
		it("comes before Delete with a Split label and no shortcut hint", () => {
			const { open, getMenuEl, getSplitItem, mockEdit } = setup();
			open(0, 0);

			const actions = [...getMenuEl()!.querySelectorAll<HTMLElement>("[data-action]")].map(item => item.dataset["action"]);
			expect(actions).toEqual(["split", "delete"]);
			expect(getSplitItem()!.disabled).toBe(false);
			expect(getSplitItem()!.querySelector(".ss-clip-context-menu-label")?.textContent).toBe("Split");
			expect(getSplitItem()!.querySelector(".ss-clip-context-menu-shortcut")).toBeNull();
			expect(mockEdit.getSplitRefusal).toHaveBeenCalledWith(0, 0, 4.2);
		});

		it("asks clip.split, so a plugin that wraps it disables Split with its reason", () => {
			const { mockEdit, open, getSplitItem } = setup();
			mockEdit.actions.wrap("clip.split", inner => ({ ...inner, can: () => "Locked" }));
			open(0, 0);

			expect([getSplitItem()!.disabled, getSplitItem()!.title]).toEqual([true, "Locked"]);
		});

		it("is disabled with the refusal as its tooltip", () => {
			const { open, getSplitItem } = setup(true, "Move the playhead inside the clip");
			open(0, 0);

			expect(getSplitItem()!.disabled).toBe(true);
			expect(getSplitItem()!.title).toBe("Move the playhead inside the clip");
		});

		it("splits the clip it opened for where the playhead was when the menu opened, not where playback has moved it, and closes the menu", () => {
			const { open, mockEdit, getSplitItem, getMenuEl } = setup();
			open(3, 7);
			mockEdit.playbackTime = 6.5;
			getSplitItem()!.click();

			expect(mockEdit.splitClip).toHaveBeenCalledWith(3, 7, 4.2);
			expect(getMenuEl()).toBeNull();
		});
	});

	describe("clicking Delete", () => {
		it("calls edit.deleteClipById with the clip it opened for and closes the menu", () => {
			const { open, mockEdit, getDeleteItem, getMenuEl } = setup(true);
			open(3, 7);
			getDeleteItem()!.click();

			expect(mockEdit.deleteClipById).toHaveBeenCalledWith("3:7");
			expect(getMenuEl()).toBeNull();
		});

		it("does not call deleteClipById when the item is disabled", () => {
			const { open, mockEdit, getDeleteItem } = setup(false);
			open(0, 0);
			// Browser blocks click on disabled buttons; the click event never reaches handlers.
			getDeleteItem()!.click();

			expect(mockEdit.deleteClipById).not.toHaveBeenCalled();
		});
	});

	describe("dismissal", () => {
		it("closes on Escape", () => {
			const { open, getMenuEl } = setup();
			open(0, 0);
			expect(getMenuEl()).toBeTruthy();

			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

			expect(getMenuEl()).toBeNull();
		});

		it("closes when a pointerdown lands outside the menu", () => {
			const { open, getMenuEl } = setup();
			open(0, 0);
			expect(getMenuEl()).toBeTruthy();

			const outside = document.createElement("div");
			document.body.appendChild(outside);
			outside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

			expect(getMenuEl()).toBeNull();
		});

		it("stays open when a pointerdown lands inside the menu", () => {
			const { open, getMenuEl } = setup();
			open(0, 0);
			const menuEl = getMenuEl()!;

			menuEl.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

			expect(getMenuEl()).toBeTruthy();
		});

		it("closes on window resize", () => {
			const { open, getMenuEl } = setup();
			open(0, 0);

			window.dispatchEvent(new Event("resize"));

			expect(getMenuEl()).toBeNull();
		});

		it("closes when anything outside it scrolls", () => {
			const { open, getMenuEl } = setup();
			open(0, 0);

			document.body.appendChild(document.createElement("div")).dispatchEvent(new Event("scroll", { bubbles: false }));

			expect(getMenuEl()).toBeNull();
		});
	});

	describe("asked again", () => {
		it("opens the menu for the given clip", () => {
			const { open, getMenuEl, getDeleteItem, mockEdit } = setup();

			open(2, 4);

			expect(getMenuEl()).toBeTruthy();
			expect(getDeleteItem()).toBeTruthy();
			// Verify the right clip was used
			getDeleteItem()!.click();
			expect(mockEdit.deleteClipById).toHaveBeenCalledWith("2:4");
		});

		it("closes for the same clip", () => {
			const { open, getMenuEl } = setup();

			open(0, 0);
			expect(getMenuEl()).toBeTruthy();

			open(0, 0);
			expect(getMenuEl()).toBeNull();
		});

		it("switches to a different clip", () => {
			const { open, getMenuEl, getDeleteItem, mockEdit } = setup();

			open(0, 0);
			expect(getMenuEl()).toBeTruthy();

			open(1, 0);
			expect(getMenuEl()).toBeTruthy();

			getDeleteItem()!.click();
			expect(mockEdit.deleteClipById).toHaveBeenLastCalledWith("1:0");
		});
	});
});
