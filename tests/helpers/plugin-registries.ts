import { Registry } from "@core/registry";

/** The plugin registries a real timeline reads and adds to, for a stand-in edit */
export default function pluginRegistries() {
	return { clipRenderers: new Registry(), clipDecorations: new Registry(), clipRows: new Registry(), dropTargets: new Registry() };
}
