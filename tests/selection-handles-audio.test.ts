import { AudioPlayer } from "@canvas/players/audio-player";
import { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import * as pixi from "pixi.js";

import handlesOn from "./helpers/handles-on";

afterEach(() => jest.restoreAllMocks());

it.each([
	{ type: "audio", src: "https://example.com/audio.mp3" },
	{ type: "text-to-speech", text: "Hello", voice: "Matthew" },
	{ type: "adjustment" }
] as const)("keeps $type selected on the timeline without canvas handles", async asset => {
	const edit = new Edit({
		timeline: {
			tracks: [
				{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] },
				{ clips: [{ asset, start: 0, length: 1 }] }
			]
		},
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
	jest.spyOn(AudioPlayer.prototype, "load").mockResolvedValue(undefined);
	jest.spyOn(edit.assetLoader, "load").mockResolvedValue(pixi.Texture.WHITE);
	await edit.load();
	const overlay = new pixi.Container();
	const stage = new pixi.Container();
	const handles = handlesOn(edit, { layer: overlay, stage });

	edit.selectClip(0, 0);
	edit.focusClip(1, 0);
	handles.draw();
	expect(overlay.children.filter(child => child.visible)).toHaveLength(1);

	edit.focusClip(0, 0);
	handles.draw();
	edit.selectClip(1, 0);
	handles.draw();
	expect(edit.isClipSelected(1, 0)).toBe(true);
	expect(overlay.children.some(child => child.visible)).toBe(false);

	const click = new pixi.FederatedPointerEvent(new pixi.EventBoundary(stage));
	click.button = 0;
	click.target = stage;
	const heard = jest.fn();
	edit.getInternalEvents().on(InternalEvent.CanvasClipClicked, heard);
	edit.getInternalEvents().on(InternalEvent.CanvasBackgroundClicked, heard);
	stage.emit("pointerdown", click);
	expect(heard).not.toHaveBeenCalled();

	handles.dispose();
	edit.dispose();
});
