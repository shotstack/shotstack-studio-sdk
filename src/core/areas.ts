import { type Placement, type PluginLayouts, type Rows, placement, rows } from "./layouts";
import { Listeners } from "./listeners";
import type { LayoutTier } from "./ui/layout-tier";
import type { ButtonClickPayload } from "./ui/ui-controller";

export type ButtonArea = "canvas.assets" | "canvas.buttons" | "timeline.actions" | "timeline.menu";
/** `toolbar.clip`, or named by asset type, as `toolbar.text`. `timeline` holds the timeline, ours by default. `canvas` holds what sits over the stage: ours are `canvas-settings:settings`, `canvas-zoom:zoom`, `asset-buttons:assets`, `clip-toolbars:bars`, `properties-panel:panel` and `panel-dock:dock`. `timeline.header` holds what sits above the ruler: ours is `transport:bar`. `timeline.transport` shows in the element a header view marks for it. That or `timeline.bottom` holds our `action-bar:bar`. */
export type ViewArea =
	| `toolbar.${string}`
	| "timeline"
	| "timeline.header"
	| "timeline.transport"
	| "timeline.bottom"
	| "timeline.footer"
	| "canvas"
	| "canvas.strip"
	| "properties.settings";
/** `modes` holds the switch on the selected clip's toolbar. While a mode is picked, its view shows in place of our toolbar. `sections` holds buttons on that toolbar whose menus hold their views, and `canvas.settings` those on the canvas toolbar. Where the layout docks a properties panel, modes and sections are among its tools, the modes first. */
export type ToolArea = "properties.tools" | "modes" | "sections" | "canvas.settings";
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

/** Mounts itself in the container it is given: a toolbar's and a `canvas` view's on the canvas, the timeline's in its place. */
export interface AreaView extends AreaItem {
	mount(container: HTMLElement): void;
	/** Shows it for the selected clip, and again at its new place as that clip moves */
	show?(trackIndex: number, clipIndex: number): void;
	hide?(): void;
	/** Runs when the view leaves its area, or the UI is disposed. A view that comes back is mounted again. */
	dispose(): void;
	/** For a toolbar with a mode switch of its own. Returns a menu for each of the `sections` that apply to its clip, in order, for their views to show in. */
	setSections?(sections: readonly AreaTool[]): HTMLElement[];
}

/** An item of a `ToolArea`: a labelled button with a view. In `properties.tools`, ours show wherever the layout docks that panel. Where none docks, the view of an added tool shows on the canvas beside our toolbar. */
export interface AreaTool extends AreaView {
	label: string;
	/** SVG markup */
	icon: string;
	/** The asset types of the clips it applies to. Left out, it applies to every clip. */
	types?: readonly string[];
	/** Asset types it never applies to, whatever its `types` */
	except?: readonly string[];
	/** True only where the layout docks a properties panel, false only where none docks. Left out, either. */
	docked?: boolean;
}

/** A plugin's panel, as `items("panels")` reads it */
export interface AreaPanel extends AreaView {
	title: string;
}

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
	view: Omit<AreaView, keyof AreaItem> & {
		/** The view as the plugin whose signal this is mounts it */
		heldBy?(signal: AbortSignal): Omit<AreaView, keyof AreaItem>;
	};
}

/** @internal */
export type ToolItem = ViewItem & Pick<AreaTool, "label" | "icon" | "types" | "docked" | "except">;

/** @internal What our own toolbars give beyond `setSections`: fields to decorate, and text that waits for a pause in typing */
export interface ToolbarView {
	/** Takes the area's own items, which a plugin's toolbar gets as copies */
	setSections(sections: readonly AreaItem[]): HTMLElement[];
	/** Holds its fields and its mode switch */
	getContainer?(): HTMLElement | null;
	/** Its clip has a new place, and what is typed for it stays */
	moveTo?(trackIndex: number, clipIndex: number): void;
	/** Applies text still waiting. Throws where the edit refuses it. */
	flushTextEdit?(): void;
}

/** @internal */
export const isToolbar = <View extends object>(view: View): view is View & ToolbarView => "setSections" in view && view.setSections !== undefined;

/** Bound to the view, as a spread drops what a class instance inherits */
const bound = <View extends object, Name extends keyof View>(view: View, names: readonly Name[]): Pick<View, Name> => {
	const calls = names.map(name => [name, (view[name] as (() => unknown) | undefined)?.bind(view)]);
	return Object.fromEntries(calls);
};

/** @internal */
export const viewCalls = (view: ViewItem["view"]): ViewItem["view"] => bound(view, ["mount", "show", "hide", "dispose", "setSections"]);

/** @internal What one of our toolbars gives beyond a view's calls */
export const toolbarCalls = (view: object): Partial<ToolbarView> => (isToolbar(view) ? bound(view, ["getContainer", "moveTo", "flushTextEdit"]) : {});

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
export const isViewArea = (area: string): area is ViewArea =>
	area.startsWith("toolbar.") ||
	[
		"timeline",
		"timeline.header",
		"timeline.transport",
		"timeline.bottom",
		"timeline.footer",
		"canvas",
		"canvas.strip",
		"properties.settings"
	].includes(area);

/** @internal */
export type AreaChange =
	| { kind: "add"; item: AreaItem; before?: string }
	| { kind: "remove"; id: string }
	| { kind: "move"; id: string; before?: string }
	| { kind: "replace"; item: AreaItem };

