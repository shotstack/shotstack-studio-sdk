/**
 * @jest-environment jsdom
 */

import { Edit } from "@core/edit-session";
import { type Layout, type LayoutStudio, openStudio } from "@core/open-studio";
import type { StudioPlugin } from "@core/plugins";

import { shape } from "./helpers/mount-timeline";

type Media = { files: string[] };
const mediaOf = (file: string): StudioPlugin<Media> => ({ name: "media", setup: () => ({ files: [file] }) });

describe("an editor's plugins", () => {
	let host: HTMLElement;
	let edit: Edit;
	let studio: LayoutStudio;

	const layout: Layout = {
		name: "page",
		mount(_root, given) {
			studio = given;
		}
	};

	beforeEach(() => {
		host = document.createElement("div");
		edit = new Edit({ timeline: { tracks: [{ clips: [shape(0)] }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	});

	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("gives a layout a plugin's calls by name, and says when a slow one is ready", async () => {
		let finishFetch!: () => void;
		const fetched = new Promise<void>(resolve => {
			finishFetch = resolve;
		});
		const slow: StudioPlugin<Promise<{ ready: boolean }>> = { name: "slow", setup: () => fetched.then(() => ({ ready: true })) };
		const silent: StudioPlugin = { name: "silent", setup() {} };
		await openStudio(host, { edit, layout, plugins: [mediaOf("a.mp4"), slow, silent] });
		const heard = jest.fn();
		studio.plugins.on(heard);
		expect(["media", "slow", "silent", "none"].map(name => studio.plugins.get(name))).toEqual([
			{ files: ["a.mp4"] },
			undefined,
			undefined,
			undefined
		]);

		finishFetch();
		await fetched;
		await Promise.resolve();
		expect([studio.plugins.get("slow"), heard.mock.calls.length]).toEqual([{ ready: true }, 1]);
	});

	it.each([
		[
			"throws",
			(error: Error) => {
				throw error;
			}
		],
		["rejects", (error: Error) => Promise.reject(error)]
	])("opens without a plugin whose setup %s, and logs its name", async (_, fail) => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const error = new Error("no key");
		const bad: StudioPlugin<unknown> = {
			name: "bad",
			setup({ actions }) {
				actions.add("bad.go", { run() {} });
				return fail(error);
			}
		};
		const theirs = jest.fn();
		await openStudio(host, { edit, layout: { ...layout, plugins: [{ name: "bad", setup: theirs }] }, plugins: [bad, mediaOf("a.mp4")] });
		expect(logged.mock.calls).toEqual([["[bad]", error]]);
		expect([edit.actions.has("bad.go"), theirs.mock.calls.length, studio.plugins.get("media")]).toEqual([false, 0, { files: ["a.mp4"] }]);
	});

	it("brings a layout's plugins and takes them with it, last changes seen, and keeps to the host's one of the same name", async () => {
		const logged = jest.spyOn(console, "error");
		const steps: string[] = [];
		const stepping = (name: string, setup: StudioPlugin<unknown>["setup"] = () => {}): StudioPlugin<unknown> => ({
			name,
			setup(given) {
				steps.push(`${name} comes`);
				given.signal.addEventListener("abort", () => steps.push(`${name} goes`));
				return setup(given);
			}
		});
		const grid = stepping("grid", ({ actions }) => {
			actions.add("grid.toggle", { run() {} });
			actions.onTransaction({
				append({ clips }) {
					steps.push(`grid sees ${clips[0].after?.clip.opacity}`);
				}
			});
		});
		const theirs = jest.fn();
		const page: Layout = {
			name: "page",
			plugins: [{ name: "media", setup: theirs }, { name: "own", setup: theirs }, grid],
			mount(root, given) {
				layout.mount(root, given);
				steps.push("page mounts");
				given.signal.addEventListener("abort", () => given.edit.updateClip(0, 0, { opacity: 0.5 }));
			}
		};
		const fetching: StudioPlugin<Promise<never>> = {
			name: "fetching",
			setup: ({ signal }) =>
				new Promise((_, reject) => {
					signal.addEventListener("abort", () => reject(signal.reason));
				})
		};
		edit.use(stepping("own"));
		const editor = await openStudio(host, { edit, layout: page, plugins: [mediaOf("host.mp4"), stepping("brand"), fetching] });
		expect([studio.plugins.get("media"), edit.actions.has("grid.toggle")]).toEqual([{ files: ["host.mp4"] }, true]);

		await editor.close();
		expect([studio.plugins.get("media"), edit.actions.has("grid.toggle")]).toEqual([undefined, false]);
		expect([theirs.mock.calls, logged.mock.calls]).toEqual([[], []]);
		expect(steps).toEqual(["own comes", "brand comes", "grid comes", "page mounts", "grid sees 0.5", "grid goes", "brand goes"]);
	});

	it("draws the timeline no more as it closes, though the layout's own drawings go", async () => {
		const drawn = jest.fn();
		const counter: StudioPlugin = { name: "counter", setup: ({ timeline }) => timeline.addClipDecoration({ render: drawn }) };
		const drawing: Layout = {
			name: "drawing",
			mount(root, { timeline }) {
				timeline.addClipRenderer("svg", { render() {} });
				timeline.mount(root);
			}
		};
		const editor = await openStudio(host, { edit, layout: drawing, plugins: [counter] });
		expect(drawn).toHaveBeenCalled();
		drawn.mockClear();

		await editor.close();
		expect(drawn).not.toHaveBeenCalled();
	});

	it("lets a plugin be removed and installed again while the editor is open, and leaves the new one when it closes", async () => {
		const editor = await openStudio(host, { edit, layout, plugins: [mediaOf("old.mp4")] });
		const heard: unknown[] = [];
		studio.plugins.on(() => heard.push(studio.plugins.get<Media>("media")?.files));
		edit.removePlugin("media");
		edit.use(mediaOf("new.mp4"));
		expect(heard).toEqual([undefined, ["new.mp4"]]);

		await editor.close();
		expect(studio.plugins.get("media")).toEqual({ files: ["new.mp4"] });
	});
});
