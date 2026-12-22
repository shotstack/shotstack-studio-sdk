import { runLogged } from "@core/actions";
import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { StudioPlugin } from "@core/plugins";
import { canCarryPrompt, GENERATION_TYPE, isAiAsset, isPendingAiAsset } from "@core/shared/ai-asset-utils";
import { same } from "@core/transactions";
import { GenerateToolbar } from "@core/ui/generate-toolbar";
import { GENERATION_BARS, PROMPT_TOOL, toolIcon, toolView } from "@core/ui/tool-views";

/** Our generate bar, its segment in each toolbar's mode switch, the Prompt tool, and the bars of text-to-image and text-to-speech clips */
export function generation(edit: Edit): StudioPlugin {
	return {
		name: "generation",
		setup: context => {
			const { unstable_areas: areas, unstable_actions: actions, unstable_state: state, unstable_generation: generator, signal } = context;
			let { selection } = state.get();
			let clipId = selection.at(-1) ?? null;
			/** Where the selected clip was as last told of */
			let place = clipId && edit.getClipPositionById(clipId);
			// What undoes the changes that take Prompt and the generate mode out, while the clip can't be generated
			const hides: Array<() => void> = [];

			let offeredFor: string | undefined;
			const asset = () => (clipId ? context.unstable_getResolvedClip(clipId)?.asset : undefined);
			const offer = (): void => {
				const clip = asset();
				offeredFor = clip?.type;
				const offered = isAiAsset(clip) || (generator.hasGenerator() && canCarryPrompt(clip));
				if (offered === (hides.length === 0)) return;
				if (offered) hides.splice(0).forEach(undo => undo());
				else {
					hides.push(edit.areas.change("generation", "properties.tools", { kind: "remove", id: PROMPT_TOOL }, true));
					hides.push(edit.areas.change("generation", "modes", { kind: "remove", id: "generate" }, true));
				}
			};
			/** Opens a clip still to generate on its prompt, as it has nothing for the other modes to act on */
			const open = (): void => {
				if (!isPendingAiAsset(asset())) return;
				runLogged(actions, "properties.tool", { tool: PROMPT_TOOL, selection: true });
				runLogged(actions, "toolbar.mode", { mode: "generate" });
			};

			// The state changes before anything hears the event, so what draws on the event finds all of this in place, whichever plugin hears it first
			state.on(next => {
				if (same(next.selection, selection)) return;
				({ selection } = next);
				clipId = selection.at(-1) ?? null;
				offer();
				open();
			});
			context.on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => {
				clipId = context.unstable_getClipId(trackIndex, clipIndex);
				const before = place;
				place = { trackIndex, clipIndex };
				offer();
				// The edit moved it, which is no select. Another clip has opened by here, as the selection changed.
				if (before && !same(place, before)) return;
				// The same clip selected again changes no selection, but ends the held tool as every select does. One held by this point was picked for this select.
				if (state.get().heldTool === null) open();
			});
			// Its clip can have been given a prompt since it was selected
			generator.on(offer);
			// A load can give the clip an asset of another type. A prompt cleared or typed in the same type waits, so Prompt stays under the hand that edits it.
			context.on(EditEvent.EditChanged, () => asset()?.type !== offeredFor && offer());

			// The bars leave first: a redraw as the mode or the tool goes would refill a field whose text is still to apply
			GENERATION_BARS.forEach(([types, Bar]) =>
				types.forEach(type => areas.add(`toolbar.${type}`, Object.assign(new Bar(edit, context), { id: type })))
			);
			// Only where no panel docks, as Prompt is the panel's tool for it
			areas.replace("modes", "generate", Object.assign(new GenerateToolbar(edit, context), { label: "Generate", icon: "", docked: false }));
			areas.add(
				"properties.tools",
				Object.assign(toolView(edit, context, "prompt"), {
					id: "prompt",
					label: "Prompt",
					icon: toolIcon(`<path d="M8 2.5l1.3 3.2 3.2 1.3-3.2 1.3L8 11.5 6.7 8.3 3.5 7l3.2-1.3z"/>`, 16),
					types: Object.keys(GENERATION_TYPE),
					docked: true
				})
			);
			offer();
			// A clip selected before this opens too, while nothing has been picked. A user who went back to `asset` from its prompt still holds that tool.
			const { picked, heldTool } = state.get();
			if (picked.mode === "asset" && picked.tool === null && heldTool === null) open();
			signal.addEventListener("abort", () => hides.splice(0).forEach(undo => undo()));
		}
	};
}
