import { runLogged } from "@core/actions";
import { type AreaItem, type DecorationItem, isToolbar, type ToolbarView, type ToolItem, type ViewItem } from "@core/areas";
import { lockReason } from "@core/edit-actions";
import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginContext, StudioPlugin } from "@core/plugins";

import { type BaseToolbar, iconButton } from "./base-toolbar";
import { followLayout } from "./canvas-chrome";
import { clipAt, selectedClip } from "./clip-reads";
import { ClipToolbar } from "./clip-toolbar";
import { blurWithin, isEditable, type LayoutTier } from "./layout-tier";
import { ModeToolbar } from "./mode-toolbar";
import { BARS, ownModes, TOOL_AREAS, toolItems, ToolViews } from "./tool-views";

type View = ViewItem["view"];
type Place = { trackIndex: number; clipIndex: number };

function modeButton({ id, label, icon }: ToolItem): HTMLElement {
	const button = iconButton("ss-toolbar-mode-btn", label, icon);
	button.dataset["mode"] = id;
	button.toggleAttribute("data-plugin-mode", true);
	button.title = label;
	return button;
}

/** A plugin's bar can throw, which stops nothing that follows */
function attempt(act: () => void): void {
	try {
		act();
	} catch (error) {
		console.error("[clip-toolbars]", error);
	}
}

class ClipToolbars {
	/** Ours by clip type, from when they mount until they are disposed */
	private toolbars = new Map<string, BaseToolbar>();
	private clipToolbar: ClipToolbar | null = null;
	private modeToolbar: ModeToolbar | null = null;
	private toolbarRoot: HTMLElement | null = null;
	/** What lets go of the page, while our bars are in `canvas` */
	private stops: Array<() => void> | null = null;
	/** Plugins' tools', modes' and sections' views on the canvas */
	private readonly views: ToolViews;
	/** Where the panel mounted each of ours */
	private readonly ownContainers = new Map<View, HTMLElement>();
	/** Whether the layout the bars follow docks a properties panel, which holds the selected clip's tools in their place */
	private hosted = false;
	/** Whether a redraw was held, so the bars are behind what the areas hold */
	private behind = false;
	/** The bars showing on the canvas */
	private shownBars: View[] = [];
	/** The shown toolbars, whose fields' locks follow the edit */
	private fieldRoots: readonly HTMLElement[] = [];
	/** Plugins' decorations on each of our fields, by the item that made them */
	private readonly decorations = new Map<HTMLElement, Map<DecorationItem, { view: View; slot: HTMLElement }>>();
	private currentAssetType: string | null = null;
	private currentTrackIndex = -1;
	private currentClipIndex = -1;
	/** The clip those are of. Others can be selected with it, and come and go. */
	private shownFor: string | undefined;
	/** Views that mounted when first shown, each with the area that brought it and the nodes it put in the container */
	private readonly pluginViews = new Map<View, { area: string; nodes: Element[] }>();

	constructor(
		private readonly edit: Edit,
		private readonly context: PluginContext
	) {
		this.views = new ToolViews(() => TOOL_AREAS.flatMap(area => edit.areas.brought<ToolItem>(area).map(({ view }) => view)));
	}

	install(): void {
		const { edit, context } = this;
		const { unstable_areas: areas, signal } = context;
		// Ahead of our items, so on removal these stop first: a redraw as the items leave would hide a bar whose typed text is still to apply
		context.on(EditEvent.ClipSelected, this.onClipSelected);
		context.on(EditEvent.SelectionCleared, this.onSelectionCleared);
		context.on(EditEvent.EditChanged, () => {
			const place = selectedClip(context);
			// A load or a generation can give the clip an asset of another type, and so another toolbar. A new selection waits for its own event.
			if (place && edit.editorState.get().selection.at(-1) === this.shownFor && this.typeAt(place) !== this.currentAssetType) {
				this.place(place);
				this.redraw();
			} else this.lockFields();
		});
		// Keep the generate segment's in-flight marker current.
		for (const name of [EditEvent.ClipGenerationStarted, EditEvent.ClipGenerationCompleted, EditEvent.ClipGenerationFailed] as const) {
			context.on(name, () => this.syncModes());
		}
		areas.on(this.onAreaChanged);
		this.followPicks();

		// A clip selected before these listened sent its event already
		const selected = selectedClip(context);
		if (selected) this.onClipSelected(selected);

		toolItems(edit, context).forEach(({ view, ...tool }) => areas.add("properties.tools", { ...tool, ...this.decorated(view) }));
		areas.add("canvas", {
			id: "bars",
			mount: root => this.mount(root),
			show: () => this.start(),
			hide: () => this.leave(),
			dispose: () => this.dispose()
		});
		signal.addEventListener("abort", () => {
			this.decorations.forEach(made => made.forEach(({ view }) => view.dispose()));
			this.decorations.clear();
			edit.editorState.set({ mode: null });
		});
	}

