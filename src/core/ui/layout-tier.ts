export type LayoutTier = "compact" | "touch-wide" | "desktop";

/** A view or a plugin can change what shows each time it is laid out, which lays it out again. Past this many times it never settles. */
export const MAX_PASSES = 100;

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

/** Blurs what has the focus inside any of the nodes. A field removed with the focus sends no focusout in every browser, and a held layout waits for one. */
export const blurWithin = (...nodes: (Node | null | undefined)[]): void => {
	const field = document.activeElement;
	if (field instanceof HTMLElement && nodes.some(node => node?.contains(field))) field.blur();
};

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

/** Keeps a component's `data-ss-tier` in step with its own container and the primary pointer, and tells subscribers of a turn too */
export class LayoutTierObserver {
	private current: LayoutTier;
	private short = isShort();
	private readonly listeners = new Set<(tier: LayoutTier) => void>();
	private readonly coarsePointer = window.matchMedia("(pointer: coarse)");
	// Read as the viewport resizes, which a turn always does
	private readonly landscape = window.matchMedia("(orientation: landscape)");
	private wide = this.landscape.matches;
	private width: number;
	private readonly resizeObserver: ResizeObserver;

	constructor(
		private readonly root: HTMLElement,
		private readonly container: HTMLElement
	) {
		this.current = this.measure();
		this.width = container.getBoundingClientRect().width;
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

	public get orientation(): "portrait" | "landscape" {
		return this.wide ? "landscape" : "portrait";
	}

	public subscribe(listener: (tier: LayoutTier) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** `unmark` is false where another observer marks the root too */
	public dispose(unmark = true): void {
		this.resizeObserver.disconnect();
		this.coarsePointer.removeEventListener("change", this.update);
		window.removeEventListener("resize", this.update);
		document.removeEventListener("focusout", this.leaveField);
		if (unmark) delete this.root.dataset["ssTier"];
	}

	private readonly update = (): void => this.refresh(document.activeElement);

	// Focus moving to another field is still typing, and a window blur leaves the field active with no relatedTarget
	private readonly leaveField = (e: FocusEvent): void => this.refresh(e.relatedTarget ?? document.activeElement);

	private refresh(focused: EventTarget | null): void {
		const typing = isEditable(focused);
		const { width } = this.container.getBoundingClientRect();
		// A browser's keyboard shrinks only the visual viewport, but some WebViews shrink the layout one, so typing holds the short verdict.
		// That keyboard can also turn a portrait phone landscape, so typing holds the orientation too, until a turn or a fold changes the width.
		if (!typing) this.short = isShort();
		const wide = typing && width === this.width ? this.wide : this.landscape.matches;
		this.width = width;
		const tier = this.measure();
		if (tier === this.current && wide === this.wide) return;
		this.current = tier;
		this.wide = wide;
		this.root.dataset["ssTier"] = tier;
		this.listeners.forEach(listener => listener(tier));
	}

	private measure(): LayoutTier {
		if (!this.coarsePointer.matches) return "desktop";
		return this.short || this.container.getBoundingClientRect().width < COMPACT_WIDTH ? "compact" : "touch-wide";
	}
}
