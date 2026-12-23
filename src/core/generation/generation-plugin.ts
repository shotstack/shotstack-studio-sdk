import type { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import type { StudioPlugin } from "@core/plugins";
import { canCarryPrompt, GENERATION_TYPE, isAiAsset } from "@core/shared/ai-asset-utils";
import { GenerateToolbar } from "@core/ui/generate-toolbar";
import { PROMPT_TOOL, toolIcon, toolView } from "@core/ui/tool-views";

/** Our generate bar, its segment in each toolbar's mode switch, and the Prompt tool */
export function generation(edit: Edit): StudioPlugin {
	return {
		name: "generation",
		setup: context => {
			const { unstable_areas: areas, unstable_state: state, signal } = context;
			let clipId = state.get().selection.at(-1) ?? null;
			// What undoes the changes that take Prompt and the generate mode out, while the clip can't be generated
			const hides: Array<() => void> = [];

			const asset = () => (clipId ? edit.getResolvedClipById(clipId)?.asset : undefined);
			const offer = (): void => {
				const clip = asset();
				const offered = isAiAsset(clip) || (edit.hasAssetGenerator() && canCarryPrompt(clip));
				if (offered === (hides.length === 0)) return;
				if (offered) hides.splice(0).forEach(undo => undo());
				else {
					hides.push(edit.areas.change("generation", "properties.tools", { kind: "remove", id: PROMPT_TOOL }, true));
					hides.push(edit.areas.change("generation", "modes", { kind: "remove", id: "generate" }, true));
				}
			};

			context.on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => {
				clipId = edit.getClipId(trackIndex, clipIndex);
				offer();
			});
			context.on(EditEvent.SelectionCleared, () => {
				clipId = null;
				offer();
			});
			// Its clip can have been given a prompt since it was selected
			context.on(EditEvent.ClipGenerationStarted, offer);
			const internal = edit.getInternalEvents();
			internal.on(InternalEvent.AssetGeneratorChanged, offer);
			signal.addEventListener("abort", () => internal.off(InternalEvent.AssetGeneratorChanged, offer));

			// Only where no panel docks, as Prompt is the panel's tool for it
			const generate = { id: "generate", label: "Generate", icon: "", docked: false, view: new GenerateToolbar(edit) };
			signal.addEventListener("abort", edit.areas.change("generation", "modes", { kind: "replace", item: generate }, true));
			areas.add(
				"properties.tools",
				Object.assign(toolView(edit, "prompt"), {
					id: "prompt",
					label: "Prompt",
					icon: toolIcon(`<path d="M8 2.5l1.3 3.2 3.2 1.3-3.2 1.3L8 11.5 6.7 8.3 3.5 7l3.2-1.3z"/>`, 16),
					types: Object.keys(GENERATION_TYPE),
					docked: true
				})
			);
			offer();
			signal.addEventListener("abort", () => hides.splice(0).forEach(undo => undo()));
		}
	};
}