	private mount(root: HTMLElement): void {
		this.toolbars = new Map(
			BARS.flatMap(([types, Bar]) => {
				const toolbar = new Bar(this.edit, this.context);
				toolbar.mount(root);
				return types.map((type): [string, BaseToolbar] => [type, toolbar]);
			})
		);
		this.clipToolbar = new ClipToolbar(this.edit, this.context);
		this.clipToolbar.mount(root);
		this.modeToolbar = new ModeToolbar(this.edit, this.context);
		this.modeToolbar.mount(root);
		this.toolbarRoot = root;
		this.start();
	}

	private start(): void {
		const root = this.toolbarRoot;
		if (!root || this.stops) return;
		root.addEventListener("click", this.onModeClick);
		// Backtick key shortcut for mode toggle
		document.addEventListener("keydown", this.onKeyDown);
		this.stops = [
			() => root.removeEventListener("click", this.onModeClick),
			() => document.removeEventListener("keydown", this.onKeyDown),
			...this.followLayout()
		];
		this.redraw();
	}

	private stop(): void {
		this.stops?.forEach(stop => stop());
		this.stops = null;
	}

	/** A field of ours lets go first, as its focus keeps the panel away */
	private leave(): void {
		this.blurBars();
		this.applyTyped();
		this.stop();
		this.updateToolbarVisibility();
	}

	/** Ours and plugins', whose typed text waits for a pause */
	private typedBars(): ToolbarView[] {
		return [...this.toolbars.values(), ...this.pluginViews.keys()].filter(isToolbar);
	}

	/** Applies typed text still waiting, so what shows next has it */
	private applyTyped(): void {
		this.typedBars().forEach(bar => attempt(() => bar.flushTextEdit?.()));
	}

	private blurBars(): void {
		blurWithin(
			...[...this.toolbars.values(), this.clipToolbar, this.modeToolbar].map(bar => bar?.getContainer()),
			...[...this.pluginViews.values()].flatMap(view => view.nodes),
			...(this.toolbarRoot?.querySelectorAll(":scope > .ss-plugin-tool") ?? [])
		);
	}

	/** A plugin's view can throw as it goes, which keeps none of the others */
	private dispose(): void {
		this.stop();
		// Removing a field lets go of its focus with no word to the panel, which waits for it
		this.blurBars();
		const drop = (view: View | null): void => attempt(() => view?.dispose());
		new Set([...this.toolbars.values(), this.clipToolbar, this.modeToolbar]).forEach(drop);
		this.toolbars.clear();
		this.clipToolbar = null;
		this.modeToolbar = null;
		this.toolbarRoot = null;
		[...this.pluginViews.keys()].forEach(drop);
		this.pluginViews.clear();
		this.views.dispose();
	}

	private readonly redraw = (): void => {
		this.syncModes();
		this.updateToolbarVisibility();
	};

	/** Shows each mode picked, ours or a plugin's. A pick that comes with a new selection waits for that selection's event, which has its place. */
	private followPicks(): void {
		let { mode } = this.edit.editorState.get().picked;
		this.context.unstable_state.on(({ picked, selection }) => {
			if (picked.mode === mode) return;
			({ mode } = picked);
			if (selection.at(-1) !== this.shownFor) return;
			this.follow();
			this.redraw();
		});
	}

	/** Takes up the selected clip's place where it moved. A pick or a change made on hearing of the move can come ahead of its event here. */
	private follow(): void {
		const place = selectedClip(this.context);
		if (place) this.place(place);
	}

