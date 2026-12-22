import type { AreaItem, AreaTool, AreaView } from "@core/areas";
import { EditEvent } from "@core/events/edit-events";
import type { StudioPlugin } from "@core/plugins";
import { promptProperty } from "@core/shared/ai-asset-utils";
import { same } from "@core/transactions";

import { followLayout } from "./canvas-chrome";
import { clipAt, selectedClip } from "./clip-reads";
import { blurWithin, isEditable } from "./layout-tier";
import { dockRoom, placed, PropertiesPanel, type PropertiesLayout } from "./properties-panel";
import { ownModes, PROMPT_TOOL, TOOL_AREAS, ToolViews } from "./tool-views";

interface Row {
	/** Plugins' modes with a view, then the tools and the sections */
	tools: AreaTool[];
	modes: AreaItem[];
}

/** The selected clip's tools as the areas hold them, in a panel where the layout docks one. With no clip a docked pane shows `properties.settings`. */
export function propertiesPanel(): StudioPlugin {
	return {
		name: "properties-panel",
		setup: context => {
			const { unstable_areas: areas, unstable_state: editorState } = context;
			const views = new ToolViews(() => TOOL_AREAS.flatMap(area => areas.items<AreaTool>(area, { every: true })));
			// Plugins' settings views, each in a wrapper of ours at the top of the panel
			const settings = new Map<AreaView, HTMLElement>();
			let root: HTMLElement | null = null;
			let room: ReturnType<typeof dockRoom> | null = null;
			// One panel for as long as the piece is installed, as `canvas` puts back the elements it took out
			const panel = new PropertiesPanel(context, side => room?.dock(side));
			let layout: PropertiesLayout | null = null;
			let width = 0;
			let stops: (() => void)[] | null = null;
			// The clip the panel shows, as others can be selected with it, and its type
			let shownFor: string | undefined;
			let shownType: string | undefined;
			let tapEcho: AbortController | null = null;
			const info = selectedClip(context);
			let selected = info && { trackIndex: info.trackIndex, clipIndex: info.clipIndex };

			const asset = () => (selected ? clipAt(context, selected.trackIndex, selected.clipIndex)?.asset : undefined);
			const row = (): Row => {
				if (!selected) return { tools: [], modes: [] };
				const type = asset()?.type ?? "";
				const modes = areas.items("modes", { own: ownModes(areas.items("modes", { every: true }), editorState.get().tier, type), type });
				const tools = [
					...modes.filter((mode): mode is AreaTool => "mount" in mode),
					...areas.items<AreaTool>("properties.tools", { type }),
					...areas.items<AreaTool>("sections", { type })
				];
				return { tools, modes };
			};
			const defaultTool = ({ tools, modes }: Row): string | null => {
				const ids = tools.map(({ id }) => id);
				const clip = asset();
				const prompt: unknown = clip && Reflect.get(clip, promptProperty(clip));
				if (ids[0] === PROMPT_TOOL && typeof prompt === "string" && prompt.trim()) return PROMPT_TOOL;
				const modeIds = new Set(modes.map(({ id }) => id));
				return ids.find(tool => tool !== PROMPT_TOOL && !modeIds.has(tool)) ?? null;
			};
			/** The tool picked last while the row has it, as the toolbar keeps a mode */
			const currentTool = (shown: Row): string | null => {
				const ids = shown.tools.map(({ id }) => id);
				const { heldTool, picked } = editorState.get();
				return [heldTool, picked.tool].find(tool => tool !== null && ids.includes(tool)) ?? defaultTool(shown);
			};

			const mountSetting = (view: AreaView, body: HTMLElement, before: Element | null): HTMLElement => {
				const wrapper = document.createElement("div");
				wrapper.className = "ss-plugin-tool";
				wrapper.hidden = true;
				body.insertBefore(wrapper, before);
				settings.set(view, wrapper);
				view.mount(wrapper);
				return wrapper;
			};
			/** Each view mounts once the panel docks, at the top of its body in the area's order, and shows while the open panel has no tools */
			const syncSettings = (): void => {
				const wanted = areas.items<AreaView>("properties.settings");
				settings.forEach((wrapper, view) => {
					if (wanted.includes(view)) return;
					view.dispose();
					wrapper.remove();
					settings.delete(view);
				});
				if (layout) {
					const { body } = panel;
					wanted.forEach((view, at) => {
						const before = body.children[at] ?? null;
						const wrapper = settings.get(view) ?? mountSetting(view, body, before);
						// Moved only when out of order, so a field in one keeps the focus
						if (body.children[at] !== wrapper) body.insertBefore(wrapper, before);
					});
				}
				const on = panel.isOpen && panel.tools.hidden;
				settings.forEach((wrapper, view) => {
					if (wrapper.hidden === !on) return;
					wrapper.toggleAttribute("hidden", !on);
					if (on) view.show?.(-1, -1);
					else view.hide?.();
				});
			};
			// Prompt pulses while its clip generates, as the generate tab does
			const syncGenerating = (): void => {
				const clipId = selected && context.unstable_getClipId(selected.trackIndex, selected.clipIndex);
				panel.tools.toggleAttribute("data-generating", !!clipId && context.unstable_generation.clipState(clipId)?.status === "generating");
			};
			/** The current tool's view shows in the panel. Where none docks, `tool` is null. */
			const draw = (): void => {
				shownFor = editorState.get().selection.at(-1);
				shownType = asset()?.type;
				const drawn = layout;
				const shown = layout ? row() : { tools: [], modes: [] };
				const tool = layout && currentTool(shown);
				if (layout) {
					panel.setHosted(shown.tools.length > 0);
					// Opening claims room, and what heard that has laid the panel out again or stopped it
					if (layout !== drawn) return;
					panel.setTools(shown.tools, tool);
				}
				areas.showing("properties.tools", tool);
				syncSettings();
				const current = shown.tools.find(({ id }) => id === tool);
				views.show(new Map(current && [[current, panel.body]]), selected?.trackIndex ?? -1, selected?.clipIndex ?? -1);
				syncGenerating();
			};

			/** The panel docks or goes only while no field holds the focus, which either would hide, so while held it only follows the layout */
			const sync = (held = false): void => {
				if (!stops || !root) return;
				const { properties } = context.unstable_getLayout();
				const { tier, orientation } = editorState.get();
				const next = properties && placed(properties, tier ?? "desktop", orientation);
				width = root.getBoundingClientRect().width;
				if (held && !!next !== !!layout) return;
				layout = next;
				panel.setLayout(next);
				if (layout === next) draw();
			};
			// A turn or a fold changes the width, and docking moves no node, so typing goes on
			const held = (): void => {
				if (root && root.getBoundingClientRect().width !== width) sync(true);
			};
			/** Where the layout starts or stops docking the pane, a field in focus holds it out or open while the clip stays selected, wherever it moves */
			const render = (moved = false): void => {
				if (!stops) return;
				const turned = !layout !== !context.unstable_getLayout().properties;
				const holds = isEditable(document.activeElement) && editorState.get().selection.at(-1) === shownFor;
				// One held out has nothing to show, and drawing it disposes the views that left
				if (!turned || (holds && !layout)) {
					draw();
					return;
				}
				if (holds) {
					if (moved && selected) views.move(selected.trackIndex, selected.clipIndex);
					return;
				}
				// The bars drop their clip first, so what the field commits as it blurs can't land on the clip that took its place
				views.show(new Map(), -1, -1);
				blurWithin(panel.element);
				sync();
			};

			const select = (place: typeof selected): void => {
				const moved = !same(selected, place);
				selected = place;
				render(moved);
			};
			/**
			 * Shows a pick or a change, at the place its clip has: one made on hearing of a move can come ahead of the move's event here.
			 * One that comes with a new selection waits for that selection's event, which shows the lot.
			 */
			const follow = (): void => {
				const clipId = editorState.get().selection.at(-1);
				if (clipId !== shownFor) return;
				select((clipId && context.edit.getClipPositionById(clipId)) || selected);
			};

			/** The tap's compatibility mousedown, click and dblclick follow the double tap, and would blur what it focused or press or edit what the panel now covers. */
			const swallowTapEcho = (): void => {
				tapEcho?.abort();
				const echo = new AbortController();
				tapEcho = echo;
				const options = { capture: true, signal: echo.signal };
				const swallow = (e: Event): void => {
					e.preventDefault();
					e.stopPropagation();
				};
				document.addEventListener("mousedown", e => e.preventDefault(), options);
				document.addEventListener("click", swallow, options);
				document.addEventListener(
					"dblclick",
					e => {
						swallow(e);
						echo.abort();
					},
					options
				);
				// The next gesture or keystroke is the user's own
				for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => echo.abort(), options);
			};
			/** Picks the tool before the bars hear the double tap, so a text bar finds its field showing and focuses it. */
			const onDoubleTap = (): void => {
				// Where no panel docks, the double click is the bars'
				if (!panel.element.isConnected) return;
				// An action's body runs before its first await, so the tool shows before this returns
				panel.run("properties.tool", { tool: defaultTool(row()), selection: true });
				panel.open();
				swallowTapEcho();
			};
			// Set up ahead of any bar, and a text bar built for the tap still hears it, as listeners are a live set
			context.unstable_onCanvas("clip:doubleclick", onDoubleTap);

			context.on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => select({ trackIndex, clipIndex }));
			context.on(EditEvent.SelectionCleared, () => select(null));
			// A load or a generation can give the clip an asset of another type, and so other tools
			context.on(EditEvent.EditChanged, () => asset()?.type !== shownType && follow());
			for (const name of [EditEvent.ClipGenerationStarted, EditEvent.ClipGenerationCompleted, EditEvent.ClipGenerationFailed] as const) {
				context.on(name, syncGenerating);
			}
			const isOurs = ({ id }: AreaItem): boolean => id === "properties-panel:panel";
			/** Whether `canvas` has a kit's view in place of ours, which came first */
			const stoodIn = (): boolean => areas.items("canvas").find(isOurs) !== areas.items("canvas", { every: true }).find(isOurs);
			let was = editorState.get();
			editorState.on(state => {
				const before = was;
				was = state;
				if (state.panel !== before.panel) {
					const wasOpen = panel.isOpen;
					// Unmounted, it leaves the state to the view a kit has in its place, and with none it has nothing to open
					if (state.panel !== "properties") panel.hide();
					else if (stops || !stoodIn()) panel.show();
					// It can open after the draw that asked for it, as a plugin's wrapper waits or a plugin's panel goes
					if (panel.isOpen && !wasOpen) syncSettings();
					// A docked pane comes back as a plugin's panel closes, or this one does while its layout stays
					if (!state.panel && (before.panel !== "properties" || (wasOpen && layout?.persistent))) render();
				}
				const picked = state.picked.mode !== before.picked.mode || state.picked.tool !== before.picked.tool || state.heldTool !== before.heldTool;
				if (picked) follow();
			});
			areas.on(area => {
				if (TOOL_AREAS.some(tools => tools === area)) {
					views.keep();
					follow();
				} else if (area === "properties.settings") render();
			});

			const start = (): void => {
				const stage = root;
				if (!stage || stops) return;
				room = dockRoom(context, stage, "properties");
				panel.mount(stage);
				stops = [room.stop];
				stops.push(
					followLayout(context, () => sync(), held),
					areas.on(area => area === "layout" && (isEditable(document.activeElement) ? held() : sync()))
				);
			};
			const stop = (): void => {
				stops?.forEach(off => off());
				stops = null;
				tapEcho?.abort();
				panel.unmount();
				layout = null;
				areas.showing("properties.tools", null);
				syncSettings();
				views.show(new Map(), -1, -1);
			};

			areas.add("canvas", {
				id: "panel",
				mount: container => {
					root = container;
					start();
				},
				show: start,
				hide: stop,
				dispose: () => {
					stop();
					views.dispose();
					settings.forEach((wrapper, view) => {
						view.dispose();
						wrapper.remove();
					});
					settings.clear();
					root = null;
				}
			});
		}
	};
}
