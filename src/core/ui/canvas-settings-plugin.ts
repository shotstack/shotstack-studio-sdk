import type { ToolItem, ViewItem } from "@core/areas";
import type { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";

import { canvasButtons, followLayout, holdRoom, placeBeside } from "./canvas-chrome";
import { CanvasSettings } from "./canvas-settings";
import { CanvasToolbar, type CanvasToolbarLayout } from "./canvas-toolbar";
import { isEditable } from "./layout-tier";

// The strip's 54px plus the 8px it sits in from the stage's edge
const STRIP_ROOM = 62;

/** The edit's size, background and frame rate: a bar right of the frame on desktop, the canvas strip on a touch screen, and the docked pane's settings while nothing is selected */
export function canvasSettings(edit: Edit, options: { maxPixels?: number } = {}): StudioPlugin {
	return {
		name: "canvas-settings",
		setup: context => {
			const { edit: calls, unstable_areas: areas } = context;
			const toolbar = new CanvasToolbar(edit, context, options);
			const buttons = canvasButtons(edit, context);
			let root: HTMLElement | null = null;
			let placed: ReturnType<typeof placeBeside> | null = null;
			let stop: (() => void) | null = null;

			const start = (): void => {
				const stage = root;
				if (!stage || stop) return;
				let layout: CanvasToolbarLayout | null = null;
				const claim = holdRoom(context);
				const tools = (): void => {
					// What heard the claim can have stopped the strip
					if (!placed) return;
					const tier = edit.editorState.get().tier ?? "desktop";
					toolbar.setSections(edit.areas.items<ToolItem>("canvas.settings", [], tier));
					toolbar.setStripViews(layout === "sidebar" ? [] : edit.areas.items<ViewItem>("canvas.strip", [], tier));
					toolbar.fitStrip();
				};
				const hostButtons = (): void =>
					toolbar.setHostButtons(
						buttons.getButtons().map(({ id, tooltip }) => ({ name: id, label: tooltip })),
						id => buttons.emitButtonClick(id)
					);
				// The strip's room follows the stage's size and the inset a docked pane writes on it; a field in focus holds it, as it holds the layout
				const fit = (): void => {
					if (!isEditable(document.activeElement)) toolbar.fitStrip();
				};
				const resizes = new ResizeObserver(fit);
				const insets = new MutationObserver(fit);
				resizes.observe(stage);
				insets.observe(stage, { attributes: true, attributeFilter: ["style"] });
				placed = placeBeside(edit, context, stage, toolbar, "right");
				const stops = [
					followLayout(edit, next => {
						if (next !== layout) {
							layout = next;
							toolbar.setLayout(next);
							// Mounted again on a turn, as a view's order can follow the strip's direction
							toolbar.setStripViews([]);
							claim(next === "sidebar" ? null : { side: next === "strip" ? "bottom" : "right", px: STRIP_ROOM });
						}
						tools();
					}),
					edit.areas.on(area => {
						if (area === "canvas.settings" || area === "canvas.strip") tools();
					}),
					buttons.onButtonsChanged(hostButtons),
					() => resizes.disconnect(),
					() => insets.disconnect(),
					placed.stop,
					() => claim(null),
					// A strip taken out of the canvas would keep its views working unseen
					() => toolbar.setStripViews([])
				];
				hostButtons();
				stop = () => {
					stops.forEach(off => off());
					placed = null;
					stop = null;
				};
			};

			areas.add(
				"canvas",
				{
					id: "settings",
					mount: container => {
						root = container;
						toolbar.onResolutionChange((width, height) => calls.setOutputSize(width, height));
						toolbar.onFpsChange(fps => calls.setOutputFps(fps));
						toolbar.onBackgroundChange(color => calls.setTimelineBackground(color));
						toolbar.mount(container, { onDragReset: () => placed?.place() });
						start();
					},
					show: start,
					hide: () => stop?.(),
					dispose: () => {
						stop?.();
						toolbar.dispose();
					}
				},
				"asset-buttons:assets"
			);

			let form: CanvasSettings | null = null;
			// The docked pane shows the settings while nothing is selected, and the strip leaves them out meanwhile
			const showForm = (shown: boolean): void => {
				form?.element.toggleAttribute("hidden", !shown);
				toolbar.setSettingsHidden(shown);
			};
			areas.add("properties.settings", {
				id: "settings",
				mount: container => {
					form = new CanvasSettings(edit, (width, height) => toolbar.handleCustomSizeChange(width, height));
					container.append(form.element);
				},
				show: () => showForm(true),
				hide: () => showForm(false),
				dispose: () => {
					showForm(false);
					form?.dispose();
					form = null;
				}
			});
		}
	};
}
