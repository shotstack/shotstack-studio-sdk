/**
 * @jest-environment jsdom
 */
import { TransitionPanel } from "../src/core/ui/composites/TransitionPanel";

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
	});
});
