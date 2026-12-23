import { isEditable } from "@core/ui/layout-tier";

import type { ActionBarPlacement } from "./action-bar";

/** The action bar's placements, plus the canvas strip's: straight above its trigger, or beside it on the left */
export type MoreMenuPlacement = ActionBarPlacement | "above" | "left";

export interface MoreMenuItem {
	name: string;
	label: string;
	/** Stays open when chosen, for a step worth repeating */
	keepOpen?: boolean;
	/** Listed as it is, in place of a button: controls a toolbar folds into its More */
	element?: HTMLElement;
}

const MARGIN = 4;
const GAP = 8;
// Above the bar the menu also clears the room the status line takes there
const BOTTOM_GAP = GAP + 36;
// A scroll closes the menu, and iOS can scroll to a focused element
const NO_SCROLL: FocusOptions = { preventScroll: true };
// The arrow keys reach a listed element's controls too, as Tab leaves the menu
const FOCUSABLE = '[role="menuitem"], [role="group"] button, [role="group"] input, [role="group"] select, [role="group"] textarea';
// Inputs the arrow keys do nothing in. Every other input, a list and text move by them.
const KEYLESS = new Set(["button", "checkbox", "color", "file", "image", "reset", "submit"]);
const usesArrows = (target: EventTarget | null): boolean =>
	target instanceof HTMLInputElement ? !KEYLESS.has(target.type) : target instanceof HTMLSelectElement || isEditable(target);

/** The action bar's More button and the menu that opens beside it */
export class MoreMenu {
	private menu: HTMLElement | null = null;
	private placement: MoreMenuPlacement = "bottom";
	private dimmed: ReadonlySet<string> = new Set();
	private bounds: (() => DOMRect | null) | null = null;
	private width = 0;

	constructor(
		private readonly trigger: HTMLButtonElement,
		private readonly items: readonly MoreMenuItem[],
		private readonly onSelect: (name: string) => void
	) {
		trigger.setAttribute("aria-haspopup", "menu");
		trigger.setAttribute("aria-expanded", "false");
	}

	get isOpen(): boolean {
		return this.menu !== null;
	}

	get holdsFocus(): boolean {
		return !!this.menu?.contains(document.activeElement);
	}

	/** Opens without the items named in `hidden`, or closes */
	toggle(hidden: ReadonlySet<string> = new Set()): void {
		if (this.menu) this.close();
		else this.open(hidden);
	}

	/** Items named in `dimmed` look unavailable but still act when chosen, as the check behind them is made again on the tap. */
	update(dimmed: ReadonlySet<string>): void {
		this.dimmed = dimmed;
		// Its own items only, as a listed element's controls keep their own state
		this.menu?.querySelectorAll<HTMLElement>(":scope > [data-action]").forEach(item => {
			item.setAttribute("aria-disabled", String(dimmed.has(item.dataset["action"] ?? "")));
		});
	}

	setPlacement(placement: MoreMenuPlacement): void {
		if (placement === this.placement) return;
		this.placement = placement;
		this.close();
	}

	/** Holds a menu placed `above` or `left` of its trigger inside a rectangle, scrolling its list when it is longer than the room */
	setBounds(bounds: () => DOMRect | null): void {
		this.bounds = bounds;
	}

	close(restoreFocus = false): void {
		if (!this.menu) return;
		this.menu.remove();
		this.menu = null;
		document.removeEventListener("pointerdown", this.onPointerDown);
		window.removeEventListener("resize", this.onResize);
		window.removeEventListener("scroll", this.onScroll, true);
		this.trigger.setAttribute("aria-expanded", "false");
		if (restoreFocus) this.trigger.focus(NO_SCROLL);
	}

	private open(hidden: ReadonlySet<string>): void {
		const menu = document.createElement("div");
		menu.className = "ss-clip-context-menu ss-action-menu";
		menu.setAttribute("role", "menu");
		menu.append(...this.items.filter(item => !hidden.has(item.name)).map(item => this.createItem(item)));
		menu.addEventListener("keydown", this.onKeyDown);
		document.body.append(menu);
		this.menu = menu;

		this.update(this.dimmed);
		this.position();
		this.trigger.setAttribute("aria-expanded", "true");
		document.addEventListener("pointerdown", this.onPointerDown);
		this.width = window.innerWidth;
		window.addEventListener("resize", this.onResize);
		// Captured, as a scroll doesn't bubble and any scrolling container moves what the menu is anchored to
		window.addEventListener("scroll", this.onScroll, true);
		// Not a field, which would raise a touch screen's keyboard
		this.focusables()
			.find(item => !isEditable(item))
			?.focus(NO_SCROLL);
	}

