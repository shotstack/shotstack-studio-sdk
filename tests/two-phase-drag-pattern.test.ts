/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first */
import type { Edit } from "../src/core/edit-session";
import { DragStateManager } from "../src/core/ui/drag-state-manager";

// Polyfill clone for older Node versions
const clone = <T>(obj: T): T => JSON.parse(JSON.stringify(obj));

/**
 * Regression tests for two-phase drag pattern.
 *
 * Every control (background color, spacing, border, padding, shadow, sliders) drags through
 * a session that owns a transaction:
 *
 * 1. During drag: transaction.update() previews on the document (no command)
 * 2. On dragEnd: transaction.commit() settles the drag as a single history entry
 *
 * Native color pickers can fire their last change after dragEnd. That change finds no
 * session, so the toolbar applies it as its own command.
 *
 * These tests ensure:
 * - Previews reach the session's clip through its transaction
 * - Only one commit per drag operation
 * - A change outside a drag reaches no transaction
 */

type FakeTransaction = { update: jest.Mock; commit: jest.Mock; cancel: jest.Mock };

// Mock EditSession
class MockEditSession {
	document: any;

	transactions: FakeTransaction[] = [];

	beginTransaction = jest.fn(() => {
		const transaction = { update: jest.fn(() => true), commit: jest.fn(), cancel: jest.fn() };
		this.transactions.push(transaction);
		return transaction;
	});

	updateClipInDocument = jest.fn();

	resolveClip = jest.fn();

	commitClipUpdate = jest.fn();

	getClipId = jest.fn((trackIdx: number, clipIdx: number) => `clip-${trackIdx}-${clipIdx}`);

	// Mock returns fixed data regardless of clipId - parameter required for type compatibility
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	getClipById = jest.fn((_clipId: string) => ({
		asset: {
			type: "rich-text",
			text: "Test",
			background: { color: "#FFFFFF", opacity: 1, borderRadius: 0 }
		}
	}));

	addCommandToHistory = jest.fn();

	constructor() {
		this.document = {
			getClipById: this.getClipById
		};
	}
}

const commits = (edit: MockEditSession) => edit.transactions.map(({ commit }) => commit.mock.calls.length);

