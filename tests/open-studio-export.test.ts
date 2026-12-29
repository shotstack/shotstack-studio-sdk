/**
 * @jest-environment jsdom
 */

import { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { type Layout, type LayoutStudio, openStudio } from "@core/open-studio";
import { CanvasSource, Output } from "mediabunny";
import * as pixi from "pixi.js";

import installFakeWebGL from "./helpers/fake-webgl";
import { shape } from "./helpers/mount-timeline";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

jest.mock("mediabunny", () => ({
	Output: jest.fn(({ target }: { target: object }) => ({
		target,
		addVideoTrack() {},
		start: async () => {},
		finalize: async () => Object.assign(target, { buffer: new ArrayBuffer(8) })
	})),
	Mp4OutputFormat: jest.fn(),
	BufferTarget: jest.fn(() => ({})),
	CanvasSource: jest.fn(),
	canEncodeVideo: async () => true
}));

const hold = () => {
	let release!: () => void;
	const held = new Promise<void>(resolve => {
		release = resolve;
	});
	return { held, release };
};

const nextFrames = () =>
	new Promise(resolve => {
		setTimeout(resolve, 20);
	});

describe("an open editor", () => {
	let host: HTMLElement;
	let edit: Edit;
	let studio: LayoutStudio;
	let pictures: jest.SpyInstance;

	const layout: Layout = {
		name: "page",
		mount(root, given) {
			studio = given;
			given.canvas.mount(root);
		}
	};

	/** Exports stop at their first frame until the returned call */
	const holdFrames = (): (() => void) => {
		const { held, release } = hold();
		jest.mocked(CanvasSource).mockImplementation(() => ({ add: () => held }) as unknown as CanvasSource);
		return release;
	};

	beforeEach(() => {
		installFakeWebGL();
		const getContext = jest.mocked(HTMLCanvasElement.prototype.getContext);
		const webgl = getContext.getMockImplementation()!;
		getContext.mockImplementation(function withFrames(this: HTMLCanvasElement, type: string) {
			return type === "2d" ? { putImageData() {} } : webgl.call(this, type as never);
		} as HTMLCanvasElement["getContext"]);
		Object.assign(globalThis, { ImageData: class {} });
		jest.mocked(Output).mockClear();
		jest.mocked(CanvasSource).mockClear();
		holdFrames()();
		pictures = jest.spyOn(pixi.ExtractSystem.prototype, "base64").mockResolvedValue("data:,");
		host = document.body.appendChild(document.createElement("div"));
		edit = new Edit({ timeline: { tracks: [{ clips: [shape(0)] }] }, output: { format: "mp4", fps: 12, size: { width: 1280, height: 720 } } });
	});

	afterEach(() => {
		edit.getCanvas()?.dispose();
		edit.dispose();
		document.body.replaceChildren();
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it("settles once each plugin's wait has ended or its plugin has gone, and logs one that fails", async () => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const error = new Error("no fonts");
		const { held, release } = hold();
		await openStudio(host, {
			edit,
			layout,
			plugins: [
				{ name: "slow", setup: ({ waitFor }) => waitFor(() => held) },
				{ name: "stuck", setup: ({ waitFor }) => waitFor(() => new Promise(() => {})) },
				{ name: "bad", setup: ({ waitFor }) => waitFor(() => Promise.reject(error)) }
			]
		});
		const settled = jest.fn();
		const settling = studio.whenSettled().then(settled);
		await nextFrames();
		release();
		await nextFrames();
		expect([settled.mock.calls.length, logged.mock.calls]).toEqual([0, [["[bad]", error]]]);
		edit.removePlugin("stuck");
		await settling;
	});

	it("exports what a plugin changed while the export waited for it", async () => {
		const brand = async () => {
			await edit.setFonts([]);
			await edit.setOutputSize(640, 360);
		};
		const editor = await openStudio(host, { edit, layout, plugins: [{ name: "brand", setup: ({ waitFor }) => waitFor(brand) }] });
		await expect(editor.exportBlob()).resolves.toMatchObject({ type: "video/mp4" });
		expect(jest.mocked(CanvasSource).mock.lastCall![0]).toMatchObject({ width: 640, height: 360 });
	});

	it("pictures and exports the edit as soon as its canvas is mounted or moved", async () => {
		const bare: Layout = {
			name: "bare",
			mount(_root, given) {
				studio = given;
			}
		};
		const editor = await openStudio(host, { edit, layout: bare });
		studio.canvas.mount(host);
		await expect(studio.canvas.thumbnail(0)).resolves.toBe("data:,");
		studio.canvas.mount(document.body.appendChild(document.createElement("div")));
		await expect(editor.exportBlob()).resolves.toMatchObject({ type: "video/mp4" });
	});

	it("takes a picture asked for during an export after it, and the other way round", async () => {
		const editor = await openStudio(host, { edit, layout });
		const finishExport = holdFrames();
		const first = editor.exportBlob();
		await nextFrames();
		const { held, release: finishPicture } = hold();
		pictures.mockReturnValueOnce(held);
		const picture = studio.canvas.thumbnail(0);
		await nextFrames();
		expect([jest.mocked(Output).mock.calls.length, pictures.mock.calls.length]).toEqual([1, 0]);

		finishExport();
		await first;
		const second = editor.exportBlob();
		await nextFrames();
		expect([jest.mocked(Output).mock.calls.length, pictures.mock.calls.length]).toEqual([1, 1]);

		finishPicture();
		await Promise.all([picture, second]);
		expect(Output).toHaveBeenCalledTimes(2);
	});

	it("gives up after 30 seconds behind a picture whose file never loads", async () => {
		const editor = await openStudio(host, { edit, layout });
		Object.assign(globalThis, { fetch: async () => ({ status: 200 }) });
		const { held, release } = hold();
		jest.spyOn(edit.assetLoader, "load").mockReturnValue(held.then(() => null));
		await edit.addClip(0, { asset: { type: "image", src: "https://example.com/a.png" }, start: 3, length: 1 });
		// The canvas would draw every frame of the 30 seconds
		jest.useFakeTimers({ doNotFake: ["requestAnimationFrame"] });
		const picture = studio.canvas.thumbnail(0);
		const failed = jest.fn();
		editor.exportBlob().catch(failed);
		await jest.advanceTimersByTimeAsync(29_999);
		expect(failed).not.toHaveBeenCalled();
		await jest.advanceTimersByTimeAsync(1);
		expect(failed.mock.lastCall[0]).toMatchObject({ name: "ExportError", phase: "assets", context: { clipId: edit.getClipId(0, 1) } });

		jest.useRealTimers();
		release();
		await picture;
		await nextFrames();
		expect(Output).not.toHaveBeenCalled();
	});

	it("clears the page at once when closed during an export, and lets the file finish", async () => {
		const stage = document.body.appendChild(document.createElement("div"));
		const outside: Layout = {
			name: "outside",
			mount(_, { canvas }) {
				canvas.mount(stage);
			}
		};
		const editor = await openStudio(host, { edit, layout: outside });
		const steps: string[] = [];
		const { dispose } = Canvas.prototype;
		jest.spyOn(Canvas.prototype, "dispose").mockImplementation(function gone(this: Canvas) {
			steps.push("canvas goes");
			dispose.call(this);
		});
		edit.play();
		const finish = holdFrames();
		const file = editor.exportBlob().then(({ type }) => steps.push(type));
		await nextFrames();
		await expect(editor.exportBlob()).rejects.toMatchObject({ phase: "init", message: "Export in progress" });
		const closed = editor.close().then(() => steps.push("closed"));
		expect([host.childElementCount, stage.querySelector("canvas"), jest.mocked(CanvasSource).mock.calls.length]).toEqual([0, null, 1]);
		await expect(editor.exportBlob()).rejects.toMatchObject({ phase: "init", message: "The layout shows no canvas to export from" });

		const abort = new AbortController();
		const next = openStudio(host, { edit, layout, signal: abort.signal });
		abort.abort(new Error("gone"));
		await expect(next).rejects.toThrow("gone");
		await nextFrames();
		expect(steps).toEqual([]);

		finish();
		await Promise.all([file, closed]);
		expect([steps, edit.isPlaying]).toEqual([["video/mp4", "canvas goes", "closed"], false]);
	});

	it("has the words a layout saves as it closes before it waits for an export", async () => {
		const saves: Layout = {
			name: "saves",
			mount(root, given) {
				const takeDown = given.canvas.mount(root);
				given.signal.addEventListener("abort", () => {
					given.edit.updateClip(0, 0, { opacity: 0.25 });
					takeDown();
				});
			}
		};
		const editor = await openStudio(host, { edit, layout: saves });
		const finish = holdFrames();
		const failed = jest.fn();
		const file = editor.exportBlob().catch(failed);
		await nextFrames();
		const [changed, closed] = [jest.fn(), jest.fn()];
		edit.events.on("edit:changed", changed);
		const closing = editor.close().then(closed);
		await nextFrames();
		expect([changed.mock.calls.length, edit.getEdit().timeline.tracks[0].clips[0].opacity, closed.mock.calls.length]).toEqual([1, 0.25, 0]);

		finish();
		await Promise.all([file, closing]);
		expect(failed.mock.lastCall[0]).toMatchObject({ phase: "export", message: "The edit or playback changed during export" });
	});
});