	// aria-disabled, not disabled: a disabled button can't be tapped to hear why it can't act.
	private createItem({ name, label, keepOpen, element }: MoreMenuItem): HTMLElement {
		if (element) {
			const group = document.createElement("div");
			group.setAttribute("role", "group");
			if (label) group.setAttribute("aria-label", label);
			group.append(element);
			return group;
		}
		const item = document.createElement("button");
		item.type = "button";
		item.className = "ss-clip-context-menu-item";
		item.tabIndex = -1;
		item.dataset["action"] = name;
		item.setAttribute("role", "menuitem");
		item.textContent = label;
		item.addEventListener("click", () => {
			if (!keepOpen) this.close(true);
			this.onSelect(name);
		});
		return item;
	}

	private focusables(): HTMLElement[] {
		return [...(this.menu?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
	}

	/** Centred on the trigger and kept on screen: above it for `bottom` and `above`, below it for `toolbar`, beside it on the left for `left` */
	private position(): void {
		const { menu, placement } = this;
		if (!menu) return;
		const rect = this.trigger.getBoundingClientRect();
		const area = this.bounds?.();
		const [from, to] = area ? [Math.max(0, area.top), Math.min(window.innerHeight, area.bottom)] : [0, window.innerHeight];
		if (area) {
			menu.style.maxHeight = `${Math.max(0, placement === "above" ? rect.top - GAP - from - MARGIN : to - from - 2 * MARGIN)}px`;
			// The menu's padding and border count towards the cap
			menu.style.boxSizing = "border-box";
			menu.style.overflowY = "auto";
			menu.style.overscrollBehavior = "contain";
		}
		const { offsetWidth: width, offsetHeight: height } = menu;
		const inside = (at: number, size: number, lo: number, hi: number) => Math.max(lo + MARGIN, Math.min(at, hi - size - MARGIN));
		let left = rect.left + rect.width / 2 - width / 2;
		let top = rect.top - height - BOTTOM_GAP;
		if (placement === "toolbar") top = rect.bottom + GAP;
		else if (placement === "above") top = rect.top - height - GAP;
		else if (placement === "left") {
			left = rect.left - width - GAP;
			top = rect.top + rect.height / 2 - height / 2;
		}

		menu.style.left = `${inside(left, width, 0, window.innerWidth)}px`;
		menu.style.top = `${inside(top, height, from, to)}px`;
	}

	// A keyboard rising for a field in the menu changes only the height, so the menu stays and follows its trigger
	private readonly onResize = (): void => {
		if (window.innerWidth !== this.width) this.close();
		else this.position();
	};

	// The menu's own list scrolling is not the page moving out from under it
	private readonly onScroll = (event: Event): void => {
		if (!this.menu?.contains(event.target as Node)) this.close();
	};

	private readonly onPointerDown = (event: Event): void => {
		const target = event.target as Node;
		if (!this.menu?.contains(target) && !this.trigger.contains(target)) this.close();
	};

	private readonly onKeyDown = (event: KeyboardEvent): void => {
		// Tab leaves from the trigger, so the page's own order carries on from there
		if (event.key === "Tab") {
			this.close(true);
			return;
		}

		// The editor's shortcuts would otherwise move the selected clip or start playback
		event.stopPropagation();
		// A listed element's control keeps the keys it moves by
		if (usesArrows(event.target) && event.key !== "Escape") return;
		const items = this.focusables();
		const last = items.length - 1;
		const at = items.indexOf(document.activeElement as HTMLElement);
		const to: Record<string, number> = { ArrowDown: at >= last ? 0 : at + 1, ArrowUp: at <= 0 ? last : at - 1, Home: 0, End: last };

		if (event.key === "Escape") {
			event.preventDefault();
			this.close(true);
		} else if (to[event.key] !== undefined) {
			event.preventDefault();
			items[to[event.key]].focus(NO_SCROLL);
			// Focusing without scrolling leaves an item past the end of a capped list out of view
			if (this.bounds) items[to[event.key]].scrollIntoView({ block: "nearest" });
		}
	};
}