	private typeAt({ trackIndex, clipIndex }: Place): string | null {
		return clipAt(this.context, trackIndex, clipIndex)?.asset?.type ?? null;
	}

	/** What a hold keeps showing goes along, or the text typed in it would reach the clip that takes the old place */
	private place({ trackIndex, clipIndex }: Place): void {
		const moved = this.held && (trackIndex !== this.currentTrackIndex || clipIndex !== this.currentClipIndex);
		this.currentAssetType = this.typeAt({ trackIndex, clipIndex });
		this.currentTrackIndex = trackIndex;
		this.currentClipIndex = clipIndex;
		this.shownFor = this.edit.editorState.get().selection.at(-1);
		if (!moved) return;
		this.shownBars.forEach(bar => (isToolbar(bar) && bar.moveTo ? bar.moveTo(trackIndex, clipIndex) : bar.show?.(trackIndex, clipIndex)));
		this.views.move(trackIndex, clipIndex);
	}

	/** Ours show in the panel, whose fields are decorated and locked as each shows */
	private decorated(view: View): View {
		return {
			mount: container => {
				this.ownContainers.set(view, container);
				view.mount(container);
			},
			show: (trackIndex, clipIndex) => {
				view.show?.(trackIndex, clipIndex);
				this.fieldRoots = [...this.ownContainers.values()];
				this.decorateFields(this.fieldRoots);
				this.lockFields();
			},
			hide: () => view.hide?.(),
			dispose: () => {
				this.ownContainers.delete(view);
				view.dispose();
			}
		};
	}

	/** The toolbars follow the tier, the orientation and the plugins' layouts. A field in focus holds them until focusout, so nothing comes or goes from under it. */
	private followLayout(): Array<() => void> {
		const sync = (): void => {
			if (this.turned || this.behind) {
				this.applyTyped();
				// A plugin that refuses the text can put the focus back in its field
				this.blurBars();
			}
			if (this.takeLayout() || this.behind) this.redraw();
		};
		return [
			followLayout(this.context, sync),
			this.edit.areas.on(area => area === "layout" && !isEditable(document.activeElement) && sync()),
			() => this.toolbarRoot?.removeAttribute("data-ss-toolbars")
		];
	}

	/** Whether the layout docks the panel where the bars show, or the reverse */
	private get turned(): boolean {
		return !!this.edit.areas.layout(this.layoutTier).properties !== this.hosted;
	}

	/** Takes up the layout as it stands. Returns whether the bars and the panel trade places. */
	private takeLayout(): boolean {
		const { turned } = this;
		const { toolbars, properties } = this.edit.areas.layout(this.layoutTier);
		if (toolbars === "bottom") this.toolbarRoot?.setAttribute("data-ss-toolbars", toolbars);
		else this.toolbarRoot?.removeAttribute("data-ss-toolbars");
		this.hosted = !!properties;
		return turned;
	}

	/** While a field has the focus, the bars and the panel don't trade places, so a redraw changes neither */
	private get held(): boolean {
		return !!this.stops && this.turned && isEditable(document.activeElement);
	}

	/** Another selection ends the hold. The bars drop their clip before the field blurs, so what it commits can't land on the clip that takes its place. */
	private endHold(): void {
		if (!this.held || this.edit.editorState.get().selection.at(-1) === this.shownFor) return;
		this.hideAllToolbars();
		this.blurBars();
		this.takeLayout();
	}

	private sections(): ToolItem[] {
		return this.edit.areas.items<ToolItem>("sections", [], this.layoutTier, this.currentAssetType ?? "");
	}

	/** The tier the layout follows */
	private get layoutTier(): LayoutTier {
		return this.edit.editorState.get().tier ?? "desktop";
	}