const target = (change: AreaChange): string => ("item" in change ? change.item.id : change.id);

interface Entry {
	readonly owner: string;
	readonly area: string;
	readonly change: AreaChange;
	/** Where it sorts: its owner's rank for a plugin's item, or a change made while that plugin sets up, else its own `seq`. One that takes out an item its owner brought sorts with that item. */
	readonly at: number;
	readonly seq: number;
}

/** @internal An item sits on `tier` and applies to `type`. A null tier or no type keeps it. */
export const appliesTo = ({ tiers, types, except }: Partial<ToolItem>, tier?: LayoutTier | null, type?: string): boolean =>
	(!tier || !tiers || tiers.includes(tier)) && (type === undefined || ((!types || types.includes(type)) && !except?.includes(type)));

/** @internal A clip's place, never its player: a player leads back to the whole edit. */
export const clickPayload = (position: number, clip: { trackIndex: number; clipIndex: number } | null): ButtonClickPayload => ({
	position,
	selectedClip: clip && { trackIndex: clip.trackIndex, clipIndex: clip.clipIndex }
});

/** @internal The UI and our plugins, in the order `UIController.create()` and then a timeline install them */
export const OUR_OWNERS: readonly string[] = [
	"ui",
	"merge-fields",
	"keyframe-markers",
	"generation",
	"selection-handles",
	"asset-buttons",
	"canvas-settings",
	"canvas-zoom",
	"clip-toolbars",
	"properties-panel",
	"panel-dock",
	"transport",
	"action-bar",
	"clip-menu"
];

/** @internal Each area starts from its host's own items and takes the plugins' changes in the order they were made, except a plugin's items and what it changes as it sets up, which take its rank, so removing a plugin drops only its own. */
export class Areas extends Listeners<string> {
	private readonly entries = new Set<Entry>();
	private seq = 0;
	/** The `seq` of an owner's first change, kept when it leaves so what it sets up on return sorts where it did before. Ours sort before every other plugin's, so a kit installed first still changes them. */
	private readonly ranks = new Map(OUR_OWNERS.map((owner, at) => [owner, at - OUR_OWNERS.length]));
	private readonly layouts: PluginLayouts[] = [];

	change(owner: string, area: string, change: AreaChange, ranked = false): () => void {
		const { seq } = this;
		this.seq += 1;
		if (!this.ranks.has(owner)) this.ranks.set(owner, seq);
		// An item its own plugin takes out goes where it came in, so what others anchor on it lands in one place, whenever it goes
		const brought = [...this.entries].filter(
			other =>
				change.kind === "remove" && other.owner === owner && other.area === area && "item" in other.change && other.change.item.id === change.id
		);
		const entry = { owner, area, change, seq, at: ranked ? (this.ranks.get(owner) ?? seq) : (brought.at(-1)?.at ?? seq) };
		// An item a plugin adds again starts over, so what it did to the last one can't reach it. "ui" is every UI on the edit, each with items of its own.
		if (change.kind === "add" && owner !== "ui") {
			const old = [...this.entries].filter(other => other.owner === owner && other.area === area && target(other.change) === change.item.id);
			const removed = old.some(({ change: { kind } }) => kind === "remove");
			old.filter(({ change: { kind } }) => removed || kind !== "add").forEach(other => this.entries.delete(other));
		}
		this.entries.add(entry);
		if (change.kind === "replace") {
			const replaced = this.ordered(area).filter(({ change: other }) => other.kind === "replace" && other.item.id === change.item.id);
			const shown = replaced[replaced.length - 1];
			const hidden = replaced.reverse().find(other => other.owner !== shown?.owner);
			// Our own replacements are part of what a plugin replaces
			if (shown && hidden && !OUR_OWNERS.includes(hidden.owner))
				console.warn(`Plugin "${shown.owner}" replaces "${change.item.id}" in ${area}, which plugin "${hidden.owner}" replaced`);
		}
		this.emit(area);
		return () => {
			if (this.entries.delete(entry)) this.emit(area);
		};
	}

	/** Every item the plugins' changes bring to the area, on any tier, shown or not */
	brought<Item extends AreaItem = AreaItem>(area: string): Item[] {
		return this.ordered(area).flatMap(entry => ("item" in entry.change ? [entry.change.item as Item] : []));
	}

	/** A change naming an item not yet added by then does nothing. One adding an item on another tier, or for another clip type, is passed over, so a replacement leaves ours there. */
	items<Item extends AreaItem = AreaItem>(area: string, own: readonly AreaItem[], tier?: LayoutTier | null, type?: string): Item[] {
		const list = [...own];
		const find = (id: string | undefined): number => list.findIndex(item => item.id === id);
		const insert = (item: AreaItem, before?: string): void => {
			const at = find(before);
			list.splice(at < 0 ? list.length : at, 0, item);
		};
		const docks = this.layout(tier ?? "desktop").properties !== null;
		const applies = ({ change }: Entry): boolean =>
			!("item" in change) || (appliesTo(change.item, tier, type) && ((change.item as ToolItem).docked ?? docks) === docks);
		for (const { change } of this.ordered(area).filter(applies)) {
			const at = find(target(change));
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

	rows(tier: LayoutTier): Rows {
		return rows(this.layouts, tier);
	}

	private ordered(area: string): Entry[] {
		return [...this.entries].filter(entry => entry.area === area).sort((x, y) => x.at - y.at || x.seq - y.seq);
	}
}
