/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first */

/**
 * Text-to-Image Toolbar Regression Tests
 *
 * Covers the toolbar introduced in 3ebf6a3:
 * 1. Mount and DOM structure (prompt textarea, dimension selectors, visual controls)
 * 2. Prompt editing with debounce
 * 3. Dimension selection (width/height)
 * 4. Two-phase opacity slider drag (live preview + single undo)
 * 5. State sync from clip data
 * 6. Dispose lifecycle cleanup
 */

/* eslint-disable max-classes-per-file */
import type { ResolvedClip } from "@schemas";
import { sec } from "@timing/types";
import type { Edit } from "@core/edit-session";

// Polyfill structuredClone for jsdom
if (typeof structuredClone === "undefined") {
	global.structuredClone = (obj: unknown) => JSON.parse(JSON.stringify(obj));
}

// Mock pixi.js before any imports that use it
jest.mock("pixi.js", () => ({}));

// Mock player module (pulls in pixi.js)
jest.mock("../src/components/canvas/players/player", () => ({
	Player: class MockPlayer {},
	PlayerType: {}
}));

// Mock edit-session (heavy module)
jest.mock("../src/core/edit-session", () => ({}));

jest.mock("@styles/inject", () => ({
	injectShotstackStyles: jest.fn()
}));

import { TextToImageToolbar } from "@core/ui/text-to-image-toolbar";
import contextOf from "./helpers/plugin-context";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function createMockEditSession() {
	const transaction = { update: jest.fn(), commit: jest.fn(async () => ({ status: "success" })), cancel: jest.fn() };
	const updateClip = jest.fn();
	return {
		actions: {
			can: () => undefined,
			// A real edit writes typed text as one clip update
			attempt: async (_action: string, { path, template }: { path: string; template: string }) =>
				updateClip(0, 0, { asset: { [path.replace("asset.", "")]: template } })
		},
		getClipId: jest.fn().mockReturnValue("clip-tti-1"),
		getResolvedClip: jest.fn(),
		getDocumentClip: jest.fn(),
		getResolvedClipById() {
			return this.getResolvedClip();
		},
		getClipById() {
			return this.getDocumentClip();
		},
		getDocument() {
			return { getTemplateClip: () => this.getResolvedClip() };
		},
		resolveMergeFields: (text: string) => text,
		updateClip,
		transaction,
		beginTransaction: jest.fn(() => transaction),
		deleteClip: jest.fn(),
		canDeleteClip: jest.fn(() => true),
		getInternalEvents: () => ({ on: jest.fn() }),
		events: { on: jest.fn(), off: jest.fn() },
		getOutputSize: () => ({ width: 1920, height: 1080 })
	};
}

function createTtiClip(overrides: Partial<ResolvedClip> = {}): ResolvedClip {
	return {
		id: "clip-tti-1",
		asset: {
			type: "text-to-image",
			prompt: "A cat sitting on a windowsill",
			width: 1024,
			height: 1024
		} as any, // eslint-disable-line @typescript-eslint/no-explicit-any
		start: sec(0),
		length: sec(5),
		fit: "crop",
		opacity: 1,
		scale: 1,
		...overrides
	} as ResolvedClip;
}