	private readonly onAreaChanged = (area: string): void => {
		const holdsTools = area === "properties.tools" || area === "modes" || area === "sections";
		// As with a pick, a change that comes with the selection waits for that selection's event
		const waits = holdsTools && this.edit.editorState.get().selection.at(-1) !== this.shownFor;
		if (holdsTools && !waits) this.follow();
		if (area === "modes" && !waits) this.syncModes();
		if (holdsTools) this.views.keep();
		this.pluginViews.forEach(({ area: from, nodes }, view) => {
			if (from !== area || this.edit.areas.brought<ViewItem>(area).some(item => item.view === view)) return;
			blurWithin(...nodes);
			view.dispose();
			this.pluginViews.delete(view);
			this.shownBars = this.shownBars.filter(bar => bar !== view);
		});
		if (waits) return;
		if (holdsTools || area === "fields" || area === "toolbar.clip" || area === `toolbar.${this.currentAssetType}`) this.updateToolbarVisibility();
	};

	/** The asset type's toolbars: ours, as the plugins leave it on the tier the panel placement follows */
	private toolbarViews(type: string): View[] {
		const ours = type === "clip" ? this.clipToolbar : this.toolbars.get(type);
		const own: ViewItem[] = ours ? [{ id: type, view: ours }] : [];
		return this.edit.areas.items<ViewItem>(`toolbar.${type}`, own, this.layoutTier).map(({ view }) => view);
	}

	/** A view other than ours mounts when first shown */
	private mountedView(view: View, area: string): View | null {
		if (this.pluginViews.has(view) || view === this.clipToolbar || [...this.toolbars.values()].some(toolbar => toolbar === view)) return view;
		const root = this.toolbarRoot;
		if (!root) return null;
		const before = new Set(root.children);
		view.mount(root);
		this.pluginViews.set(view, { area, nodes: [...root.children].filter(node => !before.has(node)) });
		// A mode switch it brought shows the modes as the others do
		this.syncModes();
		return view;
	}

	private hideAllToolbars(): void {
		new Set([...this.toolbars.values(), this.clipToolbar, this.modeToolbar]).forEach(toolbar => toolbar?.hide());
		this.pluginViews.forEach((_, view) => view.hide?.());
		this.shownBars = [];
		this.views.show(new Map(), this.currentTrackIndex, this.currentClipIndex);
	}

	/**
	 * Update toolbar visibility based on current mode and selection.
	 */
	private updateToolbarVisibility(): void {
		this.behind = this.held;
		if (this.behind) {
			this.decorateFields(this.fieldRoots);
			this.lockFields();
			// A decoration that left can have taken the field in focus with it
			this.behind = this.held;
			if (this.behind) return;
		}
		if (this.stops && this.turned) this.takeLayout();
		this.hideAllToolbars();

		// The panel shows the current tool's view in place of the toolbars, and its fields are ours to decorate and lock
		if (this.hosted || !this.stops) {
			this.fieldRoots = this.hasVisibleToolbar() ? [...this.ownContainers.values()] : [];
			this.decorateFields(this.fieldRoots);
			this.lockFields();
			return;
		}

		// No selection = nothing to show
		if (this.currentTrackIndex < 0 || this.currentClipIndex < 0) {
			this.fieldRoots = [];
			this.decorateFields([]);
			return;
		}

		const modes = this.modes();
		const mode = this.effectiveMode(modes);
		const roots: HTMLElement[] = [];
		const show = (toolbar: View | null): void => {
			toolbar?.show?.(this.currentTrackIndex, this.currentClipIndex);
			if (toolbar) this.shownBars.push(toolbar);
			const root = toolbar && isToolbar(toolbar) && toolbar.getContainer?.();
			if (root) roots.push(root);
		};
		if (mode === "clip") this.toolbarViews("clip").forEach(view => show(this.mountedView(view, "toolbar.clip")));
		const type = this.currentAssetType;
		const bars = type ? this.toolbarViews(type) : [];
		if (mode === "asset" && type) bars.forEach(view => show(this.mountedView(view, `toolbar.${type}`)));
		const sections = mode === "asset" ? this.sections() : [];
		const views = new Map<View, HTMLElement>();
		bars.forEach(bar => {
			if (!isToolbar(bar)) return;
			const menus = bar.setSections(sections);
			// A plugin's toolbar can return fewer
			sections.forEach((section, at) => menus[at] && views.set(section.view, menus[at]));
		});
		const picked = modes.find(({ id }) => id === mode);
		const modeView = picked && "view" in picked ? picked.view : null;
		if (modeView && !isToolbar(modeView) && this.modeToolbar?.view) {
			show(this.modeToolbar);
			views.set(modeView, this.modeToolbar.view);
		} else if (this.toolbarRoot) {
			// A toolbar carries the mode switch itself
			if (modeView) show(this.mountedView(modeView, "modes"));
			// Without the panel our tools are our toolbar's sections, so `items` holds only the ones plugins add, which show beside it
			const tools = this.edit.areas.items<ToolItem>("properties.tools", [], this.layoutTier, type ?? "");
			for (const tool of tools) views.set(tool.view, this.toolbarRoot);
		}
		this.views.show(views, this.currentTrackIndex, this.currentClipIndex);
		this.fieldRoots = roots;
		this.decorateFields(roots);
		this.lockFields();
	}

