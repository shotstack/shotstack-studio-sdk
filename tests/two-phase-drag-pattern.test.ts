/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first */
import { DragStateManager } from "../src/core/ui/drag-state-manager";

type FakeTransaction = { update: jest.Mock; commit: jest.Mock; cancel: jest.Mock };

class FakeEdit {
	transactions: FakeTransaction[] = [];

	beginTransaction = jest.fn(() => {
		const transaction = { update: jest.fn(() => true), commit: jest.fn(async () => ({ status: "success" })), cancel: jest.fn() };
		this.transactions.push(transaction);
		return transaction;
	});
}

const dragsOn = ({ beginTransaction }: FakeEdit, redraw: () => void) =>
	new DragStateManager({ unstable_beginTransaction: beginTransaction as never, signal: new AbortController().signal }, redraw);

const commits = (edit: FakeEdit) => edit.transactions.map(({ commit }) => commit.mock.calls.length);

describe("DragStateManager", () => {
	let edit: FakeEdit;
	let manager: DragStateManager;
	const redraw = jest.fn();

	beforeEach(() => {
		edit = new FakeEdit();
		redraw.mockClear();
		manager = dragsOn(edit, redraw);
	});

	it("should create and retrieve drag sessions per control", () => {
		manager.start("background-opacity", "clip-123");

		const session = manager.get("background-opacity");
		expect(session?.clipId).toBe("clip-123");
		expect(session?.transaction).toBe(edit.transactions[0]);
	});

	it("should handle multiple simultaneous drags", () => {
		manager.start("background-checkbox", "clip-1");
		manager.start("background-opacity", "clip-1");

		expect(manager.get("background-checkbox")?.transaction).toBe(edit.transactions[0]);
		expect(manager.get("background-opacity")?.transaction).toBe(edit.transactions[1]);
	});

	it("should preview through the session's transaction on the session's clip", () => {
		manager.start("background-opacity", "clip-1");

		expect(manager.update("background-opacity", { opacity: 0.5 })).toBe(true);
		expect(edit.transactions[0].update).toHaveBeenCalledWith("clip-1", { opacity: 0.5 });
	});

	it("should report a preview the transaction refuses", () => {
		manager.start("background-opacity", "clip-1");
		edit.transactions[0].update.mockReturnValue(false);

		expect(manager.update("background-opacity", { opacity: 0.5 })).toBe(false);
	});

	it("should preview nothing for a control with no session", () => {
		expect(manager.update("background-opacity", { opacity: 0.5 })).toBe(false);
		expect(edit.beginTransaction).not.toHaveBeenCalled();
	});

	it("should end drag session, commit it and return it", () => {
		manager.start("animation-duration", "clip-456");
		const session = manager.end("animation-duration");

		expect(session?.clipId).toBe("clip-456");
		expect(commits(edit)).toEqual([1]);
		expect(manager.get("animation-duration")).toBeNull();
	});

	it("should have the control redrawn when its commit is refused, and only then", async () => {
		manager.start("fill", "clip-1");
		manager.end("fill");
		await Promise.resolve();
		expect(redraw).not.toHaveBeenCalled();

		manager.start("fill", "clip-1");
		edit.transactions[1].commit.mockResolvedValue({ status: "noop", message: "Locked" });
		manager.end("fill");
		await Promise.resolve();
		expect(redraw).toHaveBeenCalledTimes(1);
	});

	it("should leave the field being typed in as typed when the control is redrawn", async () => {
		const field = document.body.appendChild(document.createElement("input"));
		field.focus();
		field.value = "7";
		redraw.mockImplementationOnce(() => {
			field.value = "48";
		});
		manager.start("fill", "clip-1");
		edit.transactions[0].commit.mockResolvedValue({ status: "noop", message: "Nothing changed" });
		manager.end("fill");
		await Promise.resolve();
		field.remove();

		expect([redraw.mock.calls.length, field.value]).toEqual([1, "7"]);
	});

	it("should return null when ending non-existent session", () => {
		const session = manager.end("non-existent");
		expect(session).toBeNull();
	});

	it("should commit a session the control still has open before starting another", () => {
		manager.start("fill", "clip-1");
		manager.start("fill", "clip-1");

		expect(commits(edit)).toEqual([1, 0]);
		expect(manager.get("fill")?.transaction).toBe(edit.transactions[1]);
	});

	it("should abandon a session without settling its transaction", () => {
		manager.start("corner", "clip-1");
		const session = manager.abandon("corner");

		expect(session?.transaction).toBe(edit.transactions[0]);
		expect([edit.transactions[0].commit, edit.transactions[0].cancel].map(fn => fn.mock.calls.length)).toEqual([0, 0]);
		expect(manager.isDragging("corner")).toBe(false);
	});

	it("should clear and commit sessions for specific clip", () => {
		manager.start("background-opacity", "clip-1");
		manager.start("spacing-panel", "clip-1");
		manager.start("style-panel", "clip-2");

		manager.clear("clip-1");

		expect(manager.get("background-opacity")).toBeNull();
		expect(manager.get("spacing-panel")).toBeNull();
		expect(manager.get("style-panel")).toBeTruthy(); // Different clip, still active
		expect(commits(edit)).toEqual([1, 1, 0]);
	});

	it("should clear and commit all sessions when no clipId provided", () => {
		manager.start("background-opacity", "clip-1");
		manager.start("style-panel", "clip-2");

		manager.clear();

		expect(manager.get("background-opacity")).toBeNull();
		expect(manager.get("style-panel")).toBeNull();
		expect(commits(edit)).toEqual([1, 1]);
	});

	it("should correctly report dragging state", () => {
		expect(manager.isDragging("background-color")).toBe(false);

		manager.start("background-color", "clip-1");
		expect(manager.isDragging("background-color")).toBe(true);

		manager.end("background-color");
		expect(manager.isDragging("background-color")).toBe(false);
	});

	it("should handle checkbox → opacity rapid sequence (browser timing fix)", () => {
		// 1. User clicks checkbox → drag starts
		manager.start("background-checkbox", "clip-1");
		expect(manager.isDragging("background-checkbox")).toBe(true);

		// 2. User immediately drags opacity (before checkbox blur)
		manager.start("background-opacity", "clip-1");
		expect(manager.isDragging("background-opacity")).toBe(true);

		// 3. Checkbox blur fires late and ends its session
		manager.end("background-checkbox");

		// 4. Opacity should still be dragging (not affected by checkbox blur)
		expect(manager.isDragging("background-opacity")).toBe(true);
		expect(manager.isDragging("background-checkbox")).toBe(false);
		expect(commits(edit)).toEqual([1, 0]);
	});
});
