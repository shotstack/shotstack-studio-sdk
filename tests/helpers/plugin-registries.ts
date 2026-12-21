import { Areas } from "@core/areas";
import { Registry } from "@core/registry";

/** The plugin registries a real timeline reads and adds to, for a stand-in edit */
export default function pluginRegistries() {
	return {
		areas: new Areas(),
		clipRenderers: new Registry(),
		clipDecorations: new Registry(),
		clipRows: new Registry(),
		trackDecorations: new Registry(),
		dropTargets: new Registry(),
		zoomTargets: new Registry()
	};
}
