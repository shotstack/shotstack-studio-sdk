export type LayoutTier = "compact" | "touch-wide" | "desktop";

/** With a coarse primary pointer, a container narrower than this, or a viewport shorter than COMPACT_HEIGHT, is compact */
const COMPACT_WIDTH = 640;
const COMPACT_HEIGHT = 480;

const isShort = (): boolean => document.documentElement.clientHeight < COMPACT_HEIGHT;
// Only text entry raises an on-screen keyboard; a radio, slider or colour well keeps focus after a tap and raises none
const TEXT_ENTRY = new Set(["text", "search", "email", "url", "tel", "password", "number"]);
export const isEditable = (target: EventTarget | null): boolean =>
	(target instanceof HTMLInputElement && TEXT_ENTRY.has(target.type)) ||
	target instanceof HTMLTextAreaElement ||
	(target instanceof HTMLElement && target.isContentEditable);

// The canvas fills the root's content box, so a border-box measure would feed the root's padding and border back into the next fit
export const contentSize = (root: Element): { width: number; height: number } => {
	const { width, height } = root.getBoundingClientRect();
	const style = getComputedStyle(root);
	const inset = (...sides: string[]): number => sides.reduce((sum, side) => sum + (parseFloat(style.getPropertyValue(side)) || 0), 0);
	return {
		width: width - inset("padding-left", "padding-right", "border-left-width", "border-right-width"),
		height: height - inset("padding-top", "padding-bottom", "border-top-width", "border-bottom-width")
	};
};

/** Keeps a component's `data-ss-tier` in step with its own container and the primary pointer */
export class LayoutTierObserver {
	private current: LayoutTier;
	private short = isShort();
	private readonly listeners = new Set<(tier: LayoutTier) => void>();
	private readonly coarsePointer = window.matchMedia("(pointer: coarse)");
	private readonly resizeObserver: ResizeObserver;

	constructor(
		private readonly root: HTMLElement,
		private readonly container: HTMLElement
	) {
		this.current = this.measure();
		this.root.dataset["ssTier"] = this.current;
		this.coarsePointer.addEventListener("change", this.update);
		// A rotation can change the viewport's height without resizing the container
		window.addEventListener("resize", this.update);
		document.addEventListener("focusout", this.leaveField);
		this.resizeObserver = new ResizeObserver(this.update);
		this.resizeObserver.observe(container);
	}

	public get tier(): LayoutTier {
		return this.current;
	}

	public subscribe(listener: (tier: LayoutTier) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	public dispose(): void {
		this.resizeObserver.disconnect();
		this.coarsePointer.removeEventListener("change", this.update);
		window.removeEventListener("resize", this.update);
		document.removeEventListener("focusout", this.leaveField);
		delete this.root.dataset["ssTier"];
	}

	private readonly update = (): void => this.refresh(document.activeElement);

	// Focus moving to another field is still typing, and a window blur leaves the field active with no relatedTarget
	private readonly leaveField = (e: FocusEvent): void => this.refresh(e.relatedTarget ?? document.activeElement);

	private refresh(focused: EventTarget | null): void {
		// A browser's keyboard shrinks only the visual viewport, but some WebViews shrink the layout one, so typing holds the verdict
		if (!isEditable(focused)) this.short = isShort();
		const tier = this.measure();
		if (tier === this.current) return;
		this.current = tier;
		this.root.dataset["ssTier"] = tier;
		this.listeners.forEach(listener => listener(tier));
	}

	private measure(): LayoutTier {
		if (!this.coarsePointer.matches) return "desktop";
		return this.short || this.container.getBoundingClientRect().width < COMPACT_WIDTH ? "compact" : "touch-wide";
	}
}
