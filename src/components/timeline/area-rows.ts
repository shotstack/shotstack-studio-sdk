import type { ViewItem } from "@core/areas";
import { blurWithin } from "@core/ui/layout-tier";

/** What a header view marks the element with that holds `timeline.transport` */
export const TRANSPORT_SLOT = '[data-ss-area="timeline.transport"]';

type View = ViewItem["view"];

/** An area's views, each in an element of its own at the head of its host. One that stays keeps its nodes, as re-attaching them would drop the focus and cancel a tap in progress. */
export class AreaRows {
	private host: HTMLElement | null = null;
	private readonly rows = new Map<View, HTMLElement>();

	/** Disposes the views that leave, which without a host is all of them */
	keep(host: HTMLElement | null, views: readonly View[] = []): void {
		this.rows.forEach((row, view) => {
			if (host && views.includes(view)) return;
			this.rows.delete(view);
			blurWithin(row);
			view.dispose();
			row.remove();
		});
		this.host = host;
	}

	place(views: readonly View[]): void {
		const { host } = this;
		if (!host) return;
		let next = host.firstElementChild;
		views.forEach(view => {
			const held = this.rows.get(view);
			if (held && held === next) {
				next = held.nextElementSibling;
				return;
			}
			const row = held ?? document.createElement("div");
			host.insertBefore(row, next);
			if (held) return;
			this.rows.set(view, row);
			view.mount(row);
		});
	}
}