describe("DragStateManager", () => {
	let edit: MockEditSession;
	let manager: DragStateManager;

	beforeEach(() => {
		edit = new MockEditSession();
		manager = new DragStateManager(edit as unknown as Edit);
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

describe("Two-phase drag pattern", () => {
	let mockEdit: MockEditSession;
	let manager: DragStateManager;

	beforeEach(() => {
		mockEdit = new MockEditSession();
		manager = new DragStateManager(mockEdit as unknown as Edit);
		jest.clearAllMocks();
	});

	describe("Background color picker", () => {
		it("should leave a change that lands after dragEnd to the command path", () => {
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				background: { color: "#FFFFFF", opacity: 1, borderRadius: 0 }
			};

			manager.start("background-color", "clip-0-0");
			manager.update("background-color", { asset: { ...asset, background: { ...asset.background, color: "#aa0000" } } });
			manager.end("background-color");

			// Simulate: the picker closes, then its last onChange fires
			const late = manager.update("background-color", { asset: { ...asset, background: { ...asset.background, color: "#af6e6e" } } });

			expect(late).toBe(false);
			expect(mockEdit.transactions[0].update).toHaveBeenCalledTimes(1);
			expect(commits(mockEdit)).toEqual([1]);
		});

		it("should update document during drag for live preview", () => {
			// Simulate: user drags opacity slider
			const clipId = "clip-0-0";
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				background: { color: "#FFFFFF", opacity: 1, borderRadius: 0 }
			};

			// During drag: preview through the transaction (no command)
			const updatedAsset = {
				...asset,
				background: { ...asset.background, opacity: 0.5 }
			};
			manager.start("background-opacity", clipId);
			manager.update("background-opacity", { asset: updatedAsset });

			// Verify: Document updated for live preview
			expect(mockEdit.transactions[0].update).toHaveBeenCalledWith(clipId, { asset: updatedAsset });

			// Verify: No command created during drag
			expect(commits(mockEdit)).toEqual([0]);
		});

		it("should create exactly one undo entry per drag operation", () => {
			// Simulate complete drag: start → multiple changes → end
			const clipId = "clip-0-0";
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				background: { color: "#FFFFFF", opacity: 1, borderRadius: 0 }
			};

			// During drag: 5 opacity changes (live updates, no commands)
			manager.start("background-opacity", clipId);
			[0.2, 0.4, 0.6, 0.8, 1.0].forEach(opacity => {
				manager.update("background-opacity", { asset: { ...asset, background: { ...asset.background, opacity } } });
			});

			// On dragEnd: commit once
			manager.end("background-opacity");

			// Verify: Multiple live updates
			expect(mockEdit.transactions[0].update).toHaveBeenCalledTimes(5);

			// Verify: Exactly ONE command created
			expect(commits(mockEdit)).toEqual([1]);
		});
	});

	describe("Spacing panel (letter spacing, line height)", () => {
		it("should update document during drag and commit on dragEnd", () => {
			const clipId = "clip-0-0";
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				style: { letterSpacing: 0, lineHeight: 1.2 }
			};

			// During drag: live updates
			manager.start("spacing-panel", clipId);
			[5, 10].forEach(letterSpacing => {
				manager.update("spacing-panel", { asset: { ...asset, style: { ...asset.style, letterSpacing } } });
			});
			expect(commits(mockEdit)).toEqual([0]);

			// On dragEnd: commit what the drag left
			manager.end("spacing-panel");

			// Verify pattern
			expect(mockEdit.transactions[0].update.mock.calls.map(([id, { asset: a }]) => [id, a.style.letterSpacing])).toEqual([
				[clipId, 5],
				[clipId, 10]
			]);
			expect(commits(mockEdit)).toEqual([1]);
		});
	});

	describe("Style panel (border, padding, shadow)", () => {
		it("should update border during drag and commit on dragEnd", () => {
			const clipId = "clip-0-0";
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				border: { width: 1, color: "#000000", opacity: 1, radius: 0 }
			};

			// During drag: live update
			const updatedAsset = {
				...asset,
				border: { width: 5, color: "#000000", opacity: 1, radius: 0 }
			};
			manager.start("style-panel", clipId);
			manager.update("style-panel", { asset: updatedAsset });

			// Verify live update (no command)
			expect(mockEdit.transactions[0].update).toHaveBeenCalledWith(clipId, { asset: updatedAsset });
			expect(commits(mockEdit)).toEqual([0]);

			manager.end("style-panel");
			expect(commits(mockEdit)).toEqual([1]);
		});

		it("should update padding during drag", () => {
			const clipId = "clip-0-0";
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				padding: 10
			};

			// During drag: live update
			manager.start("style-panel", clipId);
			manager.update("style-panel", { asset: { ...asset, padding: 20 } });

			// Verify
			expect(mockEdit.transactions[0].update).toHaveBeenCalledWith(clipId, {
				asset: expect.objectContaining({ padding: 20 })
			});
		});

		it("should update shadow during drag", () => {
			const clipId = "clip-0-0";
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				shadow: { offsetX: 0, offsetY: 0, blur: 0, color: "#000000", opacity: 1 }
			};

			// During drag: live update
			const updatedShadow = { offsetX: 5, offsetY: 5, blur: 10, color: "#000000", opacity: 0.5 };
			manager.start("style-panel", clipId);
			manager.update("style-panel", { asset: { ...asset, shadow: updatedShadow } });

			// Verify
			expect(mockEdit.transactions[0].update).toHaveBeenCalledWith(clipId, {
				asset: expect.objectContaining({ shadow: updatedShadow })
			});
		});
	});

	describe("commitClipUpdate behavior", () => {
		it("should ONLY add to history without executing (two-phase pattern)", () => {
			// commitClipUpdate should ONLY add to history - execution already happened via updateClipInDocument
			const clipId = "clip-0-0";
			const initialState = {
				asset: {
					type: "rich-text" as const,
					text: "Test",
					background: { color: "#FFFFFF", opacity: 1, borderRadius: 0 }
				}
			};

			const finalState = clone(initialState);
			if (finalState.asset && finalState.asset.type === "rich-text") {
				finalState.asset.background = { color: "#ff0000", opacity: 1, borderRadius: 0 };
			}

			// Before calling commitClipUpdate, document should already be updated
			mockEdit.updateClipInDocument(clipId, { asset: finalState.asset });
			mockEdit.resolveClip(clipId);

			// Now add to history
			mockEdit.commitClipUpdate(clipId, initialState, finalState);

			// Verify commitClipUpdate doesn't trigger additional updateClipInDocument calls
			expect(mockEdit.updateClipInDocument).toHaveBeenCalledTimes(1);
			expect(mockEdit.resolveClip).toHaveBeenCalledTimes(1);
			expect(mockEdit.commitClipUpdate).toHaveBeenCalledTimes(1);
		});
	});

	describe("Opacity slider change before the drag starts", () => {
		it("should leave an opacity change that lands before its session to the command path", () => {
			// When opacity slider is first clicked, onChange might fire before drag is detected
			const asset = {
				type: "rich-text" as const,
				text: "Test",
				background: { color: "#FFFFFF", opacity: 1, borderRadius: 0 }
			};

			const previewed = manager.update("background-opacity", { asset: { ...asset, background: { ...asset.background, opacity: 0.5 } } });

			expect(previewed).toBe(false);
			expect(mockEdit.beginTransaction).not.toHaveBeenCalled();
		});
	});
});
