/**
 * @jest-environment jsdom
 */

/**
 * SVG Toolbar Regression Tests
 *
 * Tests for critical bug fixes in the SvgToolbar implementation:
 * 1. DOMParser-based SVG manipulation (replaced regex)
 * 2. Separate initial state fields (prevents race conditions)
 * 3. Pure scaling calculation function (eliminates duplication)
 * 4. Dimension parsing from shape elements (not SVG root)
 * 5. Negative value clamping
 * 6. Error state cleanup
 */

import type { ResolvedClip, SvgAsset } from "@schemas";
import { sec } from "@timing/types";
import type { Edit } from "@core/edit-session";

// Polyfill structuredClone for jsdom
if (typeof structuredClone === "undefined") {
	global.structuredClone = (obj: unknown) => JSON.parse(JSON.stringify(obj));
}

// Mock dependencies
jest.mock("@styles/inject", () => ({
	injectShotstackStyles: jest.fn()
}));

// Import after mocks
// eslint-disable-next-line import/first
import { SvgToolbar } from "@core/ui/svg-toolbar";
// eslint-disable-next-line import/first
import { updateSvgAttribute } from "@core/shared/svg-utils";
// eslint-disable-next-line import/first -- the mocks above come first
import contextOf from "./helpers/plugin-context";

// ─────────────────────────────────────────────────────────────────────────────
// Helper Functions
// ─────────────────────────────────────────────────────────────────────────────

function createMockEditSession() {
	const transaction = { update: jest.fn(), commit: jest.fn(async () => ({ status: "success" })), cancel: jest.fn() };
	return {
		actions: { can: () => undefined },
		getClipId: jest.fn().mockReturnValue("clip-123"),
		getResolvedClip: jest.fn(),
		getDocumentClip: jest.fn(),
		getResolvedClipById() {
			return this.getResolvedClip();
		},
		getClipById() {
			return this.getDocumentClip();
		},
		getDocument() {
			return { getTemplateClip: () => this.getDocumentClip() };
		},
		updateClip: jest.fn(),
		transaction,
		beginTransaction: jest.fn(() => transaction),
		deleteClip: jest.fn(),
		canDeleteClip: jest.fn(() => true),
		getInternalEvents: () => ({ on: jest.fn() }),
		events: { on: jest.fn(), off: jest.fn() }
	};
}

function createSvgClip(svgSrc: string): ResolvedClip {
	return {
		id: "clip-123",
		asset: {
			type: "svg",
			src: svgSrc
		} as SvgAsset,
		start: sec(0),
		length: sec(10)
	};
}

