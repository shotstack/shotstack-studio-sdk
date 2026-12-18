import type { PanelItem } from "@core/areas";

import { type PanelPosition, type PanelSide, dockedSide, placePanel } from "./properties-panel";

/** Plugin panels, one at a time, in the properties panel's place: docked beside the stage, or a sheet on a phone. A panel mounts the first time it opens. */
export class PanelDock {
	private readonly element = document.createElement("div");
	private readonly title = document.createElement("span");
	private readonly body = document.createElement("div");
	private readonly mounted = new Map<PanelItem["view"], HTMLElement>();
	private opener: HTMLElement | null = null;
	private docked: PanelSide | null = null;

	/** `onDock` hears whether a panel is showing docked to a side, which takes room from the stage. */
	constructor(
		private readonly onDock: (docked: boolean, side: PanelSide) => void,
		onDone: () => unknown
	) {
		this.element.className = "ss-panel";
		this.element.setAttribute("role", "region");
		this.element.tabIndex = -1;
		this.element.hidden = true;
		placePanel(this.element, "right");
		const header = document.createElement("div");
		header.className = "ss-panel-header";
		this.title.className = "ss-panel-title";
		const done = document.createElement("button");
		done.type = "button";
		done.className = "ss-panel-done";
		done.textContent = "Done";
		done.addEventListener("click", () => onDone());
		header.append(this.title, done);
		this.body.className = "ss-panel-body";
		this.element.append(header, this.body);
	}

	mount(root: HTMLElement): void {
		root.append(this.element);
	}

	setPosition(position: PanelPosition): void {
		placePanel(this.element, position);
		this.syncDock();
	}

	open({ title, view }: PanelItem): void {
		if (!this.mounted.has(view)) {
			const content = document.createElement("div");
			this.mounted.set(view, content);
			this.body.append(content);
			view.mount(content);
		}
		for (const [other, content] of this.mounted) content.hidden = other !== view;
		this.title.textContent = title;
		this.element.setAttribute("aria-label", title);
		if (this.element.hidden) {
			this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			this.element.hidden = false;
			this.element.focus({ preventScroll: true });
		}
		this.syncDock();
	}

	close(): void {
		if (this.element.hidden) return;
		const hadFocus = this.element.contains(document.activeElement);
		this.element.hidden = true;
		if (hadFocus && this.opener?.isConnected) this.opener.focus({ preventScroll: true });
		this.syncDock();
	}

	/** Disposes the panels that are gone */
	keep(views: ReadonlyArray<PanelItem["view"]>): void {
		this.mounted.forEach((content, view) => {
			if (views.includes(view)) return;
			view.dispose();
			content.remove();
			this.mounted.delete(view);
		});
	}

	dispose(): void {
		this.close();
		this.keep([]);
		this.element.remove();
	}

	private syncDock(): void {
		const docked = dockedSide(this.element);
		if (docked === this.docked) return;
		this.docked = docked;
		this.onDock(!!docked, docked ?? "right");
	}
}
