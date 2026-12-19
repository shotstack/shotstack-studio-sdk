import { Registry } from "@core/registry";

/** What a stand-in edit needs for a real timeline to read plugins' additions */
export default function pluginRegistries() {
	return { clipRenderers: new Registry(), clipDecorations: new Registry(), clipRows: new Registry() };
}