function createToolbar(mockEdit: ReturnType<typeof createMockEditSession>) {
	const toolbar = new SvgToolbar(mockEdit as unknown as Edit, contextOf(mockEdit));
	// @ts-expect-error - accessing protected property for testing
	toolbar.selectedTrackIdx = 0;
	// @ts-expect-error - accessing protected property for testing
	toolbar.selectedClipIdx = 0;

	// Create a mock parent element
	const parent = document.createElement("div");
	document.body.appendChild(parent);

	toolbar.mount(parent);

	return { toolbar, parent };
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests: Critical Bug Fixes
// ─────────────────────────────────────────────────────────────────────────────

describe("SvgToolbar - Critical Bug Fixes", () => {
	describe("updateSvgAttribute - DOMParser approach", () => {
		it("updates shape attributes, not SVG root attributes", () => {
			// SVG with fill on root and shape
			const svg = '<svg fill="none"><rect fill="red" width="100" height="100"/></svg>';

			const result = updateSvgAttribute(svg, "fill", "blue");

			// Parse result to verify
			const doc = new DOMParser().parseFromString(result, "image/svg+xml");
			const svgRoot = doc.querySelector("svg");
			const rect = doc.querySelector("rect");

			// Root fill should remain unchanged
			expect(svgRoot?.getAttribute("fill")).toBe("none");
			// Shape fill should be updated
			expect(rect?.getAttribute("fill")).toBe("blue");
		});

		it("targets only the first shape element", () => {
			const svg = '<svg><rect fill="red" width="100" height="100"/><circle fill="green" r="50"/></svg>';

			const result = updateSvgAttribute(svg, "fill", "blue");

			const doc = new DOMParser().parseFromString(result, "image/svg+xml");
			const rect = doc.querySelector("rect");
			const circle = doc.querySelector("circle");

			// Only first shape should be updated
			expect(rect?.getAttribute("fill")).toBe("blue");
			expect(circle?.getAttribute("fill")).toBe("green");
		});

		it("adds attribute if shape doesn't have it", () => {
			const svg = '<svg><rect width="100" height="100"/></svg>';

			const result = updateSvgAttribute(svg, "rx", "10");

			const doc = new DOMParser().parseFromString(result, "image/svg+xml");
			const rect = doc.querySelector("rect");

			expect(rect?.getAttribute("rx")).toBe("10");
		});

		it("handles SVG with no shape elements (fallback)", () => {
			const svg = "<svg><g></g></svg>";

			const result = updateSvgAttribute(svg, "fill", "blue");

			// Should return original SVG unchanged (no shapes to modify)
			expect(result).toBe(svg);
		});

		it("handles all shape types (rect, circle, polygon, path, ellipse, line, polyline)", () => {
			const shapeTypes = [
				'<rect width="100" height="100"/>',
				'<circle r="50"/>',
				'<polygon points="0,0 100,0 50,100"/>',
				'<path d="M0,0 L100,100"/>',
				'<ellipse rx="50" ry="30"/>',
				'<line x1="0" y1="0" x2="100" y2="100"/>',
				'<polyline points="0,0 100,0 100,100"/>'
			];

			shapeTypes.forEach(shapeElement => {
				const svg = `<svg>${shapeElement}</svg>`;

				const result = updateSvgAttribute(svg, "fill", "blue");

				const doc = new DOMParser().parseFromString(result, "image/svg+xml");
				const shape = doc.querySelector("svg")?.querySelector("rect, circle, polygon, path, ellipse, line, polyline");

				expect(shape?.getAttribute("fill")).toBe("blue");
			});
		});
	});

	describe("getMaxRadius - Pixel-based (Figma model)", () => {
		// @ts-expect-error - accessing private static method for testing
		const getMaxRadius = SvgToolbar.getMaxRadius.bind(SvgToolbar);

		it("returns half the shortest side regardless of viewBox", () => {
			const doc = new DOMParser().parseFromString('<svg viewBox="0 0 200 200"><rect width="100" height="100"/></svg>', "image/svg+xml");
			const shape = doc.querySelector("rect")!;

			expect(getMaxRadius(shape)).toBe(50); // min(100, 100) / 2
		});

		it("uses smallest dimension for maxRadius", () => {
			const doc = new DOMParser().parseFromString('<svg><rect width="200" height="100"/></svg>', "image/svg+xml");
			const shape = doc.querySelector("rect")!;

			expect(getMaxRadius(shape)).toBe(50); // min(200, 100) / 2
		});

		it("handles missing width/height attributes", () => {
			const doc = new DOMParser().parseFromString("<svg><rect/></svg>", "image/svg+xml");
			const shape = doc.querySelector("rect")!;

			expect(getMaxRadius(shape)).toBe(50); // defaults to 100x100, so 100/2
		});

		it("is a pure function (no side effects)", () => {
			const doc = new DOMParser().parseFromString('<svg viewBox="0 0 200 200"><rect width="100" height="100"/></svg>', "image/svg+xml");
			const shape = doc.querySelector("rect")!;

			expect(getMaxRadius(shape)).toEqual(getMaxRadius(shape));
		});
	});

	describe("Separate initial state fields", () => {
		it("maintains independent drag sessions for fill and corner radius", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect fill="red" width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// Get input elements
			// @ts-expect-error - accessing private property
			const fillInput = toolbar.fillColorInput as HTMLInputElement;
			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;
			// @ts-expect-error - accessing private property
			const { dragManager } = toolbar;

			// Simulate fill color interaction
			fillInput.dispatchEvent(new Event("pointerdown"));

			// Verify fill drag session is active, corner is not
			expect(dragManager.isDragging("fill")).toBe(true);
			expect(dragManager.isDragging("corner")).toBe(false);

			// Simulate corner radius interaction
			cornerInput.value = "10";
			cornerInput.dispatchEvent(new Event("input"));

			// Verify both drag sessions are active independently
			expect(dragManager.isDragging("fill")).toBe(true);
			expect(dragManager.isDragging("corner")).toBe(true);

			// Verify they have separate sessions with different initial states
			const fillSession = dragManager.get("fill");
			const cornerSession = dragManager.get("corner");
			expect(fillSession).not.toBe(cornerSession);
		});

		it("commits separate undo entries for fill and corner radius", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect fill="red" width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// @ts-expect-error - accessing private property
			const fillInput = toolbar.fillColorInput as HTMLInputElement;
			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

			// Complete fill color change
			fillInput.dispatchEvent(new Event("pointerdown"));
			fillInput.value = "#0000ff";
			fillInput.dispatchEvent(new Event("input"));
			fillInput.dispatchEvent(new Event("change"));

			// The fill drag should commit once
			expect(mockEdit.transaction.commit).toHaveBeenCalledTimes(1);

			// Complete corner radius change
			cornerInput.value = "10";
			cornerInput.dispatchEvent(new Event("input"));
			cornerInput.dispatchEvent(new Event("blur"));

			// Two commits, one for each control
			expect(mockEdit.transaction.commit).toHaveBeenCalledTimes(2);
		});

		it("clears drag session after commit", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect fill="red" width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// @ts-expect-error - accessing private property
			const fillInput = toolbar.fillColorInput as HTMLInputElement;
			// @ts-expect-error - accessing private property
			const { dragManager } = toolbar;

			fillInput.dispatchEvent(new Event("pointerdown"));
			fillInput.value = "#0000ff";
			fillInput.dispatchEvent(new Event("input"));
			fillInput.dispatchEvent(new Event("change"));

			// fill drag session should be ended after commit
			expect(dragManager.isDragging("fill")).toBe(false);
		});
	});

	describe("Dimension parsing from shape elements", () => {
		it("uses shape dimensions, not SVG root dimensions", () => {
			const mockEdit = createMockEditSession();
			// SVG root has 100% width, shape has specific dimensions
			const svgClip = createSvgClip('<svg width="100%" height="100%" viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// Call syncState to initialize max value based on SVG
			// @ts-expect-error - accessing protected method for testing
			toolbar.syncState();

			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

			// Max should be calculated from rect (50x50), not svg (100%)
			// maxRadius = min(50, 50) / 2 = 25
			expect(cornerInput.max).toBe("25");
		});

		it("handles shapes without explicit dimensions", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// Call syncState to initialize max value based on SVG
			// @ts-expect-error - accessing protected method for testing
			toolbar.syncState();

			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

			// Should use default 100x100 dimensions
			expect(cornerInput.max).toBe("50");
		});
	});

	describe("Negative value clamping", () => {
		it("clamps negative corner radius values to 0", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

			// Try to set negative value
			cornerInput.value = "-5";
			cornerInput.dispatchEvent(new Event("input"));

			// Value should be clamped to 0
			expect(cornerInput.value).toBe("0");
		});

		it("allows 0 as valid corner radius", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

			cornerInput.value = "0";
			cornerInput.dispatchEvent(new Event("input"));

			expect(cornerInput.value).toBe("0");
			// 0 radius returns early after NaN check but doesn't update - this is expected behavior
		});

		it("clamps values exceeding maxRadius", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

			// Clamping happens dynamically during input event based on parsed SVG
			// The value is clamped to calculated maxRadius
			cornerInput.value = "50";
			cornerInput.dispatchEvent(new Event("input"));

			// Value is clamped to maxRadius calculated from SVG dimensions
			// For 50x50 rect with viewBox 100, maxRadius = (50/2)/1 = 25
			const clampedValue = parseInt(cornerInput.value, 10);
			expect(clampedValue).toBeLessThanOrEqual(25);
		});
	});

	describe("Error state cleanup", () => {
		it("clears corner drag session on error", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			// Force an error by making the preview throw
			mockEdit.transaction.update.mockImplementation(() => {
				throw new Error("Update failed");
			});

			const { toolbar } = createToolbar(mockEdit);

			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;
			// @ts-expect-error - accessing private property
			const { dragManager } = toolbar;

			const consoleSpy = jest.spyOn(console, "error").mockImplementation();

			cornerInput.value = "10";
			cornerInput.dispatchEvent(new Event("input"));

			// corner drag session should be ended after error
			expect(dragManager.isDragging("corner")).toBe(false);

			consoleSpy.mockRestore();
		});

		it("logs error when corner radius update fails", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			mockEdit.transaction.update.mockImplementation(() => {
				throw new Error("Update failed");
			});

			const { toolbar } = createToolbar(mockEdit);

			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

			const consoleSpy = jest.spyOn(console, "error").mockImplementation();

			cornerInput.value = "10";
			cornerInput.dispatchEvent(new Event("input"));

			expect(consoleSpy).toHaveBeenCalledWith("[SVG Corner Radius] Error applying radius:", expect.any(Error));

			consoleSpy.mockRestore();
		});
	});

	describe("dispose cleanup", () => {
		it("clears all drag sessions on dispose", () => {
			const mockEdit = createMockEditSession();
			const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect fill="red" width="50" height="50"/></svg>');
			mockEdit.getResolvedClip.mockReturnValue(svgClip);

			const { toolbar } = createToolbar(mockEdit);

			// Start both drag sessions
			// @ts-expect-error - accessing private property
			const fillInput = toolbar.fillColorInput as HTMLInputElement;
			// @ts-expect-error - accessing private property
			const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;
			// @ts-expect-error - accessing private property
			const { dragManager } = toolbar;

			fillInput.dispatchEvent(new Event("pointerdown"));
			cornerInput.value = "10";
			cornerInput.dispatchEvent(new Event("input"));

			// Verify both drag sessions are active
			expect(dragManager.isDragging("fill")).toBe(true);
			expect(dragManager.isDragging("corner")).toBe(true);

			// Dispose
			toolbar.dispose();

			// Both drag sessions should be cleared, each committed
			expect(dragManager.isDragging("fill")).toBe(false);
			expect(dragManager.isDragging("corner")).toBe(false);
			expect(mockEdit.transaction.commit).toHaveBeenCalledTimes(2);
		});
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Tests: Data Flow Integrity (From Abramov Review)
// ─────────────────────────────────────────────────────────────────────────────

describe("SvgToolbar - Data Flow Integrity", () => {
	it("renders no Scale control", () => {
		const { parent } = createToolbar(createMockEditSession());

		expect(parent.querySelector('[data-action="scale"]')).toBeNull();
		expect(parent.querySelector("[data-scale-slider-mount]")).toBeNull();
	});

	it("keeps keyframed opacity read-only", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
		const tweens = [{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" as const }];
		svgClip.opacity = structuredClone(tweens);
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar, parent } = createToolbar(mockEdit);
		// @ts-expect-error - accessing protected method for testing
		toolbar.syncState();

		const button = parent.querySelector<HTMLButtonElement>('[data-action="opacity"]')!;
		const range = parent.querySelector<HTMLInputElement>('[data-popup="opacity"] input[type="range"]')!;
		const value = parent.querySelector<HTMLInputElement>('[data-popup="opacity"] input[type="text"]')!;
		expect(button.disabled).toBe(true);
		expect(button.title).toBe("Keyframed values cannot be edited with this control");
		expect(range.disabled).toBe(true);
		expect(value.disabled).toBe(true);

		range.value = "50";
		range.dispatchEvent(new Event("input", { bubbles: true }));

		expect(mockEdit.updateClip).not.toHaveBeenCalled();
		expect(mockEdit.transaction.update).not.toHaveBeenCalled();
	});

	it("shows the selected clip's own value when opacity is keyframed", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
		svgClip.opacity = 0.2;
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar, parent } = createToolbar(mockEdit);
		// @ts-expect-error - accessing protected method for testing
		toolbar.syncState();
		const value = parent.querySelector<HTMLInputElement>(`[data-popup="opacity"] input[type="text"]`)!;
		expect(value.value).toBe("20%");

		const keyframed = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
		keyframed.opacity = [{ from: 0.8, to: 0.1, start: 0, length: 1, interpolation: "linear" as const }];
		mockEdit.getResolvedClip.mockReturnValue(keyframed);
		// @ts-expect-error - accessing protected method for testing
		toolbar.syncState();

		// Must not still read 20% — that described the clip that is no longer selected.
		expect(value.value).toBe("100%");
	});

	it("keeps document timing intent through a slider drag", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
		const documentClip = { ...svgClip, start: "auto", length: "end" };
		mockEdit.getResolvedClip.mockReturnValue(svgClip);
		mockEdit.getDocumentClip.mockReturnValue(documentClip);
		mockEdit.transaction.update.mockImplementation((_clipId: string, updates: object) => Object.assign(documentClip, updates));

		const { toolbar, parent } = createToolbar(mockEdit);
		// @ts-expect-error - accessing protected method for testing
		toolbar.syncState();

		const range = parent.querySelector<HTMLInputElement>(`[data-popup="opacity"] input[type="range"]`)!;
		range.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		range.value = "50";
		range.dispatchEvent(new Event("input", { bubbles: true }));
		range.dispatchEvent(new Event("change", { bubbles: true }));

		// The drag writes only the opacity, so the document it commits stays in document form, not resolved.
		expect(mockEdit.transaction.update).toHaveBeenCalledWith("clip-123", { opacity: 0.5 });
		expect(mockEdit.transaction.commit).toHaveBeenCalledTimes(1);
		expect(documentClip).toEqual(expect.objectContaining({ id: "clip-123", start: "auto", length: "end", opacity: 0.5 }));
	});

	it("reads from edit session as single source of truth", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg><rect fill="red" width="50" height="50"/></svg>');
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar } = createToolbar(mockEdit);

		// Toolbar reads from edit session when syncState is called
		// @ts-expect-error - accessing protected method for testing
		toolbar.syncState();

		expect(mockEdit.getResolvedClip).toHaveBeenCalled();
	});

	it("writes changes immediately back to edit session", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect fill="red" width="50" height="50"/></svg>');
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar } = createToolbar(mockEdit);

		// @ts-expect-error - accessing private property
		const fillInput = toolbar.fillColorInput as HTMLInputElement;

		fillInput.value = "#0000ff";
		fillInput.dispatchEvent(new Event("input"));

		// Should immediately update document
		expect(mockEdit.transaction.update).toHaveBeenCalled();
	});

	it("commits to undo history only once per edit session", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect fill="red" width="50" height="50"/></svg>');
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar } = createToolbar(mockEdit);

		// @ts-expect-error - accessing private property
		const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

		// Multiple input events (user typing)
		cornerInput.value = "5";
		cornerInput.dispatchEvent(new Event("input"));
		cornerInput.value = "10";
		cornerInput.dispatchEvent(new Event("input"));
		cornerInput.value = "15";
		cornerInput.dispatchEvent(new Event("input"));

		// No undo commits yet
		expect(mockEdit.transaction.commit).not.toHaveBeenCalled();

		// Blur (complete edit)
		cornerInput.dispatchEvent(new Event("blur"));

		// Single undo commit
		expect(mockEdit.transaction.commit).toHaveBeenCalledTimes(1);
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Tests: Edge Cases
// ─────────────────────────────────────────────────────────────────────────────

