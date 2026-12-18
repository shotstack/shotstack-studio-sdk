import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import { Edit } from "@core/edit-session";

export class Controls {
	private edit: Edit;
	private pendingPaste: Promise<void> | null = null;
	private disposed = false;
	private removePaste: (() => void) | null = null;

	constructor(edit: Edit) {
		this.edit = edit;
	}

	public async load(): Promise<void> {
		this.disposed = false;
		this.removePaste?.();
		// A paste gives up if this Controls is disposed while it reads the clipboard
		this.removePaste = this.edit.actions.add("clip.paste", { run: () => this.handlePaste() });
		document.addEventListener("keydown", this.handleKeyDown);
		document.addEventListener("keyup", this.handleKeyUp);
	}

	public dispose(): void {
		this.disposed = true;
		this.removePaste?.();
		this.removePaste = null;
		document.removeEventListener("keydown", this.handleKeyDown);
		document.removeEventListener("keyup", this.handleKeyUp);
	}

	private shouldIgnoreKeyboardEvent(event: KeyboardEvent): boolean {
		const target = event.target as HTMLElement;

		if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
			return true;
		}

		if (target.isContentEditable) {
			return true;
		}

		if (target.getAttribute?.("role") === "textbox") {
			return true;
		}

		return false;
	}

	private handleKeyDown = (event: KeyboardEvent): void => {
		if (!this.shouldIgnoreKeyboardEvent(event)) this.edit.actions.handleKey(event);
	};

	private handlePaste(): void {
		if (this.pendingPaste) return;
		this.pendingPaste = this.dispatchPaste().finally(() => {
			this.pendingPaste = null;
		});
	}

	/** Resolve Ctrl/Cmd+V across all paste sources. */
	private async dispatchPaste(): Promise<void> {
		await pasteFromClipboard(this.edit, () => this.disposed);
	}

	private handleKeyUp = (event: KeyboardEvent): void => {
		if (this.shouldIgnoreKeyboardEvent(event)) {
			return;
		}

		switch (event.code) {
			case "KeyI":
				console.log(this.edit.getEdit());
				break;
			default:
				break;
		}
	};
}
