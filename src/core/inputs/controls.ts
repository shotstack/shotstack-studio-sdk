import { Edit } from "@core/edit-session";

export class Controls {
	private edit: Edit;
	private stopPastes: (() => void) | null = null;

	constructor(edit: Edit) {
		this.edit = edit;
	}

	public async load(): Promise<void> {
		this.stopPastes?.();
		const loaded = new AbortController();
		// A paste gives up if this Controls is disposed while it reads the clipboard
		const unwrap = this.edit.actions.wrap<{ signal?: AbortSignal } | void>("clip.paste", paste => ({
			...paste,
			run: payload => paste.run({ signal: payload?.signal ?? loaded.signal })
		}));
		this.stopPastes = () => {
			unwrap();
			loaded.abort();
		};
		document.addEventListener("keydown", this.handleKeyDown);
		document.addEventListener("keyup", this.handleKeyUp);
	}

	public dispose(): void {
		this.stopPastes?.();
		this.stopPastes = null;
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
