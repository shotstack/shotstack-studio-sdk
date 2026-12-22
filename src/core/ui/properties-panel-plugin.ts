import type { AreaItem, AreaTool, AreaView, PanelItem, ViewItem } from "@core/areas";
import type { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import { type StudioPlugin, viewOf } from "@core/plugins";
import { promptProperty } from "@core/shared/ai-asset-utils";
import { same } from "@core/transactions";

import { followLayout } from "./canvas-chrome";
import { clipAt, selectedClip } from "./clip-reads";
import { blurWithin, isEditable } from "./layout-tier";
import { dockRoom, placed, PropertiesPanel, type PropertiesLayout } from "./properties-panel";
import { ownModes, PROMPT_TOOL, ToolViews } from "./tool-views";

interface Row {
	/** Plugins' modes with a view, then the tools and the sections */
	tools: AreaTool[];
	modes: AreaItem[];
}

/** The selected clip's tools as the areas hold them, in a panel where the layout docks one. With no clip a docked pane shows `properties.settings`. */
export function propertiesPanel(edit: Edit): StudioPlugin {
	return {
		name: "properties-panel",
		setup: context => {
			const { unstable_areas: areas, unstable_actions: actions, signal } = context;
			const views = new ToolViews(edit.areas);
			// Plugins' settings views, each in a wrapper of ours at the top of the panel
			const settings = new Map<ViewItem["view"], HTMLElement>();
			let root: HTMLElement | null = null;
			let room: ReturnType<typeof dockRoom> | null = null;
			// One panel for as long as the piece is installed, as `canvas` puts back the elements it took out
			const panel = new PropertiesPanel(
				edit,
				context,
				side => room?.dock(side),
				tool => actions.run("properties.tool", { tool })
			);
			let layout: PropertiesLayout | null = null;
			let width = 0;
			let stops: (() => void)[] | null = null;
			// The selection the panel shows
			let shownFor: readonly string[] = [];
			let tapEcho: AbortController | null = null;
			const info = selectedClip(context);
			let selected = info && { trackIndex: info.trackIndex, clipIndex: info.clipIndex };

			const asset = () => (selected ? clipAt(context, selected.trackIndex, selected.clipIndex)?.asset : undefined);
			const row = (): Row => {
				if (!selected) return { tools: [], modes: [] };
				const type = asset()?.type ?? "";
				const modes = areas.items("modes", { own: ownModes(edit.areas, edit.editorState.get().tier, type), type });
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
				const { heldTool, picked } = edit.editorState.get();
				return [heldTool, picked.tool].find(tool => tool !== null && ids.includes(tool)) ?? defaultTool(shown);
			};

			const mountSetting = (view: ViewItem["view"], body: HTMLElement): HTMLElement => {
				const wrapper = document.createElement("div");
				wrapper.className = "ss-plugin-tool";
				wrapper.hidden = true;
				body.prepend(wrapper);
				settings.set(view, wrapper);
				view.mount(wrapper);
				return wrapper;
			};
			/** Each view mounts once the panel docks, at the top of its body in the area's order, and shows while the open panel has no tools */
			const syncSettings = (shown: boolean): void => {
				const wanted = areas.items<AreaView>("properties.settings").flatMap(item => viewOf(item) ?? []);
				settings.forEach((wrapper, view) => {
					if (wanted.includes(view)) return;
					view.dispose();
					wrapper.remove();
					settings.delete(view);
				});
				if (layout) {
					const { body } = panel;
					const wrappers = wanted.map(view => settings.get(view) ?? mountSetting(view, body));
					// Moved only when out of order, so a field in one keeps the focus
					if (wrappers.some((wrapper, at) => body.children[at] !== wrapper)) body.prepend(...wrappers);
				}
				const on = panel.isOpen && shown;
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
				panel.tools.toggleAttribute("data-generating", !!clipId && edit.getClipGenerationState(clipId)?.status === "generating");
			};
			/** The current tool's view shows in the panel. Where none docks, `tool` is null. */
			const draw = (): void => {
				shownFor = edit.editorState.get().selection;
				const shown = layout ? row() : { tools: [], modes: [] };
				const tool = layout && currentTool(shown);
				if (layout) {
					panel.setHosted(shown.tools.length > 0);
					panel.setTools(shown.tools, tool);
				}
				edit.editorState.set({ tool });
				syncSettings(shown.tools.length === 0);
				const current = shown.tools.find(({ id }) => id === tool);
				const view = current && viewOf(current);
				views.show(new Map(view ? [[view, panel.body]] : []), selected?.trackIndex ?? -1, selected?.clipIndex ?? -1);
				syncGenerating();
			};

			/** The panel docks or goes only while no field holds the focus, which either would hide, so while held it only follows the layout */
			const sync = (held = false): void => {
				if (!stops || !root) return;
				const { properties } = context.unstable_getLayout();
				const { tier, orientation } = edit.editorState.get();
				const next = properties && placed(properties, tier ?? "desktop", orientation);
				width = root.getBoundingClientRect().width;
				if (held && !!next !== !!layout) return;
				panel.setLayout(next);
				layout = next;
				draw();
			};
			// A turn or a fold changes the width, and docking moves no node, so typing goes on
			const held = (): void => {
				if (root && root.getBoundingClientRect().width !== width) sync(true);
			};
			/** Where the layout starts or stops docking the pane, a field in focus holds it out or open while the clip stays selected, wherever it moves */
			const render = (moved = false): void => {
				if (!stops) return;
				const turned = !layout !== !context.unstable_getLayout().properties;
				const holds = isEditable(document.activeElement) && same(edit.editorState.get().selection, shownFor);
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
				const { selection } = edit.editorState.get();
				if (!same(selection, shownFor)) return;
				const clipId = selection.at(-1);
				select((clipId && edit.getClipPositionById(clipId)) || selected);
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
				actions.run("properties.tool", { tool: defaultTool(row()), selection: true });
				panel.open();
				swallowTapEcho();
			};
			// Set up ahead of any bar, and a text bar built for the tap still hears it, as listeners are a live set
			const internal = edit.getInternalEvents();
			internal.on(InternalEvent.CanvasClipDoubleClicked, onDoubleTap);
			signal.addEventListener("abort", () => internal.off(InternalEvent.CanvasClipDoubleClicked, onDoubleTap));

			context.on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => select({ trackIndex, clipIndex }));
			context.on(EditEvent.SelectionCleared, () => select(null));
			for (const name of [EditEvent.ClipGenerationStarted, EditEvent.ClipGenerationCompleted, EditEvent.ClipGenerationFailed] as const) {
				context.on(name, syncGenerating);
			}
			let was = edit.editorState.get();
			context.unstable_state.on(state => {
				const before = was;
				was = state;
				// One panel shows at a time, and a docked pane comes back as a plugin's panel closes
				if (state.panel !== before.panel && edit.areas.items<PanelItem>("panels", []).some(({ id }) => id === state.panel)) panel.close();
				else if (state.panel !== before.panel && before.panel && before.panel !== "properties") render();
				const picked = state.picked.mode !== before.picked.mode || state.picked.tool !== before.picked.tool || state.heldTool !== before.heldTool;
				if (picked) follow();
			});
			areas.on(area => {
				if (area === "properties.tools" || area === "modes" || area === "sections") {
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
					followLayout(edit, () => sync(), held),
					areas.on(area => area === "layout" && (isEditable(document.activeElement) ? held() : sync()))
				);
			};
			const stop = (): void => {
				stops?.forEach(off => off());
				stops = null;
				tapEcho?.abort();
				panel.unmount();
				layout = null;
				edit.editorState.set({ tool: null });
				syncSettings(false);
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
