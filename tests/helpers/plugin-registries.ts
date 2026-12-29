import { Actions } from "@core/actions";
import { Registry } from "@core/registry";

/** The plugin registries a real timeline reads and adds to, for a stand-in edit */
export default function pluginRegistries() {
	return {
		actions: new Actions(),
		clipRenderers: new Registry(),
		clipDecorations: new Registry(),
		trackRows: new Registry(),
		trackDecorations: new Registry(),
		trackHeaders: new Registry(),
		dropTargets: new Registry(),
		rulerFormats: new Registry(),
		zoomTargets: new Registry()
	};
}
