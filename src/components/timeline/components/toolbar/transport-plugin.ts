import { runLogged } from "@core/actions";
import { EditEvent } from "@core/events/edit-events";
import type { StudioPlugin } from "@core/plugins";
import { sec } from "@core/timing/types";

import { ToolbarComponent } from "./toolbar-component";

/** What can change the length, or which clips are preparing */
const CHANGES = [
	EditEvent.TimelineUpdated,
	EditEvent.ClipAdded,
	EditEvent.ClipDeleted,
	EditEvent.ClipRestored,
	EditEvent.ClipUpdated,
	EditEvent.TrackAdded,
	EditEvent.TrackRemoved,
	EditEvent.DurationChanged,
	EditEvent.PlaybackPlay,
	EditEvent.PlaybackPause
] as const;

/** Play, the time and the timeline's zoom, in a row above the ruler */
export function transport(): StudioPlugin {
	return {
		name: "transport",
		setup: ({ edit, on, unstable_actions: actions, unstable_areas: areas, unstable_state: state, unstable_onClipStatus: onClipStatus }) => {
			let toolbar: ToolbarComponent | null = null;
			let zoom = 0;
			const drawZoom = (): void => {
				zoom = state.get().timelineZoom;
				toolbar?.setZoom(zoom);
			};
			const draw = (): void => {
				if (!toolbar) return;
				toolbar.updatePlayState(edit.isPlaying);
				toolbar.updateTimeDisplay(sec(edit.playbackTime), sec(edit.totalDuration));
				toolbar.setPendingCaptures(edit.getPendingCaptures());
				toolbar.draw();
			};
			state.on(({ timelineZoom }) => {
				draw();
				// Written only as the zoom changes, or each frame of playback would move the slider under a drag
				if (timelineZoom !== zoom) drawZoom();
			});
			CHANGES.forEach(event => on(event, draw));
			onClipStatus(draw);

			areas.add("timeline.header", {
				id: "bar",
				mount: container => {
					toolbar = new ToolbarComponent({
						onToggle: () => runLogged(actions, "playback.toggle"),
						onSkip: step => runLogged(actions, "playhead.step", step),
						// A zoom refused leaves the slider where the zoom is
						onZoom: to => runLogged(actions, "timeline.zoom", to).then(drawZoom)
					});
					toolbar.leftSection.dataset["ssArea"] = "timeline.transport";
					container.append(toolbar.element);
					drawZoom();
					draw();
				},
				dispose: () => {
					toolbar?.dispose();
					toolbar = null;
				}
			});
		}
	};
}