	/** A field is a `[data-path]` label and the control after it, which stays locked while `clip.set` refuses its path */
	private lockFields(): void {
		const clipId = this.context.unstable_getClipId(this.currentTrackIndex, this.currentClipIndex);
		this.fieldRoots.forEach(root =>
			root.querySelectorAll<HTMLElement>("[data-path]").forEach(field => {
				const reason = clipId ? lockReason(this.context.unstable_actions, clipId, field.dataset["path"] ?? "") : null;
				if (reason !== null) field.setAttribute("title", reason);
				else if (field.hasAttribute("data-ss-locked")) field.removeAttribute("title");
				field.toggleAttribute("data-ss-locked", reason !== null);
				field.nextElementSibling?.toggleAttribute("inert", reason !== null);
			})
		);
	}

	/** Decorates the fields under `roots` for the selected clip, hides the rest, and takes off decorations that left */
	private decorateFields(roots: readonly HTMLElement[]): void {
		const items = this.edit.areas.items<DecorationItem>("fields", [], this.layoutTier);
		const fields = roots.flatMap(root => [...root.querySelectorAll<HTMLElement>("[data-path]")]);
		new Set([...this.decorations.keys(), ...fields]).forEach(field => {
			const path = field.dataset["path"] ?? "";
			const wanted = field.isConnected ? items.filter(item => !item.paths || item.paths.includes(path)) : [];
			const made = this.decorations.get(field) ?? new Map<DecorationItem, { view: View; slot: HTMLElement }>();
			made.forEach(({ view, slot }, item) => {
				if (wanted.includes(item)) return;
				// The blur can redraw the bars, which come back here for the same field
				made.delete(item);
				blurWithin(slot);
				view.dispose();
				slot.remove();
			});
			const shown = fields.includes(field);
			if (shown)
				wanted
					.filter(item => !made.has(item))
					.forEach(item => {
						const view = item.decorate(path);
						if (!view) return;
						const slot = document.createElement("span");
						slot.className = "ss-field-decoration";
						field.append(slot);
						view.mount(slot);
						made.set(item, { view, slot });
					});
			const slots = wanted.flatMap(item => made.get(item)?.slot ?? []);
			const tail = [...field.children].slice(-slots.length);
			if (slots.some((slot, at) => tail[at] !== slot)) field.append(...slots);
			made.forEach(({ view }) => (shown ? view.show?.(this.currentTrackIndex, this.currentClipIndex) : view.hide?.()));
			if (made.size) this.decorations.set(field, made);
			else this.decorations.delete(field);
		});
	}

	/** The selected clip's modes: ours, as the plugins leave them, with the plugins' modes for its type */
	private modes(): Array<AreaItem | ToolItem> {
		const type = this.currentAssetType ?? "";
		return this.edit.areas.items<AreaItem | ToolItem>(
			"modes",
			ownModes(this.edit.areas.brought("modes"), this.layoutTier, type),
			this.layoutTier,
			type
		);
	}

	/** The mode shown. A pick the clip can't show falls back to its first mode and is kept, so a clip that has it opens on it again. */
	private effectiveMode(modes = this.modes()): string {
		const ids = modes.map(({ id }) => id);
		const { mode } = this.edit.editorState.get().picked;
		return ids.includes(mode) ? mode : (ids[0] ?? "asset");
	}

