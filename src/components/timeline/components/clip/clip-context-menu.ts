import { type AreaButton, type AreaItem, clickPayload } from "@core/areas";
import type { Edit } from "@core/edit-session";
import { TOOLBAR_ICONS } from "@core/ui/base-toolbar";

interface OpenState {
	menu: HTMLElement;
	trackIndex: number;
	clipIndex: number;
}

export type ClipMenu = Pick<ClipContextMenu, "showAt" | "dispose">;

/**
 * Right-click context menu for timeline clips.
 */
export class ClipContextMenu {
	private open: OpenState | null = null;
	private readonly handleContextMenu: (e: MouseEvent) => void;
	private readonly handleDocumentPointerDown: (e: PointerEvent) => void;
	private readonly handleKeyDown: (e: KeyboardEvent) => void;
	private readonly handleScroll: () => void;
	private readonly handleResize: () => void;

	constructor(
		private readonly edit: Edit,
		private readonly tracksContainer: HTMLElement
	) {
		this.handleContextMenu = this.onContextMenu.bind(this);
		this.handleDocumentPointerDown = this.onDocumentPointerDown.bind(this);
		this.handleKeyDown = this.onKeyDown.bind(this);
		this.handleScroll = () => this.hide();
		this.handleResize = () => this.hide();
	}

	mount(): void {
		this.tracksContainer.addEventListener("contextmenu", this.handleContextMenu);
	}

	dispose(): void {
		this.tracksContainer.removeEventListener("contextmenu", this.handleContextMenu);
		this.hide();
	}

	/**
	 * Open the menu programmatically near the given screen coordinates.
	 */
	showAt(clientX: number, clientY: number, trackIndex: number, clipIndex: number): void {
		if (this.open && this.open.trackIndex === trackIndex && this.open.clipIndex === clipIndex) {
			this.hide();
			return;
		}
		this.show(clientX, clientY, trackIndex, clipIndex);
	}

	private onContextMenu(e: MouseEvent): void {
		// Android fires contextmenu on a touch long-press, mid-gesture. A pen's barrel button is a right-click.
		if ((e as Partial<PointerEvent>).pointerType === "touch") {
			e.preventDefault();
			return;
		}

		const target = e.target as HTMLElement;
		const clipEl = target.closest<HTMLElement>(".ss-clip");
		if (!clipEl) return;

		const trackIndexAttr = clipEl.dataset["trackIndex"];
		const clipIndexAttr = clipEl.dataset["clipIndex"];
		if (trackIndexAttr === undefined || clipIndexAttr === undefined) return;

		e.preventDefault();
		this.show(e.clientX, e.clientY, parseInt(trackIndexAttr, 10), parseInt(clipIndexAttr, 10));
	}

	private show(clientX: number, clientY: number, trackIndex: number, clipIndex: number): void {
		this.hide();

		const clipId = this.edit.getClipId(trackIndex, clipIndex);
		const deleting = { clipId };
		// Read once: playback keeps moving while the menu is open, and the split must land where its state was checked
		const splitTime = this.edit.playbackTime;
		const splitting = { clipId, time: splitTime };
		const reason = (action: string, payload: object) => this.edit.actions.can(action, payload) ?? null;

		const menu = document.createElement("div");
		menu.className = "ss-clip-context-menu";
		menu.setAttribute("role", "menu");

		const item = (action: string, label: string, svg: string, refusal: string | null, run: () => Promise<unknown>): HTMLButtonElement => {
			const button = document.createElement("button");
			button.type = "button";
			button.className = "ss-clip-context-menu-item";
			button.setAttribute("role", "menuitem");
			button.dataset["action"] = action;
			button.disabled = refusal !== null;
			if (refusal) button.title = refusal;
			button.innerHTML = svg;
			button.querySelector("svg")?.classList.add("ss-clip-context-menu-icon");
			const name = document.createElement("span");
			name.className = "ss-clip-context-menu-label";
			name.textContent = label;
			button.append(name);
			button.addEventListener("click", () => {
				this.hide();
				run().catch(err => {
					console.warn(`[shotstack-studio:clip-context-menu] ${action}Clip failed`, err);
				});
			});
			return button;
		};

		const icon = (paths: string): string =>
			`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
		const deleteBtn = item("delete", "Delete", icon(TOOLBAR_ICONS.trash), reason("clip.delete", deleting), () =>
			this.edit.actions.run("clip.delete", deleting)
		);
		deleteBtn.classList.add("ss-clip-context-menu-item--danger");
		deleteBtn.insertAdjacentHTML("beforeend", '<span class="ss-clip-context-menu-shortcut">Del</span>');

		const own = new Map<AreaItem, HTMLButtonElement>([
			[
				{ id: "split" },
				item("split", "Split", icon(TOOLBAR_ICONS.scissors), reason("clip.split", splitting), () => this.edit.actions.run("clip.split", splitting))
			],
			[{ id: "delete" }, deleteBtn]
		]);
		const items = this.edit.areas.items<AreaButton>("timeline.menu", [...own.keys()], this.edit.editorState.get().tier);
		const payload = clickPayload(splitTime, { trackIndex, clipIndex });
		menu.append(...items.map(entry => own.get(entry) ?? item(entry.id, entry.label, entry.icon, null, async () => entry.onClick(payload))));
		document.body.appendChild(menu);
		this.open = { menu, trackIndex, clipIndex };

		this.positionWithinViewport(clientX, clientY);

		document.addEventListener("pointerdown", this.handleDocumentPointerDown);
		document.addEventListener("keydown", this.handleKeyDown);
		this.tracksContainer.addEventListener("scroll", this.handleScroll, true);
		window.addEventListener("resize", this.handleResize);
	}

	private hide(): void {
		if (!this.open) return;
		this.open.menu.remove();
		this.open = null;
		document.removeEventListener("pointerdown", this.handleDocumentPointerDown);
		document.removeEventListener("keydown", this.handleKeyDown);
		this.tracksContainer.removeEventListener("scroll", this.handleScroll, true);
		window.removeEventListener("resize", this.handleResize);
	}

	private onDocumentPointerDown(e: PointerEvent): void {
		if (!this.open) return;
		if (!this.open.menu.contains(e.target as Node)) {
			this.hide();
		}
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (e.key === "Escape") {
			e.preventDefault();
			this.hide();
		}
	}

	/**
	 * Place the menu near the cursor, clamped to the viewport so it never
	 * spills off-screen near the right or bottom edge.
	 */
	private positionWithinViewport(clientX: number, clientY: number): void {
		if (!this.open) return;
		const { menu } = this.open;
		menu.style.left = "0px";
		menu.style.top = "0px";
		menu.style.visibility = "hidden";

		const { offsetWidth, offsetHeight } = menu;
		const margin = 4;
		const maxX = window.innerWidth - offsetWidth - margin;
		const maxY = window.innerHeight - offsetHeight - margin;
		const x = Math.max(margin, Math.min(clientX, maxX));
		const y = Math.max(margin, Math.min(clientY, maxY));

		menu.style.left = `${x}px`;
		menu.style.top = `${y}px`;
		menu.style.visibility = "";
	}
}
