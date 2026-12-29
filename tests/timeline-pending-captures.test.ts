/** @jest-environment jsdom */
import { EditorStateStore } from "@core/editor-state";
import { Timeline } from "@timeline/timeline";
import { AssetLoadTracker } from "@core/events/asset-load-tracker";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import type { PendingCaptures, PlaybackReadiness } from "@core/pending-captures";
import { sec } from "@core/timing/types";
import pluginRegistries from "./helpers/plugin-registries";

async function mountTimeline() {
	const events = new EventEmitter();
	const config = { timeline: { tracks: [{ clips: [{ id: "clip-1", asset: { type: "html5", html: "<p>Title</p>" }, start: 0, length: 5 }] }] } };
	let state: PendingCaptures = { pending: 0, total: 0, progress: 1 };
	const player = { readiness: null as PlaybackReadiness, progress: 1 };
	const getPendingCaptures = jest.fn(() => state);
	const edit = {
		events,
		assetLoader: { loadTracker: new AssetLoadTracker() },
		editorState: new EditorStateStore(),
		...pluginRegistries(),
		getInternalEvents: () => events,
		getResolvedEdit: () => config,
		getEdit: () => config,
		isClipSelected: () => false,
		getClipGenerationState: () => undefined,
		getClipError: () => null,
		getPendingCaptures,
		getClipCaptureProgress: () => (player.readiness === "pending" ? player.progress : null),
		playbackTime: sec(0),
		totalDuration: sec(5),
		isPlaying: false
	};
	const container = document.createElement("div");
	document.body.appendChild(container);
	const timeline = new Timeline(edit as never, container);
	timeline.registerClipRenderer("html5", { render: () => {} });
	await timeline.load();
	jest.useFakeTimers();
	const status = () => container.querySelector<HTMLElement>(".ss-toolbar-status")!;
	const ring = () => container.querySelector<HTMLElement>(".ss-play-progress")!;
	const clip = () => container.querySelector<HTMLElement>(".ss-clip")!;
	const report = (next: PendingCaptures, event: string = EditEvent.ClipCaptureStarted) => {
		state = next;
		events.emit(event, { clipId: "clip-1", assetType: "html5" });
	};
	const step = () => events.emit(InternalEvent.CaptureProgressChanged, { clipId: "clip-1" });
	return {
		timeline,
		status,
		ring,
		clip,
		player,
		report,
		step,
		getPendingCaptures,
		setState: (next: PendingCaptures) => {
			state = next;
		}
	};
}

afterEach(() => {
	jest.useRealTimers();
	document.body.replaceChildren();
});

it("swaps a preparing clip's icon for a ring that fills with its own bake", async () => {
	const { clip, player, report } = await mountTimeline();

	Object.assign(player, { readiness: "pending", progress: 0.4 });
	report({ pending: 1, total: 1, progress: 0.4 });
	expect(clip().classList.contains("ss-clip--preparing")).toBe(true);
	expect(clip().style.getPropertyValue("--ss-capture-progress")).toBe("0.4");
	expect(clip().getAttribute("aria-busy")).toBe("true");
	expect(clip().title).toBe("Preparing smooth playback");

	Object.assign(player, { readiness: "ready", progress: 1 });
	report({ pending: 0, total: 1, progress: 1 }, EditEvent.ClipCaptureCompleted);
	expect(clip().classList.contains("ss-clip--preparing")).toBe(false);
	expect(clip().hasAttribute("aria-busy")).toBe(false);
});
