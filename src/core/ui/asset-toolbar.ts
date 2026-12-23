import { injectShotstackStyles } from "@styles/inject";

import { makeToolbarDraggable, type ToolbarDragHandle, type ToolbarDragState } from "./toolbar-drag";
import type { ToolbarButtonConfig } from "./ui-controller";

/** The buttons the toolbar lists, and where their clicks go */
export interface ButtonSource {
	getButtons(): ToolbarButtonConfig[];
	onButtonsChanged(listener: () => void): () => void;
	emitButtonClick(id: string): void;
}

export class AssetToolbar {
	private container: HTMLDivElement | null = null;
	private buttonsContainer: HTMLDivElement | null = null;
	private buttons: ButtonSource;
	private unsubscribe: (() => void) | null = null;
	private dragResult: ToolbarDragHandle | null = null;

	constructor(buttons: ButtonSource) {
		this.buttons = buttons;
		injectShotstackStyles();
	}

	/** @internal */
	getDragState(): ToolbarDragState | null {
		return this.dragResult?.getState() ?? null;
	}

	/** @internal */
	setPosition(screenX: number, screenY: number): void {
		if (this.container) {
			this.container.style.left = `${screenX}px`;
			this.container.style.top = `${screenY}px`;
		}
	}

	mount(parent: HTMLElement, options?: { onDragReset?: () => void }): void {
		this.container?.remove();

		this.container = document.createElement("div");
		this.container.className = "ss-asset-toolbar";

		// Create a dedicated wrapper for buttons so render() doesn't destroy the drag handle
		this.buttonsContainer = document.createElement("div");
		this.buttonsContainer.className = "ss-asset-toolbar-buttons";
		this.container.appendChild(this.buttonsContainer);

		this.render();

		parent.appendChild(this.container);

		// Wire up drag (handle prepended automatically)
		if (options?.onDragReset) {
			this.dragResult = makeToolbarDraggable({
				container: this.container,
				onReset: options.onDragReset
			});
		}

		this.unsubscribe = this.buttons.onButtonsChanged(() => this.render());
	}

	private render(): void {
		if (!this.container || !this.buttonsContainer) return;

		const buttons = this.buttons.getButtons();

		// Hide toolbar if no buttons registered
		this.container.style.display = buttons.length === 0 ? "none" : "flex";

		this.buttonsContainer.innerHTML = buttons
			.map(
				btn => `
			${btn.dividerBefore ? '<div class="ss-asset-toolbar-divider"></div>' : ""}
			<button class="ss-asset-toolbar-btn">
				${btn.icon}
			</button>
		`
			)
			.join("");
		// The icon is markup, and the id and tooltip are text
		this.buttonsContainer.querySelectorAll<HTMLElement>(":scope > button").forEach((button, i) => {
			Object.assign(button.dataset, { buttonId: buttons[i].id, tooltip: buttons[i].tooltip });
		});

		this.setupEventListeners();
	}

	private setupEventListeners(): void {
		this.buttonsContainer?.querySelectorAll("[data-button-id]").forEach(btn => {
			btn.addEventListener("click", () => {
				const id = (btn as HTMLElement).dataset["buttonId"];
				if (id) {
					this.buttons.emitButtonClick(id);
				}
			});
		});
	}

	dispose(): void {
		this.dragResult?.dispose();
		this.dragResult = null;
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.container?.remove();
		this.container = null;
		this.buttonsContainer = null;
	}
}