	/** Queries the root, which reaches the switch on a plugin's own toolbar too. Buttons follow the modes' order, so the indicator slides by index. */
	private syncModes(): void {
		const modes = this.modes();
		const generative = modes.some(({ id }) => id === "generate");
		const mode = this.effectiveMode(modes);
		const clipId = this.context.unstable_getClipId(this.currentTrackIndex, this.currentClipIndex);
		const generating = clipId ? this.context.unstable_generation.clipState(clipId)?.status === "generating" : false;
		const { held, toolbarRoot } = this;
		toolbarRoot?.querySelectorAll<HTMLElement>(".ss-toolbar-mode-toggle").forEach(toggle => {
			if (held) return;
			toggle.setAttribute("data-mode", mode);
			toggle.toggleAttribute("data-generative", generative);
			const indicator = toggle.querySelector(".ss-toolbar-mode-indicator");
			const buttons = [...toggle.querySelectorAll<HTMLElement>(".ss-toolbar-mode-btn")];
			for (const item of modes) {
				const button = buttons.find(btn => btn.dataset["mode"] === item.id) ?? ("view" in item && !isToolbar(item.view) ? modeButton(item) : null);
				if (button) toggle.insertBefore(button, indicator);
			}
			toggle.querySelectorAll<HTMLElement>(".ss-toolbar-mode-btn").forEach(btn => {
				const offered = modes.some(({ id }) => id === btn.dataset["mode"]);
				if (!offered && btn.hasAttribute("data-plugin-mode")) {
					btn.remove();
					return;
				}
				btn.toggleAttribute("hidden", !offered);
				btn.classList.toggle("active", btn.dataset["mode"] === mode);
			});
			toggle.style.setProperty("--ss-mode-index", String(modes.findIndex(({ id }) => id === mode)));
		});
		// A held switch keeps its buttons, while its clip can still start or finish generating
		toolbarRoot
			?.querySelectorAll('.ss-toolbar-mode-btn[data-mode="generate"]')
			.forEach(button => button.classList.toggle("is-generating", generating));
		this.edit.editorState.set({ mode: this.hasVisibleToolbar() ? mode : null });
	}

	/**
	 * Check if any toolbar is currently visible (clip is selected).
	 */
	private hasVisibleToolbar(): boolean {
		return this.currentTrackIndex >= 0 && this.currentClipIndex >= 0;
	}

	/**
	 * Check if an input element is focused (to avoid intercepting typing).
	 */
	private isInputFocused(): boolean {
		const el = document.activeElement;
		return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement)?.isContentEditable;
	}

	/** The backtick steps through the modes, as it switches views in other video editors. */
	private readonly onKeyDown = (e: KeyboardEvent): void => {
		const isBacktick = e.key === "`" || e.code === "Backquote";
		if (isBacktick && this.hasVisibleToolbar() && !this.isInputFocused()) {
			e.preventDefault();
			const modes = this.modes().map(({ id }) => id);
			const next = modes[(modes.indexOf(this.effectiveMode()) + 1) % modes.length];
			runLogged(this.context.unstable_actions, "toolbar.mode", { mode: next ?? "asset" });
		}
	};

	private onModeClick = (event: MouseEvent): void => {
		const btn = (event.target as Element).closest<HTMLElement>(".ss-toolbar-mode-btn");
		const mode = btn?.dataset["mode"];
		if (mode) runLogged(this.context.unstable_actions, "toolbar.mode", { mode });
	};

	private onClipSelected = (clip: { trackIndex: number; clipIndex: number }): void => {
		this.endHold();
		this.place(clip);
		this.redraw();
	};

	private onSelectionCleared = (): void => {
		this.endHold();
		// Reset selection state
		this.currentAssetType = null;
		this.currentTrackIndex = -1;
		this.currentClipIndex = -1;
		this.shownFor = undefined;

		// Hide all toolbars
		this.hideAllToolbars();
		this.edit.editorState.set({ mode: null });
	};
}

/** The selected clip's toolbars on the canvas, with their modes, and the same controls as tools for a properties panel */
export function clipToolbars(edit: Edit): StudioPlugin {
	return {
		name: "clip-toolbars",
		setup: context => new ClipToolbars(edit, context).install()
	};
}
