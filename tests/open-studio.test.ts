/**
 * @jest-environment jsdom
 */

import { Edit } from "@core/edit-session";
import { type Layout, type LayoutStudio, type OpenEditor, openStudio } from "@core/open-studio";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import installFakeWebGL from "./helpers/fake-webgl";
import { shape } from "./helpers/mount-timeline";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

const makeEdit = (...clips: Clip[]): Edit =>
	new Edit({ timeline: { tracks: [{ clips }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } });

const nextFrames = () =>
	new Promise(resolve => {
		setTimeout(resolve, 10);
	});

const press = (code: string) => document.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true }));

describe("openStudio", () => {
	let host: HTMLElement;
	let edit: Edit;
	let studio: LayoutStudio;

	const find = (selector: string) => host.querySelector<HTMLElement>(selector)!;
	const layout = (name: string): Layout => ({
		name,
		mount(root, given) {
			studio = given;
			root.append(...["stage", "tracks"].map(className => Object.assign(document.createElement("div"), { className })));
			studio.canvas.mount(find(".stage"));
			studio.timeline.mount(find(".tracks"));
		}
	});
	const page = layout("page");
	const other = layout("other");

	beforeEach(() => {
		installFakeWebGL();
		host = document.body.appendChild(document.createElement("div"));
		edit = makeEdit(shape(0));
	});

	afterEach(() => {
		edit.getCanvas()?.dispose();
		edit.dispose();
		document.body.replaceChildren();
		jest.restoreAllMocks();
	});

	it("loads an edit's captions before there is a canvas, then shows the canvas where it was mounted last", async () => {
		// jsdom never answers which image formats it has
		await pixi.Assets.init({ skipDetections: true });
		const src = "https://example.com/words.srt";
		Object.assign(globalThis, { fetch: async () => ({ ok: true, text: async () => "1\n00:00:00,000 --> 00:00:01,000\nHello" }) });
		// Past the playhead, as jsdom can't measure text to draw it
		edit = makeEdit({ asset: { type: "caption", src }, start: 1, length: 2 });
		const empty: Layout = {
			name: "empty",
			mount(_root, given) {
				studio = given;
			}
		};
		const editor = await openStudio(host, { edit, layout: empty });
		expect(edit.assetLoader.loadTracker.registry[src].status).toBe("success");

		const [a, b] = [document.createElement("div"), document.createElement("div")];
		const first = studio.canvas.mount(a);
		await nextFrames();
		expect(a.querySelectorAll("canvas")).toHaveLength(1);
		studio.canvas.mount(b);
		first();
		await nextFrames();
		expect([a.childElementCount, a.hasAttribute("data-shotstack-studio"), a.style.position]).toEqual([0, false, ""]);
		expect(b.querySelectorAll("canvas")).toHaveLength(1);

		studio.timeline.mount(a);
		await nextFrames();
		studio.canvas.mount(a);
		studio.timeline.mount(b);
		await nextFrames();
		expect([a, b].map(({ style }) => style.contain)).toEqual(["size", "inline-size"]);
		expect([a, b].map(part => part.hasAttribute("data-shotstack-studio"))).toEqual([true, false]);
		expect([a, b].map(part => part.querySelectorAll(":scope > canvas, .ss-clip").length)).toEqual([1, 1]);
		await editor.close();
		expect([a, b].map(({ style, childElementCount }) => [style.contain || "", childElementCount])).toEqual([
			["", 0],
			["", 0]
		]);
	});

	it("opens a layout's canvas and timeline, which take no presses until both are ready", async () => {
		const opening = openStudio(host, { edit, layout: page });
		const [root, stage, tracks] = [host.firstElementChild as HTMLElement, find(".stage"), find(".tracks")];
		expect(stage.inert && tracks.inert && !root.inert).toBe(true);
		await opening;
		expect([stage.inert, tracks.inert]).toEqual([false, false]);
		expect(root.querySelectorAll(".stage > canvas, .tracks .ss-clip")).toHaveLength(2);
	});

	it("tells a layout when it is open, even one that waits for it in mount, and logs what fails in there after", async () => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const late = new Error("late");
		const waits: Layout = {
			name: "waits",
			async mount(root, given) {
				page.mount(root, given);
				await given.whenOpen();
				await given.actions.run("timeline.zoom", 60);
				throw late;
			}
		};
		await openStudio(host, { edit, layout: waits });
		await nextFrames();
		expect(edit.editorState.get().timelineZoom).toBe(60);
		expect(logged.mock.calls).toEqual([["[waits]", late]]);
		expect(host.childElementCount).toBe(1);
	});

	it("closes once to an empty element with all the layout saved last, whatever throws, then opens the same edit as it was left", async () => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const removed = jest.spyOn(edit, "removePlugin");
		let editor: OpenEditor;
		const saves: Layout = {
			name: "saves",
			mount(root, given) {
				page.mount(root, given);
				given.signal.addEventListener("abort", () => {
					[0.25, 0.5].forEach(opacity => given.edit.updateClip(0, 0, { opacity }));
					editor.close();
				});
			}
		};
		editor = await openStudio(host, { edit, layout: saves });
		const changes: string[] = [];
		edit.events.on("edit:changed", ({ source }) => changes.push(source));
		const broken = new Error("broken listener");
		edit.events.on("playback:pause", () => {
			throw broken;
		});
		edit.play();
		const closed = editor.close();
		expect(host.childElementCount).toBe(0);
		await closed;
		expect(removed).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls).toEqual([["[saves]", broken]]);
		const playing = [edit.isPlaying];
		press("Space");
		playing.push(edit.isPlaying);
		expect([host.childElementCount, playing, edit.getClip(0, 0)?.opacity, changes.length]).toEqual([0, [false, false], 0.5, 2]);

		await openStudio(host, { edit, layout: other });
		expect([edit.canUndo, edit.getClip(0, 0)?.opacity, changes.length]).toEqual([true, 0.5, 2]);
	});

	it("opens an edit again in the turn its first editor was aborted, and refuses one that is open", async () => {
		const abort = new AbortController();
		const first = openStudio(host, { edit, layout: page, signal: abort.signal });
		abort.abort(new Error("gone"));
		const second = openStudio(host, { edit, layout: page });
		expect(host.childElementCount).toBe(0);
		await expect(first).rejects.toThrow("gone");
		await second;
		expect([host.childElementCount, host.querySelectorAll(".stage > canvas").length]).toEqual([1, 1]);
		await expect(openStudio(host, { edit, layout: other })).rejects.toThrow("This edit is already open. Close that editor first.");
	});

	it("says where to get a layout when there is none", async () => {
		await expect(openStudio(host, { edit } as never)).rejects.toThrow("@shotstack/studio-timeline-first");
	});

	it.each([
		[
			"throws",
			(): void => {
				throw new Error("no stage");
			}
		],
		["rejects with", () => Promise.reject(new Error("no stage"))]
	])("rejects with what a layout %s, and undoes what it did", async (_, fail) => {
		const broken: Layout = {
			name: "broken",
			plugins: [{ name: "tools", setup: ({ actions }) => actions.add("theirs", { run() {} }) }],
			mount(_root, { actions }) {
				actions.add("mine", { run() {} });
				return fail();
			}
		};
		await expect(openStudio(host, { edit, layout: broken })).rejects.toThrow("no stage");
		expect([host.childElementCount, edit.actions.has("mine"), edit.actions.has("theirs")]).toEqual([0, false, false]);
	});
});
