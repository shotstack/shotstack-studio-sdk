import { type Placement, type PluginLayouts, placement } from "./layouts";
import type { LayoutTier } from "./ui/layout-tier";
import type { ButtonClickPayload } from "./ui/ui-controller";

export type ButtonArea = "canvas.assets" | "timeline.actions" | "timeline.menu";
/** `toolbar.clip`, or named by asset type, as `toolbar.text`. `timeline` holds the timeline, ours by default. */
export type ViewArea = `toolbar.${string}` | "timeline";
export type ToolArea = "properties.tools";
export type ModeArea = "modes";
export type SectionArea = "sections" | "canvas.settings";
export type FieldArea = "fields";
export type CompletionArea = "completions";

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

/** Mounts itself in the container it is given: a toolbar's on the canvas, the timeline's in its place. */
export interface AreaView extends AreaItem {
	mount(container: HTMLElement): void;
	/** Shows it for the selected clip */
	show?(trackIndex: number, clipIndex: number): void;
	hide?(): void;
	/** Runs when the view leaves its area, or the UI is disposed. A view that comes back is mounted again. */
	dispose(): void;
}

/** A tool in the properties panel. On desktop, where that panel never shows, an added tool's view shows on the canvas beside our toolbar. */
export interface AreaTool extends AreaView {
	label: string;
	/** SVG markup */
	icon: string;
	/** The asset types of the clips it applies to. Left out, it applies to every clip. */
	types?: readonly string[];
}

/** A mode in the switch on the selected clip's toolbar. While picked, its view shows in place of our toolbar. On a touch screen it leads the properties panel's tools. */
export type AreaMode = AreaTool;

/** A button whose menu holds its view. On a touch screen, one in `sections` is a properties panel tool instead. */
export type AreaSection = AreaTool;

/** A label or a menu on each of our fields whose property path it lists */
export interface AreaDecoration extends AreaItem {
	/** As `opacity` or `asset.font.color`. Left out, every field. */
	paths?: readonly string[];
	/** A view for one field, mounted after its label */
	decorate(path: string): Omit<AreaView, "id">;
}

/** Suggestions while typing a rich-text clip's text */
export interface AreaCompletion extends AreaItem {
	/** Tried on the text before the caret, so it ends in `$`. Its first group is the query. */
	trigger: RegExp;
	/** Each suggestion's `text` takes the place of what `trigger` matched */
	suggest(query: string): ReadonlyArray<{ text: string; detail?: string }>;
}

/** @internal */
export interface ViewItem extends AreaItem {
	view: Omit<AreaView, keyof AreaItem>;
}

/** @internal */
export type ToolItem = ViewItem & Pick<AreaTool, "label" | "icon" | "types">;

/** @internal */
export interface DecorationItem extends AreaItem {
	paths?: readonly string[];
	decorate(path: string): ViewItem["view"] | null;
}

/** @internal A plugin panel's item in the `panels` area */
export interface PanelItem extends ViewItem {
	title: string;
}

/** @internal */
export const isViewArea = (area: string): area is ViewArea => area.startsWith("toolbar.") || area === "timeline";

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
	private readonly layouts: PluginLayouts[] = [];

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

	/** Every item the plugins' changes bring to the area, on any tier, shown or not */
	brought<Item extends AreaItem = AreaItem>(area: string): Item[] {
		return this.entries.flatMap(entry => (entry.area === area && "item" in entry.change ? [entry.change.item as Item] : []));
	}

	/** A change naming an item not yet added by then does nothing. One adding an item on another tier, or for another clip type, is passed over, so a replacement leaves ours there. */
	items<Item extends AreaItem = AreaItem>(area: string, own: readonly AreaItem[], tier?: LayoutTier | null, type?: string): Item[] {
		const list = [...own];
		const find = (id: string | undefined): number => list.findIndex(item => item.id === id);
		const insert = (item: AreaItem, before?: string): void => {
			const at = find(before);
			list.splice(at < 0 ? list.length : at, 0, item);
		};
		const applies = ({ change }: Entry): boolean => {
			if (!("item" in change)) return true;
			const { tiers, types } = change.item as Partial<ToolItem>;
			return (!tier || !tiers || tiers.includes(tier)) && (type === undefined || !types || types.includes(type));
		};
		for (const { change } of this.entries.filter(entry => entry.area === area && applies(entry))) {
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

	/** Heard as a change to `layout`, so removing a plugin drops only its own */
	setLayout(layouts: PluginLayouts): () => void {
		// A copy, so a plugin passing another's object removes its own entry
		const entry = { ...layouts };
		this.layouts.push(entry);
		this.emit("layout");
		return () => {
			this.layouts.splice(this.layouts.indexOf(entry), 1);
			this.emit("layout");
		};
	}

	layout(tier: LayoutTier): Placement {
		return placement(this.layouts, tier);
	}

	on(listener: (area: string) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(area: string): void {
		this.listeners.forEach(listener => listener(area));
	}
}
