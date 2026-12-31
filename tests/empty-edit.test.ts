/**
 * @jest-environment jsdom
 */

import { Edit } from "@core/edit-session";
import { type LayoutStudio, type OpenEditor, openStudio } from "@core/open-studio";
import type { Clip, EditConfig } from "@schemas";
import { Output } from "mediabunny";
import * as pixi from "pixi.js";

import installFakeWebGL from "./helpers/fake-webgl";
import { shape } from "./helpers/mount-timeline";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
jest.mock("mediabunny", () => ({ Output: jest.fn(), Mp4OutputFormat: jest.fn(), BufferTarget: jest.fn(), canEncodeVideo: async () => true }));

const config = (...tracks: Clip[][]): EditConfig => ({
	timeline: { background: "#102030", tracks: tracks.map(clips => ({ clips })) },
	output: { format: "mp4", size: { width: 1280, height: 720 } }
});
const matte: Clip = { ...shape(0), asset: { type: "luma", src: "https://example.com/matte.png" } };

describe("an edit that can be empty", () => {
	let host: HTMLElement;
	let edit: Edit;
	let editor: OpenEditor;
	let studio: LayoutStudio;

	const open = async (template: EditConfig) => {
		edit = new Edit(template, { allowEmpty: true });
		editor = await openStudio(host, {
			edit,
			layout: {
				name: "page",
				mount(root, given) {
					studio = given;
					root.append(...["stage", "tracks"].map(className => Object.assign(document.createElement("div"), { className })));
					given.canvas.mount(root.querySelector(".stage")!);
					given.timeline.mount(root.querySelector(".tracks")!);
				}
			}
		});
	};
	/** How many clips each track has, in the edit, for a plugin, and on the timeline, and how long it all is */
	const seen = async () => {
		await new Promise(resolve => {
			setTimeout(resolve, 20);
		});
		return {
			edit: edit.getEdit().timeline.tracks.map(({ clips }) => clips.length),
			plugin: studio.clips.tracks().map(clips => clips.length),
			rows: [...host.querySelectorAll(".ss-track")].map(row => row.querySelectorAll(".ss-clip").length),
			length: edit.totalDuration
		};
	};
	const all = (length: number, ...counts: number[]) => ({ edit: counts, plugin: counts, rows: counts, length });

	beforeEach(() => {
		installFakeWebGL();
		host = document.body.appendChild(document.createElement("div"));
	});

	afterEach(async () => {
		await editor.close();
		edit.dispose();
		document.body.replaceChildren();
		jest.restoreAllMocks();
	});

	it.each([
		["no tracks", config(), []],
		["an empty track", config([]), [0]]
	])("an empty edit opens, takes a clip, and undoes to empty: %s", async (_, template, counts) => {
		await open(template);
		expect(await seen()).toEqual(all(0, ...counts));
		expect([edit.getEdit(), host.querySelectorAll("canvas").length]).toEqual([template, 1]);
		expect([studio.clips.resolved("gone"), studio.clips.template("gone"), studio.clips.describe("gone")]).toEqual([null, null, null]);

		await studio.actions.run("clip.add", { clip: shape(0) });
		expect(await seen()).toEqual(all(2, 1));
		await edit.undo();
		expect(await seen()).toEqual(all(0, ...counts));
		await edit.redo();
		expect(await seen()).toEqual(all(2, 1));
	});

	it("takes a clip pasted as JSON", async () => {
		await open(config());
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => JSON.stringify(shape(0)) } });
		const refused = await studio.actions.run("clip.paste");
		Reflect.deleteProperty(navigator, "clipboard");

		expect([refused, await seen()]).toEqual([undefined, all(2, 1)]);
	});

	it("an export of an empty edit refuses", async () => {
		await open(config());
		await expect(editor.exportBlob()).rejects.toMatchObject({ name: "ExportError", phase: "init", message: "Add a clip to export" });
		expect(Output).not.toHaveBeenCalled();
	});

	it("loses its last clip with the matte on it, by an action, a track or a load, and an undo brings them back", async () => {
		await open(config([shape(0), matte]));
		const [{ id: clipId }] = studio.clips.tracks()[0];
		expect(studio.actions.can("clip.delete", { clipId })).toBeUndefined();
		await studio.actions.run("clip.delete", { clipId });
		expect(await seen()).toEqual(all(0));
		await edit.undo();
		expect((await seen()).edit).toEqual([2]);

		await edit.deleteTrack(0);
		expect(await seen()).toEqual(all(0));
		await edit.undo();
		expect((await seen()).edit).toEqual([2]);

		await edit.loadEdit(config());
		expect(await seen()).toEqual(all(0));
	});

	it("loses all its clips at once, and one undo brings them back", async () => {
		await open(config([shape(0), matte], [shape(1)]));
		const before = edit.getEdit();
		const clipIds = studio.clips.tracks().flatMap(clips => clips.map(({ id }) => id));
		expect(await studio.actions.run("clip.delete", { clipIds })).toBeUndefined();
		expect(await seen()).toEqual(all(0));
		await edit.undo();
		expect([edit.getEdit(), edit.canUndo]).toEqual([before, false]);
	});

	it("puts the playhead at the start as its last clip goes, unless a plugin keeps the clip, so the next one starts there", async () => {
		await open(config([shape(0)]));
		const before = edit.getEdit();
		edit.copyClip(0, 0);
		edit.seek(1.5);
		const [heard, paused] = [jest.fn(), jest.fn()];
		studio.state.on(({ playhead }) => heard(playhead));
		studio.on("playback:pause", paused);
		const drawn = () => host.querySelector<HTMLElement>(".ss-playhead")!.style.getPropertyValue("--playhead-time");

		let kept = true;
		studio.actions.onTransaction({ veto: () => (kept ? "Kept" : undefined) });
		await edit.deleteClip(0, 0);
		await seen();
		expect([edit.getEdit(), edit.playbackTime, drawn(), paused.mock.calls.length]).toEqual([before, 1.5, "1.5", 0]);

		kept = false;
		await edit.deleteClip(0, 0);
		await seen();
		expect([edit.playbackTime, drawn(), heard.mock.lastCall, paused.mock.calls.length]).toEqual([0, "0", [0], 1]);
		await edit.undo();
		expect([edit.getEdit(), edit.playbackTime]).toEqual([before, 0]);

		edit.seek(1.5);
		await edit.deleteTrack(0);
		await edit.pasteClip();
		expect(await seen()).toEqual(all(2, 1));
	});

	it("plays and fits nothing until it has a clip", async () => {
		await open(config());
		const played = jest.fn();
		edit.events.on("playback:play", played);
		edit.play();
		const refused = [await studio.actions.run("playback.toggle"), await studio.actions.run("playback.range", { from: 0, to: 1 })];
		await studio.actions.run("timeline.zoom", "fit");
		expect([refused, edit.isPlaying, played.mock.calls.length, studio.state.get().timelineZoom]).toEqual([
			["Add a clip to play", "Add a clip to play"],
			false,
			0,
			50
		]);

		await studio.actions.run("clip.add", { clip: shape(0) });
		await studio.actions.run("playback.toggle");
		expect(edit.isPlaying).toBe(true);
	});

	it("takes a clip that was copied from a lower track on a track of its own", async () => {
		await open(config([shape(0)], [shape(0)]));
		edit.copyClip(1, 0);
		await edit.deleteTrack(1);
		await edit.deleteTrack(0);
		await edit.pasteClip();
		expect(await seen()).toEqual(all(2, 1));
	});
});

it("without the option an edit with no clips is refused, and the last clip stays", async () => {
	expect(() => new Edit(config())).toThrow("tracks");
	const edit = new Edit(config([shape(0)]));
	await edit.load();
	const before = edit.getEdit();
	const clipId = edit.getClipId(0, 0)!;
	await expect(edit.loadEdit(config([]))).rejects.toThrow("clips");
	expect(await edit.actions.run("clip.delete", { clipId })).toBe("Can't delete the only clip on the timeline");
	expect([await edit.deleteClip(0, 0), await edit.deleteTrack(0)]).toMatchObject([{ status: "noop" }, { status: "noop" }]);
	expect(edit.getEdit()).toEqual(before);
	edit.dispose();
});
