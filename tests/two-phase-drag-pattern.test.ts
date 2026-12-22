/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first */
import { DragStateManager } from "../src/core/ui/drag-state-manager";

describe("DragStateManager", () => {
	let manager: DragStateManager;

	beforeEach(() => {
		manager = new DragStateManager();
	});

	it("should create and retrieve drag sessions per control", () => {
		const mockState = {
			asset: { type: "rich-text" as const, text: "Test" }
		} as any;

		manager.start("background-opacity", "clip-123", mockState);

		const session = manager.get("background-opacity");
		expect(session).toBeTruthy();
		expect(session?.clipId).toBe("clip-123");
		expect(session?.initialState).toEqual(mockState);
	});

	it("should handle multiple simultaneous drags", () => {
		const state1 = { asset: { type: "rich-text" as const, text: "Test1" } } as any;
		const state2 = { asset: { type: "rich-text" as const, text: "Test2" } } as any;

		manager.start("background-checkbox", "clip-1", state1);
		manager.start("background-opacity", "clip-1", state2);

		expect(manager.get("background-checkbox")).toBeTruthy();
		expect(manager.get("background-opacity")).toBeTruthy();
		expect((manager.get("background-checkbox")?.initialState.asset as any).text).toBe("Test1");
		expect((manager.get("background-opacity")?.initialState.asset as any).text).toBe("Test2");
	});

	it("should end drag session and return it", () => {
		const mockState = { asset: { type: "rich-text" as const, text: "Test" } } as any;

		manager.start("animation-duration", "clip-456", mockState);
		const session = manager.end("animation-duration");

		expect(session).toBeTruthy();
		expect(session?.clipId).toBe("clip-456");
		expect(manager.get("animation-duration")).toBeNull();
	});

	it("should return null when ending non-existent session", () => {
		const session = manager.end("non-existent");
		expect(session).toBeNull();
	});

	it("should clear sessions for specific clip", () => {
		const state = { asset: { type: "rich-text" as const, text: "Test" } } as any;

		manager.start("background-opacity", "clip-1", state);
		manager.start("spacing-panel", "clip-1", state);
		manager.start("style-panel", "clip-2", state);

		manager.clear("clip-1");

		expect(manager.get("background-opacity")).toBeNull();
		expect(manager.get("spacing-panel")).toBeNull();
		expect(manager.get("style-panel")).toBeTruthy(); // Different clip, still active
	});

	it("should clear all sessions when no clipId provided", () => {
		const state = { asset: { type: "rich-text" as const, text: "Test" } } as any;

		manager.start("background-opacity", "clip-1", state);
		manager.start("style-panel", "clip-2", state);

		manager.clear();

		expect(manager.get("background-opacity")).toBeNull();
		expect(manager.get("style-panel")).toBeNull();
	});

	it("should correctly report dragging state", () => {
		const state = { asset: { type: "rich-text" as const, text: "Test" } } as any;

		expect(manager.isDragging("background-color")).toBe(false);

		manager.start("background-color", "clip-1", state);
		expect(manager.isDragging("background-color")).toBe(true);

		manager.end("background-color");
		expect(manager.isDragging("background-color")).toBe(false);
	});

	it("should handle checkbox → opacity rapid sequence (browser timing fix)", () => {
		const state = { asset: { type: "rich-text" as const, text: "Test" } } as any;

		// 1. User clicks checkbox → drag starts
		manager.start("background-checkbox", "clip-1", state);
		expect(manager.isDragging("background-checkbox")).toBe(true);

		// 2. User immediately drags opacity (before checkbox blur)
		manager.start("background-opacity", "clip-1", state);
		expect(manager.isDragging("background-opacity")).toBe(true);

		// 3. Checkbox blur fires late and ends its session
		manager.end("background-checkbox");

		// 4. Opacity should still be dragging (not affected by checkbox blur)
		expect(manager.isDragging("background-opacity")).toBe(true);
		expect(manager.isDragging("background-checkbox")).toBe(false);
	});

	it("should deep clone initialState to prevent mutations", () => {
		const mockState = {
			asset: { type: "rich-text" as const, text: "Test", background: { color: "#fff", opacity: 1 } }
		} as any;

		manager.start("background-opacity", "clip-1", mockState);

		// Mutate original
		mockState.asset.background.color = "#000";

		// Session should have pristine copy
		const session = manager.get("background-opacity");
		expect((session?.initialState.asset as any).background.color).toBe("#fff");
	});
});
