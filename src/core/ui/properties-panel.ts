import { MODE_TOGGLE } from "./base-toolbar";

export interface PropertiesLayout {
	position: "bottom" | "side";
	persistent: boolean;
}

/** Selected-clip properties on touch screens. One element in the canvas root whatever the layout, so a layout change never moves a focused field. */
export class PropertiesPanel {
	readonly element = document.createElement("div");
	readonly body = document.createElement("div");
	readonly launcher = document.createElement("div");
	private readonly header = document.createElement("div");
	private readonly title = document.createElement("span");
	private readonly done = document.createElement("button");
	private readonly modeToggle: HTMLElement;
	private readonly openButton: HTMLButtonElement;
	private root: HTMLElement | null = null;
	private persistent = false;

	/** `onDock` hears whether the panel is showing docked to the side, which takes room from the stage. */
	constructor(private readonly onDock: (docked: boolean) => void) {
		this.element.className = "ss-properties";
		this.element.setAttribute("role", "region");
		this.element.tabIndex = -1;
		this.element.hidden = true;

		this.header.className = "ss-properties-header";
		this.title.className = "ss-properties-title";
		this.done.type = "button";
		this.done.className = "ss-properties-done";
		this.done.textContent = "Done";
		this.done.addEventListener("click", () => this.close());
		this.header.append(this.title, this.done);
		this.body.className = "ss-properties-body";
		this.element.append(this.header, this.body);

		this.launcher.className = "ss-properties-launcher";
		this.launcher.hidden = true;
		this.launcher.innerHTML = `${MODE_TOGGLE}<button type="button" class="ss-properties-open" aria-expanded="false">Properties</button>`;
		this.modeToggle = this.launcher.querySelector(".ss-toolbar-mode-toggle")!;
		this.openButton = this.launcher.querySelector(".ss-properties-open")!;
		this.openButton.addEventListener("click", () => (this.isOpen ? this.close() : this.open()));
	}

	get isOpen(): boolean {
		return !this.element.hidden;
	}

	mount(root: HTMLElement): void {
		this.root = root;
	}

	setLayout(layout: PropertiesLayout | null): void {
		if (!layout) {
			this.close();
			this.element.remove();
			this.launcher.remove();
			return;
		}
		this.persistent = layout.persistent;
		this.element.dataset["position"] = layout.position;
		// A persistent pane always shows, so it has no launcher and nothing to close
		const tabsHost = layout.persistent ? this.header : this.launcher;
		if (this.modeToggle.parentElement !== tabsHost) tabsHost.prepend(this.modeToggle);
		this.done.hidden = layout.persistent;
		if (!this.element.isConnected) this.root?.append(this.element);
		if (layout.persistent) this.launcher.remove();
		else if (!this.launcher.isConnected) this.root?.append(this.launcher);
		this.syncDock();
	}

	/** Whether a selected clip's active content is hosted here. Without any a sheet closes; a persistent pane always shows, titled in place of its tabs. */
	setHosted(hosted: boolean): void {
		this.launcher.hidden = !hosted;
		// The tabs switch the selection's content, so they show only with it
		this.modeToggle.hidden = !hosted;
		this.title.hidden = this.persistent && hosted;
		if (this.persistent) this.open();
		else if (!hosted) this.close();
	}

	open(): void {
		if (this.isOpen || !this.element.isConnected) return;
		this.element.hidden = false;
		this.openButton.setAttribute("aria-expanded", "true");
		document.addEventListener("keydown", this.onKeyDown);
		// The region, not a field, so a phone raises no keyboard. A persistent pane opens by itself, not from a tap, so focus stays put.
		if (!this.persistent) this.element.focus({ preventScroll: true });
		this.syncDock();
	}

	close(): void {
		if (!this.isOpen) return;
		const hadFocus = this.element.contains(document.activeElement);
		this.element.hidden = true;
		this.openButton.setAttribute("aria-expanded", "false");
		document.removeEventListener("keydown", this.onKeyDown);
		if (hadFocus) this.openButton.focus({ preventScroll: true });
		this.syncDock();
	}

	setTitle(title: string): void {
		this.title.textContent = title;
		this.element.setAttribute("aria-label", title);
	}

	dispose(): void {
		this.setLayout(null);
		this.root = null;
	}

	private syncDock(): void {
		this.onDock(this.isOpen && this.element.dataset["position"] === "side");
	}

	// A field takes Esc to revert what was typed, and that Esc must not close the sheet too
	private readonly onKeyDown = (e: KeyboardEvent): void => {
		if (e.key === "Escape" && !e.defaultPrevented && !this.persistent) this.close();
	};
}
