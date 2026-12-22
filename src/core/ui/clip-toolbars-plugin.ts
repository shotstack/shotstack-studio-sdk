import { runLogged } from "@core/actions";
import type { AreaDecoration, AreaItem, AreaTool, AreaView } from "@core/areas";
import { lockReason } from "@core/edit-actions";
import { EditEvent } from "@core/events/edit-events";
import type { PluginContext, StudioPlugin } from "@core/plugins";

import { BaseToolbar, iconButton } from "./base-toolbar";
import { followLayout } from "./canvas-chrome";
import { clipAt, selectedClip } from "./clip-reads";
import { ClipToolbar } from "./clip-toolbar";
import { blurWithin, isEditable } from "./layout-tier";
import { ModeToolbar } from "./mode-toolbar";
import { BARS, modesFor, TOOL_AREAS, toolItems, ToolViews } from "./tool-views";

type View = Omit<AreaView, "id">;
type BarArea = "modes" | `toolbar.${string}`;
type Place = { trackIndex: number; clipIndex: number };

function modeButton({ id, label, icon }: AreaTool): HTMLElement {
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

/** The fields under each root, which can be a field itself where a plugin's toolbar mounts its labels straight into the container */
const fieldsIn = (roots: readonly Element[]): HTMLElement[] =>
	roots.flatMap(root => [root, ...root.querySelectorAll("[data-path]")]).filter((node): node is HTMLElement => node.matches("[data-path]"));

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
	private fieldRoots: readonly Element[] = [];
	/** Plugins' decorations on each of our fields, by the item that made them */
	private readonly decorations = new Map<HTMLElement, Map<AreaDecoration, { view: View; slot: HTMLElement }>>();
	/** What unlocks each field we locked */
	private readonly unlocks: Array<() => void> = [];
	private currentAssetType: string | null = null;
	private currentTrackIndex = -1;
	private currentClipIndex = -1;
	/** The clip those are of. Others can be selected with it, and come and go. */
	private shownFor: string | undefined;
	/** Views that mounted when first shown, each with the area that brought it and the nodes it put in the container */
	private readonly pluginViews = new Map<View, { area: BarArea; nodes: Element[] }>();

	constructor(private readonly context: PluginContext) {
		this.views = new ToolViews(() => TOOL_AREAS.flatMap(area => context.unstable_areas.items<AreaTool>(area, { every: true })));
	}

	install(): void {
		const { context } = this;
		const { unstable_areas: areas, unstable_state: state, signal } = context;
		// Ahead of our items, so on removal these stop first: a redraw as the items leave would hide a bar whose typed text is still to apply
		context.on(EditEvent.ClipSelected, this.onClipSelected);
		context.on(EditEvent.SelectionCleared, this.onSelectionCleared);
		context.on(EditEvent.EditChanged, () => {
			const place = selectedClip(context);
			// A load or a generation can give the clip an asset of another type, and so another toolbar. A new selection waits for its own event.
			if (place && state.get().selection.at(-1) === this.shownFor && this.typeAt(place) !== this.currentAssetType) {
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

		toolItems(context).forEach(tool => areas.add("properties.tools", { ...tool, ...this.decorated(tool) }));
		areas.add("canvas", {
			id: "bars",
			mount: root => this.mount(root),
			show: () => this.start(),
			hide: () => this.leave(),
			dispose: () => this.dispose()
		});
		// After our items, so nothing draws again
		signal.addEventListener("abort", () => {
			this.unlockFields();
			this.decorations.forEach(made => this.undecorate(made));
		});
	}

	private mount(root: HTMLElement): void {
		this.toolbars = new Map(
			BARS.flatMap(([types, Bar]) => {
				const toolbar = new Bar(this.context);
				toolbar.mount(root);
				return types.map((type): [string, BaseToolbar] => [type, toolbar]);
			})
		);
		this.clipToolbar = new ClipToolbar(this.context);
		this.clipToolbar.mount(root);
		this.modeToolbar = new ModeToolbar(this.context);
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

	/** Applies text typed in ours and still waiting for a pause, so what shows next has it. A plugin's bar applies its own as its field loses the focus. */
	private applyTyped(): void {
		this.toolbars.forEach(bar => attempt(() => bar.flushTextEdit()));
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
		let { mode } = this.context.unstable_state.get().picked;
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
		this.shownFor = this.context.unstable_state.get().selection.at(-1);
		if (!moved) return;
		this.unlockFields();
		this.shownBars.forEach(bar => (bar instanceof BaseToolbar ? bar.moveTo(trackIndex, clipIndex) : bar.show?.(trackIndex, clipIndex)));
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
				this.unlockFields();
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
			this.context.unstable_areas.on(area => area === "layout" && !isEditable(document.activeElement) && sync()),
			() => this.toolbarRoot?.removeAttribute("data-ss-toolbars")
		];
	}

	/** Whether the layout docks the panel where the bars show, or the reverse */
	private get turned(): boolean {
		return !!this.context.unstable_getLayout().properties !== this.hosted;
	}

	/** Takes up the layout as it stands. Returns whether the bars and the panel trade places. */
	private takeLayout(): boolean {
		const { turned } = this;
		const { toolbars, properties } = this.context.unstable_getLayout();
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
		if (!this.held || this.context.unstable_state.get().selection.at(-1) === this.shownFor) return;
		this.hideAllToolbars();
		this.blurBars();
		this.takeLayout();
	}

	private readonly onAreaChanged = (area: string): void => {
		const holdsTools = area === "properties.tools" || area === "modes" || area === "sections";
		// As with a pick, a change that comes with the selection waits for that selection's event
		const waits = holdsTools && this.context.unstable_state.get().selection.at(-1) !== this.shownFor;
		if (holdsTools && !waits) this.follow();
		if (area === "modes" && !waits) this.syncModes();
		if (holdsTools) this.views.keep();
		this.pluginViews.forEach(({ area: from, nodes }, view) => {
			if (from !== area || this.context.unstable_areas.items<AreaView>(from, { every: true }).some(item => item === view)) return;
			blurWithin(...nodes);
			view.dispose();
			this.pluginViews.delete(view);
			this.shownBars = this.shownBars.filter(bar => bar !== view);
		});
		if (waits) return;
		if (holdsTools || area === "fields" || area === "toolbar.clip" || area === `toolbar.${this.currentAssetType}`) this.updateToolbarVisibility();
	};

	/** The asset type's toolbars: ours, as the plugins leave it */
	private toolbarViews(type: string): View[] {
		const ours = type === "clip" ? this.clipToolbar : this.toolbars.get(type);
		const items = this.context.unstable_areas.items<AreaView>(`toolbar.${type}`, { own: ours ? [{ id: type }] : [] });
		return items.flatMap(item => ("mount" in item ? item : (ours ?? [])));
	}

	/** A view other than ours mounts when first shown, and again once another plugin has mounted it elsewhere */
	private mountView(view: View, area: BarArea): void {
		const root = this.toolbarRoot;
		if (view instanceof BaseToolbar || !root) return;
		const before = new Set(root.children);
		view.mount(root);
		const nodes = [...root.children].filter(node => !before.has(node));
		if (!nodes.length) {
			if (this.pluginViews.has(view)) return;
			// A toolbar registered for several types mounts once, for the first of them to show
			nodes.push(...([...this.pluginViews].find(([{ mount }]) => mount === view.mount)?.[1].nodes ?? []));
		}
		this.pluginViews.set(view, { area, nodes });
		// A mode switch it brought shows the modes as the others do
		this.syncModes();
	}

	private hideAllToolbars(): void {
		this.unlockFields();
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
		const { unstable_areas: areas } = this.context;
		const show = (toolbar: View): void => {
			toolbar.show?.(this.currentTrackIndex, this.currentClipIndex);
			this.shownBars.push(toolbar);
		};
		const showAll = (bars: View[], area: BarArea): void =>
			bars.forEach(bar => {
				this.mountView(bar, area);
				show(bar);
			});
		if (mode === "clip") showAll(this.toolbarViews("clip"), "toolbar.clip");
		const type = this.currentAssetType ?? "";
		const bars = type ? this.toolbarViews(type) : [];
		if (mode === "asset") showAll(bars, `toolbar.${type}`);
		const sections = mode === "asset" ? areas.items<AreaTool>("sections", { type }) : [];
		const views = new Map<View, HTMLElement>();
		bars.forEach(bar => {
			const menus = bar.setSections?.(sections) ?? [];
			// A plugin's toolbar can return fewer
			sections.forEach((section, at) => menus[at] && views.set(section, menus[at]));
		});
		const picked = modes.find(({ id }) => id === mode);
		const modeView = picked && "mount" in picked ? picked : null;
		if (modeView && !modeView.setSections && this.modeToolbar?.view) {
			show(this.modeToolbar);
			views.set(modeView, this.modeToolbar.view);
		} else if (this.toolbarRoot) {
			// A toolbar carries the mode switch itself
			if (modeView) showAll([modeView], "modes");
			// Without the panel our tools are our toolbar's sections, so `items` holds only the ones plugins add, which show beside it
			for (const tool of areas.items<AreaTool>("properties.tools", { type })) views.set(tool, this.toolbarRoot);
		}
		const roots = this.shownBars.flatMap(bar => (bar instanceof BaseToolbar ? (bar.getContainer() ?? []) : (this.pluginViews.get(bar)?.nodes ?? [])));
		this.views.show(views, this.currentTrackIndex, this.currentClipIndex);
		this.fieldRoots = roots;
		this.decorateFields(roots);
		this.lockFields();
	}

	/** Whether a field is still in one of our bars, or in a plugin's that is where we mounted it. Another plugin can have mounted that somewhere else since. */
	private holds(field: Element): boolean {
		const ours = [...this.toolbars.values(), this.clipToolbar, this.modeToolbar].map(bar => bar?.getContainer());
		const brought = [...this.pluginViews.values()].flatMap(({ nodes }) => nodes).filter(node => node.parentElement === this.toolbarRoot);
		return field.isConnected && [...this.ownContainers.values(), ...ours, ...brought].some(root => root?.contains(field));
	}

	/** A field is a `[data-path]` label and the control after it, which stays locked while `clip.set` refuses its path */
	private lockFields(): void {
		if ([...this.decorations.keys()].some(field => !this.holds(field))) this.decorateFields(this.fieldRoots);
		const clipId = this.context.unstable_getClipId(this.currentTrackIndex, this.currentClipIndex);
		const reasons = fieldsIn(this.fieldRoots)
			.filter(field => clipId && this.holds(field))
			.map(field => [field, lockReason(this.context.unstable_actions, clipId!, field.dataset["path"] ?? "")] as const);
		this.unlockFields();
		reasons.forEach(([field, reason]) => reason !== null && this.lock(field, reason));
	}

	/** Puts back the title and `inert` each locked field had, ahead of a bar's `show`, which can set both for the next clip */
	private unlockFields(): void {
		this.unlocks.splice(0).forEach(unlock => unlock());
	}

	private lock(field: HTMLElement, reason: string): void {
		const control = field.nextElementSibling;
		const title = field.getAttribute("title");
		const inert = !!control?.hasAttribute("inert");
		field.setAttribute("title", reason);
		field.setAttribute("data-ss-locked", "");
		control?.setAttribute("inert", "");
		this.unlocks.push(() => {
			field.removeAttribute("data-ss-locked");
			control?.toggleAttribute("inert", inert);
			// One its toolbar wrote meanwhile stays
			if (field.getAttribute("title") !== reason) return;
			if (title === null) field.removeAttribute("title");
			else field.setAttribute("title", title);
		});
	}

	/** Takes a field's decorations off it, but for those wanted */
	private undecorate(made: Map<AreaDecoration, { view: View; slot: HTMLElement }>, wanted: readonly AreaDecoration[] = []): void {
		made.forEach(({ view, slot }, item) => {
			if (wanted.includes(item)) return;
			// The blur can redraw the bars, which come back here for the same field
			made.delete(item);
			blurWithin(slot);
			view.dispose();
			slot.remove();
		});
	}

	/** Decorates the fields under `roots` for the selected clip, hides the rest, and takes off decorations that left */
	private decorateFields(roots: readonly Element[]): void {
		const items = this.context.unstable_areas.items<AreaDecoration>("fields");
		const fields = fieldsIn(roots).filter(field => this.holds(field));
		new Set([...this.decorations.keys(), ...fields]).forEach(field => {
			const path = field.dataset["path"] ?? "";
			const wanted = this.holds(field) ? items.filter(item => !item.paths || item.paths.includes(path)) : [];
			const made = this.decorations.get(field) ?? new Map<AreaDecoration, { view: View; slot: HTMLElement }>();
			this.undecorate(made, wanted);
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

	private modes(): Array<AreaItem | AreaTool> {
		return modesFor(this.context, this.currentAssetType ?? "");
	}

	/** The mode shown. A pick the clip can't show falls back to its first mode and is kept, so a clip that has it opens on it again. */
	private effectiveMode(modes = this.modes()): string {
		const ids = modes.map(({ id }) => id);
		const { mode } = this.context.unstable_state.get().picked;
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
				const button = buttons.find(btn => btn.dataset["mode"] === item.id) ?? ("mount" in item && !item.setSections ? modeButton(item) : null);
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
		this.context.unstable_areas.showing("modes", this.hasVisibleToolbar() ? mode : null);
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
		this.context.unstable_areas.showing("modes", null);
	};
}

/** The selected clip's toolbars on the canvas, with their modes, and the same controls as tools for a properties panel */
export function clipToolbars(): StudioPlugin {
	return {
		name: "clip-toolbars",
		setup: context => new ClipToolbars(context).install()
	};
}