function mountToolbar(mockEdit: ReturnType<typeof createMockEditSession>): {
	toolbar: TextToImageToolbar;
	parent: HTMLDivElement;
} {
	const toolbar = new TextToImageToolbar(mockEdit as unknown as Edit, contextOf(mockEdit));
	const parent = document.createElement("div");
	document.body.appendChild(parent);
	toolbar.mount(parent);
	return { toolbar, parent };
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("TextToImageToolbar", () => {
	afterEach(() => {
		document.body.innerHTML = "";
		jest.restoreAllMocks();
	});

	it("keeps a prompt still waiting to apply as a drag that changed nothing settles", async () => {
		const mockEdit = createMockEditSession();
		mockEdit.getResolvedClip.mockReturnValue(createTtiClip());
		mockEdit.transaction.commit.mockResolvedValue({ status: "noop" });
		const { toolbar, parent } = mountToolbar(mockEdit);
		toolbar.show(0, 0);
		const range = parent.querySelector<HTMLInputElement>('[data-opacity-slider-mount] input[type="range"]')!;
		const prompt = parent.querySelector<HTMLTextAreaElement>("[data-prompt-textarea]")!;

		["pointerdown", "input", "pointerup"].forEach(type => range.dispatchEvent(new Event(type)));
		prompt.value = "Typed";
		prompt.dispatchEvent(new Event("input"));
		await Promise.resolve();

		expect([mockEdit.transaction.commit.mock.calls.length, prompt.value]).toEqual([1, "Typed"]);
		toolbar.dispose();
	});

	describe("mount and DOM structure", () => {
		it("mounts to the parent element", () => {
			const mockEdit = createMockEditSession();
			const { parent } = mountToolbar(mockEdit);

			expect(parent.querySelector(".ss-tti-toolbar")).toBeTruthy();
		});

		it("creates prompt section with textarea", () => {
			const mockEdit = createMockEditSession();
			const { parent } = mountToolbar(mockEdit);

			expect(parent.querySelector("[data-prompt-textarea]")).toBeTruthy();
			expect(parent.querySelector('[data-action="prompt"]')).toBeTruthy();
		});

		it("creates dimension selectors", () => {
			const mockEdit = createMockEditSession();
			const { parent } = mountToolbar(mockEdit);

			expect(parent.querySelector('[data-action="width"]')).toBeTruthy();
			expect(parent.querySelector('[data-action="height"]')).toBeTruthy();
			expect(parent.querySelector("[data-width-label]")).toBeTruthy();
			expect(parent.querySelector("[data-height-label]")).toBeTruthy();
		});

		it("creates visual controls (fit, opacity, transition, effect) and no Scale control", () => {
			const mockEdit = createMockEditSession();
			const { parent } = mountToolbar(mockEdit);

			expect(parent.querySelector('[data-action="fit"]')).toBeTruthy();
			expect(parent.querySelector('[data-action="opacity"]')).toBeTruthy();
			expect(parent.querySelector('[data-action="scale"]')).toBeNull();
			expect(parent.querySelector('[data-action="transition"]')).toBeTruthy();
			expect(parent.querySelector('[data-action="effect"]')).toBeTruthy();
		});

		it("mounts the opacity slider into its mount point and has no scale mount point", () => {
			const mockEdit = createMockEditSession();
			const { parent } = mountToolbar(mockEdit);

			// SliderControl creates range inputs inside mount points
			expect(parent.querySelector("[data-opacity-slider-mount] input[type='range']")).toBeTruthy();
			expect(parent.querySelector("[data-scale-slider-mount]")).toBeNull();
		});

		it("creates all dimension options", () => {
			const mockEdit = createMockEditSession();
			const { parent } = mountToolbar(mockEdit);

			const widthOptions = parent.querySelectorAll("[data-dim-width]");
			const heightOptions = parent.querySelectorAll("[data-dim-height]");

			expect(widthOptions.length).toBe(5); // 256, 512, 768, 1024, 1280
			expect(heightOptions.length).toBe(5);
		});
	});

	describe("state sync from clip", () => {
		it("syncs prompt text from clip asset", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const textarea = parent.querySelector("[data-prompt-textarea]") as HTMLTextAreaElement;
			expect(textarea.value).toBe("A cat sitting on a windowsill");

			toolbar.dispose();
		});

		it("syncs dimension values from clip asset", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip({
				asset: { type: "text-to-image", prompt: "test", width: 512, height: 768 } as any
			});
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			expect(parent.querySelector("[data-width-label]")?.textContent).toBe("512");
			expect(parent.querySelector("[data-height-label]")?.textContent).toBe("768");

			toolbar.dispose();
		});

		it("syncs fit value from clip", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip({ fit: "contain" });
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			expect(parent.querySelector("[data-fit-label]")?.textContent).toBe("Contain");

			toolbar.dispose();
		});

		it("syncs opacity value from clip", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip({ opacity: 0.5 });
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			expect(parent.querySelector("[data-opacity-value]")?.textContent).toBe("50%");

			toolbar.dispose();
		});

		it("falls back to edit size when asset has no dimensions", () => {
			const mockEdit = createMockEditSession();
			mockEdit.getOutputSize = () => ({ width: 1280, height: 720 });
			const clip = createTtiClip({
				asset: { type: "text-to-image", prompt: "test" } as any
			});
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			expect(parent.querySelector("[data-width-label]")?.textContent).toBe("1280");
			expect(parent.querySelector("[data-height-label]")?.textContent).toBe("720");

			toolbar.dispose();
		});
	});

	describe("dimension selection", () => {
		it("updates width when clicking a width option", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const option512 = parent.querySelector('[data-dim-width="512"]') as HTMLElement;
			option512.click();

			// Should update the asset via updateClip
			expect(mockEdit.updateClip).toHaveBeenCalledWith(
				0,
				0,
				expect.objectContaining({
					asset: expect.objectContaining({ width: 512 })
				})
			);

			toolbar.dispose();
		});

		it("updates height when clicking a height option", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const option768 = parent.querySelector('[data-dim-height="768"]') as HTMLElement;
			option768.click();

			expect(mockEdit.updateClip).toHaveBeenCalledWith(
				0,
				0,
				expect.objectContaining({
					asset: expect.objectContaining({ height: 768 })
				})
			);

			toolbar.dispose();
		});
	});

	describe("prompt editing", () => {
		beforeEach(() => {
			jest.useFakeTimers();
		});

		afterEach(() => {
			jest.useRealTimers();
		});

		it("debounces prompt changes", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const textarea = parent.querySelector("[data-prompt-textarea]") as HTMLTextAreaElement;

			// Type quickly
			textarea.value = "A dog";
			textarea.dispatchEvent(new Event("input", { bubbles: true }));
			textarea.value = "A dog in";
			textarea.dispatchEvent(new Event("input", { bubbles: true }));
			textarea.value = "A dog in a park";
			textarea.dispatchEvent(new Event("input", { bubbles: true }));

			// Should not have called updateClip yet (debounced)
			expect(mockEdit.updateClip).not.toHaveBeenCalled();

			// Fast-forward past debounce (150ms)
			jest.advanceTimersByTime(200);

			// Now the final value should be applied
			expect(mockEdit.updateClip).toHaveBeenCalledTimes(1);
			expect(mockEdit.updateClip).toHaveBeenCalledWith(
				0,
				0,
				expect.objectContaining({
					asset: expect.objectContaining({ prompt: "A dog in a park" })
				})
			);

			toolbar.dispose();
		});

		it("updates the prompt button text after debounce", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const textarea = parent.querySelector("[data-prompt-textarea]") as HTMLTextAreaElement;
			textarea.value = "New prompt text here";
			textarea.dispatchEvent(new Event("input", { bubbles: true }));

			jest.advanceTimersByTime(200);

			const promptText = parent.querySelector("[data-prompt-text]");
			expect(promptText?.textContent).toBe("New prompt text here");

			toolbar.dispose();
		});

		it("truncates long prompt text in button", () => {
			const mockEdit = createMockEditSession();
			const longPrompt = "A very long prompt that exceeds the maximum display length for the button text";
			const clip = createTtiClip({
				asset: { type: "text-to-image", prompt: longPrompt, width: 1024, height: 1024 } as any
			});
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const promptText = parent.querySelector("[data-prompt-text]");
			// truncatePrompt with maxLength=20 should truncate
			expect(promptText?.textContent?.length).toBeLessThanOrEqual(20);
			expect(promptText?.textContent).toContain("...");

			toolbar.dispose();
		});
	});

	describe("two-phase opacity slider drag", () => {
		it("keeps keyframed opacity read-only", () => {
			const mockEdit = createMockEditSession();
			const tweens = [{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" as const }];
			const clip = createTtiClip({ opacity: structuredClone(tweens) });
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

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
			toolbar.dispose();
		});

		it("uses live preview during opacity drag", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const { opacitySlider } = toolbar as any; // eslint-disable-line @typescript-eslint/no-explicit-any
			const rangeInput = (opacitySlider.container as HTMLElement)?.querySelector("input[type='range']") as HTMLInputElement;

			// Start drag
			rangeInput.dispatchEvent(new Event("pointerdown", { bubbles: true }));

			// Slide to 80%
			rangeInput.value = "80";
			rangeInput.dispatchEvent(new Event("input", { bubbles: true }));

			expect(mockEdit.transaction.update).toHaveBeenCalledWith("clip-tti-1", { opacity: 0.8 });
			expect(mockEdit.transaction.commit).not.toHaveBeenCalled();

			// Release
			rangeInput.dispatchEvent(new Event("change", { bubbles: true }));
			expect(mockEdit.transaction.commit).toHaveBeenCalledTimes(1);

			toolbar.dispose();
		});

		it("falls through to command path without drag session", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const { opacitySlider: opSlider } = toolbar as any; // eslint-disable-line @typescript-eslint/no-explicit-any
			const rangeInput = (opSlider.container as HTMLElement)?.querySelector("input[type='range']") as HTMLInputElement;

			// Input without pointerdown
			rangeInput.value = "60";
			rangeInput.dispatchEvent(new Event("input", { bubbles: true }));

			// Without drag session, should use command path
			expect(mockEdit.updateClip).toHaveBeenCalled();
			expect(mockEdit.beginTransaction).not.toHaveBeenCalled();

			toolbar.dispose();
		});
	});

	describe("fit selection", () => {
		it("applies fit change via updateClip", () => {
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			const containOption = parent.querySelector('[data-fit="contain"]') as HTMLElement;
			containOption.click();

			expect(mockEdit.updateClip).toHaveBeenCalledWith(0, 0, { fit: "contain" });

			toolbar.dispose();
		});
	});

	describe("popup management", () => {
		it("opens prompt popup when prompt button is clicked", () => {
			const mockEdit = createMockEditSession();
			const { toolbar, parent } = mountToolbar(mockEdit);

			const promptBtn = parent.querySelector('[data-action="prompt"]') as HTMLElement;
			promptBtn.click();

			const promptPopup = parent.querySelector('[data-popup="prompt"]') as HTMLElement;
			expect(promptPopup.classList.contains("visible")).toBe(true);

			toolbar.dispose();
		});

		it("closes other popups when opening a new one", () => {
			const mockEdit = createMockEditSession();
			const { toolbar, parent } = mountToolbar(mockEdit);

			// Open prompt popup
			const promptBtn = parent.querySelector('[data-action="prompt"]') as HTMLElement;
			promptBtn.click();

			// Open fit popup
			const fitBtn = parent.querySelector('[data-action="fit"]') as HTMLElement;
			fitBtn.click();

			const promptPopup = parent.querySelector('[data-popup="prompt"]') as HTMLElement;
			const fitPopup = parent.querySelector('[data-popup="fit"]') as HTMLElement;

			expect(promptPopup.classList.contains("visible")).toBe(false);
			expect(fitPopup.classList.contains("visible")).toBe(true);

			toolbar.dispose();
		});
	});

	describe("dispose lifecycle", () => {
		it("applies the waiting prompt once and clears drag sessions on dispose", () => {
			jest.useFakeTimers();
			const mockEdit = createMockEditSession();
			const clip = createTtiClip();
			mockEdit.getResolvedClip.mockReturnValue(clip);

			const { toolbar, parent } = mountToolbar(mockEdit);
			toolbar.show(0, 0);

			// Start a prompt debounce
			const textarea = parent.querySelector("[data-prompt-textarea]") as HTMLTextAreaElement;
			textarea.value = "pending prompt";
			textarea.dispatchEvent(new Event("input", { bubbles: true }));

			// Start a drag session
			const { opacitySlider: opSlider2 } = toolbar as any; // eslint-disable-line @typescript-eslint/no-explicit-any
			const rangeInput = (opSlider2.container as HTMLElement)?.querySelector("input[type='range']") as HTMLInputElement;
			rangeInput.dispatchEvent(new Event("pointerdown", { bubbles: true }));

			// Dispose mid-drag, mid-debounce
			toolbar.dispose();

			jest.advanceTimersByTime(500);
			expect(mockEdit.updateClip).toHaveBeenCalledTimes(1);
			expect(mockEdit.updateClip).toHaveBeenCalledWith(
				0,
				0,
				expect.objectContaining({ asset: expect.objectContaining({ prompt: "pending prompt" }) })
			);

			jest.useRealTimers();
		});

		it("nulls out composite components on dispose", () => {
			const mockEdit = createMockEditSession();
			const { toolbar } = mountToolbar(mockEdit);

			toolbar.dispose();

			const disposed = toolbar as any; // eslint-disable-line @typescript-eslint/no-explicit-any
			expect(disposed.opacitySlider).toBeNull();
			expect(disposed.transitionPanel).toBeNull();
			expect(disposed.effectPanel).toBeNull();
			expect(disposed.promptTextarea).toBeNull();
		});
	});
});
