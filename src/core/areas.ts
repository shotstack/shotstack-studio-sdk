import type { LayoutTier } from "./ui/layout-tier";
import type { ButtonClickPayload } from "./ui/ui-controller";

export type ButtonArea = "canvas.assets" | "timeline.actions" | "timeline.menu";

export interface AreaItem {
	id: string;
	/** Left out, the item shows on every tier. */
	tiers?: readonly LayoutTier[];
}

export interface AreaButton extends AreaItem {
	label: string;
	/** SVG markup */
	icon: string;
	onClick(payload: ButtonClickPayload): void;
}

/** @internal */
export type AreaChange =
	| { kind: "add"; item: AreaItem; before?: string }
	| { kind: "remove"; id: string }
	| { kind: "move"; id: string; before?: string }
	| { kind: "replace"; item: AreaItem };

interface Entry {
	readonly owner: string;
	readonly area: string;
	readonly change: AreaChange;
}

/** @internal A clip's place, never its player: a player leads back to the whole edit. */
export const clickPayload = (position: number, clip: { trackIndex: number; clipIndex: number } | null): ButtonClickPayload => ({
	position,
	selectedClip: clip && { trackIndex: clip.trackIndex, clipIndex: clip.clipIndex }
});

/** @internal Each area starts from its host's own items and takes the plugins' changes in the order they were made, so removing a plugin drops only its own. */
export class Areas {
	private readonly entries: Entry[] = [];
	private readonly listeners = new Set<(area: string) => void>();

	change(owner: string, area: string, change: AreaChange): () => void {
		if (change.kind === "replace") {
			const earlier = this.entries.find(
				entry => entry.area === area && entry.owner !== owner && entry.change.kind === "replace" && entry.change.item.id === change.item.id
			);
			if (earlier) console.warn(`Plugin "${owner}" replaces "${change.item.id}" in ${area}, which plugin "${earlier.owner}" replaced`);
		}
		const entry = { owner, area, change };
		this.entries.push(entry);
		this.emit(area);
		return () => {
			this.entries.splice(this.entries.indexOf(entry), 1);
			this.emit(area);
		};
	}

	/** A change naming an item not yet added by then does nothing. One adding an item on another tier is passed over, so a replacement leaves ours there. */
	items<Item extends AreaItem = AreaItem>(area: string, own: readonly AreaItem[], tier?: LayoutTier | null): Item[] {
		const list = [...own];
		const find = (id: string | undefined): number => list.findIndex(item => item.id === id);
		const insert = (item: AreaItem, before?: string): void => {
			const at = find(before);
			list.splice(at < 0 ? list.length : at, 0, item);
		};
		const onTier = ({ change }: Entry): boolean => !("item" in change) || !tier || !change.item.tiers || change.item.tiers.includes(tier);
		for (const { change } of this.entries.filter(entry => entry.area === area && onTier(entry))) {
			const at = find("item" in change ? change.item.id : change.id);
			if (change.kind === "add" && at < 0) insert(change.item, change.before);
			else if (at >= 0 && "item" in change) list[at] = change.item;
			else if (at >= 0) {
				const [item] = list.splice(at, 1);
				if (change.kind === "move" && item) insert(item, change.before);
			}
		}
		return list as Item[];
	}

	on(listener: (area: string) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(area: string): void {
		this.listeners.forEach(listener => listener(area));
	}
}
