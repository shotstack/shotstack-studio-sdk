import type { Edit } from "@core/edit-session";
import type { PluginGenerator } from "@core/plugins";

/** Installs a plugin whose generator keeps each clip's prompt beside the file */
export default function installGenerator(edit: Edit, generate: PluginGenerator["generate"], catalogue?: PluginGenerator["catalogue"]): void {
	edit.use({ name: "test-generator", setup: ({ generation }) => generation.register({ generate, catalogue, keepPrompt: true }) });
}
