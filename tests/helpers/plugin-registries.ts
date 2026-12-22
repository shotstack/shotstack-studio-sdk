import { Actions } from "@core/actions";
import { Areas } from "@core/areas";
import { addEditActions } from "@core/edit-actions";
import type { Edit } from "@core/edit-session";
import { PluginHost } from "@core/plugins";
import { Registry } from "@core/registry";

/** The plugin registries a real timeline reads and adds to, for a stand-in edit. Our plugins stay out of it. */
export default function pluginRegistries() {
	return {
		actions: new Actions(),
		areas: new Areas(),
		clipRenderers: new Registry(),
		clipDecorations: new Registry(),
		clipRows: new Registry(),
		trackDecorations: new Registry(),
		trackHeaders: new Registry(),
		dropTargets: new Registry(),
		rulerFormats: new Registry(),
		zoomTargets: new Registry(),
		plugins: { share: () => () => {}, on: () => () => {}, fills: () => false }
	};
}

/** Lets a real timeline install our plugins in a stand-in edit */
export function withPluginHost<StandIn extends object>(standIn: StandIn): StandIn {
	const edit = standIn as unknown as Edit;
	if (!edit.actions.has("timeline.zoom")) addEditActions(edit);
	// The host binds every public call, and a stand-in has only those its tests make
	const calls = new Proxy(edit, { get: (target, name) => Reflect.get(target, name) ?? jest.fn() });
	return Object.assign(standIn, { plugins: new PluginHost(calls) });
}