describe("SvgToolbar - Edge Cases", () => {
	it("handles SVG with no src attribute", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip("");
		// Remove src to test undefined/null handling
		// @ts-expect-error - intentionally creating invalid state for edge case testing
		delete svgClip.asset.src;
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar } = createToolbar(mockEdit);

		// @ts-expect-error - accessing private property
		const fillInput = toolbar.fillColorInput as HTMLInputElement;

		// Should handle gracefully without throwing
		expect(() => {
			fillInput.value = "#0000ff";
			fillInput.dispatchEvent(new Event("input"));
		}).not.toThrow();
	});

	it("handles malformed SVG gracefully", () => {
		const svgSrc = "not valid xml <>";

		const result = updateSvgAttribute(svgSrc, "fill", "blue");

		// Should return fallback (original or modified)
		expect(result).toBeTruthy();
	});

	it("handles NaN corner radius input", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar } = createToolbar(mockEdit);

		// @ts-expect-error - accessing private property
		const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

		cornerInput.value = "abc";
		cornerInput.dispatchEvent(new Event("input"));

		// Should not update document with NaN
		expect(mockEdit.transaction.update).not.toHaveBeenCalled();
	});

	it("handles empty corner radius input", () => {
		const mockEdit = createMockEditSession();
		const svgClip = createSvgClip('<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>');
		mockEdit.getResolvedClip.mockReturnValue(svgClip);

		const { toolbar } = createToolbar(mockEdit);

		// @ts-expect-error - accessing private property
		const cornerInput = toolbar.cornerRadiusInput as HTMLInputElement;

		cornerInput.value = "";
		cornerInput.dispatchEvent(new Event("input"));

		// Should not update document with empty value
		expect(mockEdit.transaction.update).not.toHaveBeenCalled();
	});
});
