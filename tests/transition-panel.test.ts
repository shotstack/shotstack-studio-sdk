/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import type { EditConfig } from "@schemas";
import { TransitionPanel } from "../src/core/ui/composites/TransitionPanel";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: new (jest.requireActual("@core/events/asset-load-tracker").AssetLoadTracker)()
	}))
}));

function createTestContainer(): HTMLDivElement {
	const container = document.createElement("div");
	document.body.appendChild(container);
	return container;
}

function cleanupTestContainer(container: HTMLDivElement): void {
	container.remove();
}

function simulateClick(element: Element | null): void {
	if (element) {
		element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	}
}

describe("TransitionPanel", () => {
	let panel: TransitionPanel;
	let container: HTMLDivElement;

	beforeEach(() => {
		panel = new TransitionPanel();
		container = createTestContainer();
		panel.mount(container);
	});

	afterEach(() => {
		panel.dispose();
		cleanupTestContainer(container);
	});

	describe("zoom transition speed", () => {
		it("does not emit zoomSlow or zoomFast when the speed stepper is used", () => {
			simulateClick(container.querySelector('[data-effect="zoom"]'));
			expect(panel.getClipValue()?.in).toBe("zoom");

			const increaseBtn = container.querySelector("[data-speed-increase]") as HTMLButtonElement;
			const decreaseBtn = container.querySelector("[data-speed-decrease]") as HTMLButtonElement;
			expect(increaseBtn.disabled).toBe(true);
			expect(decreaseBtn.disabled).toBe(true);

			simulateClick(increaseBtn);
			simulateClick(decreaseBtn);

			expect(panel.getClipValue()?.in).toBe("zoom");
		});

		it("still allows Slow/Fast variants for fade", () => {
			simulateClick(container.querySelector('[data-effect="fade"]'));
			expect(panel.getClipValue()?.in).toBe("fade");

			const increaseBtn = container.querySelector("[data-speed-increase]") as HTMLButtonElement;
			expect(increaseBtn.disabled).toBe(false);

			simulateClick(increaseBtn);
			expect(panel.getClipValue()?.in).toBe("fadeSlow");
		});

		it("strips invalid Slow/Fast suffixes when rebuilding zoom from clip state", () => {
			panel.setFromClip({ in: "zoomSlow" });
			expect(panel.getClipValue()?.in).toBe("zoom");
		});
	});

	describe("transition length", () => {
		const label = () => container.querySelector(".ss-transition-speed-value")?.textContent;

		it("shows a clip's own length and keeps it when the effect changes", () => {
			panel.setFromClip({ in: "fade", inLength: 0.7, out: "zoom", outLength: 1.2 });
			expect(label()).toBe("0.70s");

			simulateClick(container.querySelector('[data-effect="wipe"]'));

			expect(panel.getClipValue()).toEqual({ in: "wipeRight", inLength: 0.7, out: "zoom", outLength: 1.2 });
		});

		it("drops the length with its effect", () => {
			panel.setFromClip({ in: "fade", inLength: 0.7, out: "fade" });
			simulateClick(container.querySelector('[data-effect=""]'));

			expect(panel.getClipValue()).toEqual({ out: "fade" });
		});

		it.each([
			["increase", "fade"],
			["decrease", "fadeFast"]
		])("steps from a length to the next named speed on %s", (button, name) => {
			panel.setFromClip({ in: "fade", inLength: 0.7 });
			simulateClick(container.querySelector(`[data-speed-${button}]`));

			expect(panel.getClipValue()).toEqual({ in: name });
		});

		it.each([
			["in", "speed-increase", { in: "fade", out: "fade", outLength: 1.2 }],
			["in", "speed-decrease", { in: "fadeFast", out: "fade", outLength: 1.2 }],
			["out", "speed-increase", { in: "fade", inLength: 0.7, out: "fadeSlow" }],
			["out", "speed-decrease", { in: "fade", inLength: 0.7, out: "fade" }],
			["in", 'effect=""', { out: "fade", outLength: 1.2 }],
			["out", 'effect=""', { in: "fade", inLength: 0.7 }]
		])("takes what the %s tab clears off the clip on %s, and undo restores it", async (tab, button, expected) => {
			const transition = { in: "fade", inLength: 0.7, out: "fade", outLength: 1.2 };
			const edit = new Edit({
				timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 4, transition }] }] },
				output: { size: { width: 1280, height: 720 }, format: "mp4" }
			} as EditConfig);
			await edit.load();
			const saved = () => edit.getEdit().timeline.tracks[0].clips[0].transition;
			panel.setFromClip(transition);
			simulateClick(container.querySelector(`[data-tab="${tab}"]`));
			simulateClick(container.querySelector(`[data-${button}]`));

			await edit.updateClip(0, 0, { transition: panel.getClipValue() } as Parameters<Edit["updateClip"]>[2]);
			expect(saved()).toEqual(expected);

			await edit.undo();
			expect(saved()).toEqual(transition);
			edit.dispose();
		});
	});
});
