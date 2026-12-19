import { BaseToolbar, MODE_TOGGLE } from "./base-toolbar";

/** Holds a plugin mode's view under our mode switch, so switching back stays in reach. */
export class ModeToolbar extends BaseToolbar {
	view: HTMLElement | null = null;

	override mount(parent: HTMLElement): void {
		this.container = document.createElement("div");
		this.container.className = "ss-mode-toolbar";
		this.container.innerHTML = `${MODE_TOGGLE}<div class="ss-toolbar-mode-divider"></div><div class="ss-mode-toolbar-view"></div>`;
		this.view = this.container.querySelector(".ss-mode-toolbar-view");
		parent.insertBefore(this.container, parent.firstChild);
		this.enableDrag();
		this.appendDeleteButton();
	}

	protected override syncState(): void {}

	protected override getPopupList(): (HTMLElement | null)[] {
		return [];
	}
}
