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
	private readonly title = document.createElement("span");
	private readonly openButton: HTMLButtonElement;
	private root: HTMLElement | null = null;

	constructor() {
		this.element.className = "ss-properties";
		this.element.setAttribute("role", "region");
		this.element.tabIndex = -1;
		this.element.hidden = true;

		const header = document.createElement("div");
		header.className = "ss-properties-header";
		this.title.className = "ss-properties-title";
		const done = document.createElement("button");
		done.type = "button";
		done.className = "ss-properties-done";
		done.textContent = "Done";
		done.addEventListener("click", () => this.close());
		header.append(this.title, done);
		this.body.className = "ss-properties-body";
		this.element.append(header, this.body);

		this.launcher.className = "ss-properties-launcher";
		this.launcher.hidden = true;
		this.launcher.innerHTML = `${MODE_TOGGLE}<button type="button" class="ss-properties-open" aria-expanded="false">Properties</button>`;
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
		this.element.dataset["position"] = layout.position;
		if (!this.element.isConnected) this.root?.append(this.element);
		if (layout.persistent) this.launcher.remove();
		else if (!this.launcher.isConnected) this.root?.append(this.launcher);
	}

	open(): void {
		if (this.isOpen || !this.element.isConnected) return;
		this.element.hidden = false;
		this.openButton.setAttribute("aria-expanded", "true");
		document.addEventListener("keydown", this.onKeyDown);
		// The region, not a field, so a phone raises no keyboard
		this.element.focus({ preventScroll: true });
	}

	close(): void {
		if (!this.isOpen) return;
		const hadFocus = this.element.contains(document.activeElement);
		this.element.hidden = true;
		this.openButton.setAttribute("aria-expanded", "false");
		document.removeEventListener("keydown", this.onKeyDown);
		if (hadFocus) this.openButton.focus({ preventScroll: true });
	}

	setTitle(title: string): void {
		this.title.textContent = title;
		this.element.setAttribute("aria-label", title);
	}

	dispose(): void {
		this.setLayout(null);
		this.root = null;
	}

	// A field takes Esc to revert what was typed, and that Esc must not close the sheet too
	private readonly onKeyDown = (e: KeyboardEvent): void => {
		if (e.key === "Escape" && !e.defaultPrevented) this.close();
	};
}
