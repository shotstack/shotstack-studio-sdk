import { type AreaButton, clickPayload } from "@core/areas";
import type { PluginContext } from "@core/plugins";
import { TOOLBAR_ICONS } from "@core/ui/base-toolbar";

interface OpenState {
	menu: HTMLElement;
	clipId: string;
}

/** The menu for a timeline clip. One serves every timeline of the edit. */
export class ClipContextMenu {
	private open: OpenState | null = null;
	private readonly handleDocumentPointerDown: (e: PointerEvent) => void;
	private readonly handleKeyDown: (e: KeyboardEvent) => void;
	private readonly handleScroll: (e: Event) => void;
	private readonly handleResize: () => void;

	constructor(private readonly context: PluginContext) {
		this.handleDocumentPointerDown = this.onDocumentPointerDown.bind(this);
		this.handleKeyDown = this.onKeyDown.bind(this);
		// The menu's own list scrolling is not the page moving out from under it
		this.handleScroll = e => {
			if (!this.open?.menu.contains(e.target as Node)) this.hide();
		};
		this.handleResize = () => this.hide();
	}

	/** Opens at a client point, or closes when it is open for that clip */
	toggle(clipId: string, clientX: number, clientY: number): void {
		const shown = this.open?.clipId;
		this.hide();
		if (shown !== clipId) this.show(clipId, clientX, clientY);
	}

	private show(clipId: string, clientX: number, clientY: number): void {
		const { edit, unstable_actions: actions, unstable_areas: areas } = this.context;
		const deleting = { clipId };
		// Read once: playback keeps moving while the menu is open, and the split must land where its state was checked
		const splitTime = edit.playbackTime;
		const splitting = { clipId, time: splitTime };
		const reason = (action: string, payload: object) => actions.can(action, payload) ?? null;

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
			actions.run("clip.delete", deleting)
		);
		deleteBtn.classList.add("ss-clip-context-menu-item--danger");
		deleteBtn.insertAdjacentHTML("beforeend", '<span class="ss-clip-context-menu-shortcut">Del</span>');

		const splitBtn = item("split", "Split", icon(TOOLBAR_ICONS.scissors), reason("clip.split", splitting), () =>
			actions.run("clip.split", splitting)
		);
		const own = new Map([
			["split", splitBtn],
			["delete", deleteBtn]
		]);
		const items = areas.items<AreaButton>("timeline.menu", { own: [...own.keys()].map(id => ({ id })) });
		const payload = clickPayload(splitTime, edit.getClipPositionById(clipId));
		// Only a plugin's item has an onClick, one with an id of ours included
		const drawn = items.map(
			({ id, label, icon: svg, onClick }) => (!onClick && own.get(id)) || item(id, label, svg, null, async () => onClick(payload))
		);
		menu.append(...drawn);
		document.body.appendChild(menu);
		this.open = { menu, clipId };

		this.positionWithinViewport(clientX, clientY);

		document.addEventListener("pointerdown", this.handleDocumentPointerDown);
		document.addEventListener("keydown", this.handleKeyDown);
		// Captured, as a scroll doesn't bubble and any scrolling container moves the clip out from under the menu
		window.addEventListener("scroll", this.handleScroll, true);
		window.addEventListener("resize", this.handleResize);
	}

	hide(): void {
		if (!this.open) return;
		this.open.menu.remove();
		this.open = null;
		document.removeEventListener("pointerdown", this.handleDocumentPointerDown);
		document.removeEventListener("keydown", this.handleKeyDown);
		window.removeEventListener("scroll", this.handleScroll, true);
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
