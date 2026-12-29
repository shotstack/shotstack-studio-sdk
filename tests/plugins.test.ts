/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import type { PluginCanvasOverlay, PluginContext, StudioPlugin } from "@core/plugins";
import type { EditConfig } from "@schemas";
import { Container } from "pixi.js";

const template = {
	timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
	output: { format: "mp4", size: { width: 1280, height: 720 } }
} as EditConfig;

const bug = new Error("bug");
const failures = {
	throws: () => {
		throw bug;
	},
	rejects: () => Promise.reject(bug)
};

describe("plugins", () => {
	let edit: Edit;

	/** What a plugin adds, which goes with it */
	const overlay = (label: string): PluginCanvasOverlay => ({ mount: layer => Object.assign(layer, { label }) });
	const overlays = () =>
		edit.canvasOverlays.items().map(({ mount }) => {
			const layer = new Container();
			mount?.(layer);
			return layer.label;
		});

	beforeEach(() => {
		edit = new Edit(template);
	});

	it("hands the host what setup returns, calling it on the plugin itself", () => {
		class Greeter implements StudioPlugin<string> {
			name = "greeter";

			greeting = "hello";

			setup() {
				return this.greeting;
			}
		}
		expect(edit.use(new Greeter())).toBe("hello");
	});

	it("gives a plugin the edit's public calls, reading its live values", () => {
		const calls = edit.use({ name: "acme", setup: context => context.edit });
		calls.play();
		expect(calls.isPlaying).toBe(true);
		expect(calls.getEdit()).toEqual(edit.getEdit());
	});

	it("gives a plugin no way to the edit's hidden calls", () => {
		const calls = edit.use({ name: "acme", setup: context => context.edit });
		expect(calls).not.toHaveProperty("getDocument");
		expect(calls).not.toHaveProperty("executeEditCommand");
		expect(Object.isFrozen(calls)).toBe(true);
	});

	it("stops a removed plugin's listeners and signal, and lets it be installed again", () => {
		const heard = jest.fn();
		const signals: AbortSignal[] = [];
		const plugin: StudioPlugin = {
			name: "acme",
			setup: ({ on, signal }) => {
				signals.push(signal);
				on("playback:play", heard);
			}
		};
		edit.use(plugin);
		edit.removePlugin("acme");
		edit.play();
		expect(heard).not.toHaveBeenCalled();
		edit.use(plugin);
		edit.play();
		expect(heard).toHaveBeenCalledTimes(1);
		expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
	});

	it("refuses a second plugin of the same name and keeps the first", () => {
		const second = jest.fn();
		edit.use({ name: "acme", setup: ({ unstable_registerCanvasOverlay }) => unstable_registerCanvasOverlay(overlay("Add title")) });
		expect(() => edit.use({ name: "acme", setup: second })).toThrow('Plugin "acme" is already installed');
		expect(second).not.toHaveBeenCalled();
		expect(overlays()).toEqual(["Add title"]);
	});

	it.each(Object.entries(failures))("undoes a setup that %s part way, and gives the caller the error", async (_how, fail) => {
		const install = async () =>
			edit.use({
				name: "acme",
				setup: ({ unstable_registerCanvasOverlay }) => {
					unstable_registerCanvasOverlay(overlay("Add title"));
					return fail();
				}
			});
		await expect(install()).rejects.toBe(bug);
		expect(overlays()).toEqual([]);
		expect(() => edit.use({ name: "acme", setup: () => {} })).not.toThrow();
	});

	describe("a change", () => {
		let context: PluginContext;

		beforeEach(() => {
			edit.use({
				name: "acme",
				setup: made => {
					context = made;
				}
			});
		});

		it("is undone at once when its plugin is removed as it makes it", () => {
			let during: unknown;
			edit.canvasOverlays.on(() => {
				during ??= overlays();
				edit.removePlugin("acme");
			});
			context.unstable_registerCanvasOverlay(overlay("title"));

			expect([during, overlays()]).toEqual([["title"], []]);
			expect(() => edit.use({ name: "acme", setup: () => {} })).not.toThrow();
		});

		it.each<[string, () => () => void]>([
			["a frame listener", () => context.unstable_onFrame(() => {})],
			["an event listener", () => context.on("clip:added", () => {})],
			["a state listener", () => context.unstable_state.on(() => {})],
			["a keyframe listener", () => context.unstable_keyframes.on(() => {})],
			["a generation listener", () => context.unstable_generation.on(() => {})]
		])("given back leaves nothing for its plugin's removal to undo: %s", (_, take) => {
			const added = jest.spyOn(context.signal, "addEventListener");
			const removed = jest.spyOn(context.signal, "removeEventListener");
			[1, 2, 3].forEach(() => take()());

			expect(added).toHaveBeenCalledTimes(3);
			expect(removed.mock.calls).toEqual(added.mock.calls);
		});

		it.each<[string, (listener: () => void) => () => void, () => void]>([
			[
				"an event",
				listener => context.on(EditEvent.ClipLoadFailed, listener),
				() => edit.getInternalEvents().emit(EditEvent.ClipLoadFailed, {} as never)
			],
			["the state", listener => context.unstable_state.on(listener), () => edit.editorState.set({ canvasZoom: Math.random() })],
			[
				"generation",
				listener => context.unstable_generation.on(listener),
				() => edit.getInternalEvents().emit(InternalEvent.GenerationStatusChanged, { clipId: "clip" })
			]
		])("stops hearing %s once its listener is given back, though its plugin stays", (_, listen, happens) => {
			const heard = jest.fn();
			const stop = listen(heard);
			happens();
			const before = heard.mock.calls.length;
			stop();
			stop();
			happens();

			expect([before, heard.mock.calls.length, context.signal.aborted]).toEqual([1, 1, false]);
		});
	});

	it("leaves a reinstalled plugin alone when its first install fails late", async () => {
		const first = edit.use({ name: "acme", setup: () => Promise.reject(bug) });
		edit.removePlugin("acme");
		edit.use({ name: "acme", setup: ({ unstable_registerCanvasOverlay }) => unstable_registerCanvasOverlay(overlay("Add title")) });
		await expect(first).rejects.toBe(bug);
		expect(overlays()).toEqual(["Add title"]);
		edit.removePlugin("acme");
		expect(overlays()).toEqual([]);
	});

	it("ignores what an async setup registers once its plugin is removed, even if it is installed again", async () => {
		const heard = jest.fn();
		const first = edit.use({
			name: "acme",
			setup: async ({ on, unstable_registerCanvasOverlay }) => {
				await Promise.resolve();
				on("playback:play", heard);
				unstable_registerCanvasOverlay(overlay("Old title"));
			}
		});
		edit.removePlugin("acme");
		edit.use({ name: "acme", setup: ({ unstable_registerCanvasOverlay }) => unstable_registerCanvasOverlay(overlay("New title")) });
		await first;
		edit.play();
		expect(heard).not.toHaveBeenCalled();
		expect(overlays()).toEqual(["New title"]);
	});

	it.each(Object.entries(failures))("logs the error under the plugin's name and carries on when its handler %s", async (_how, handler) => {
		const log = jest.spyOn(console, "error").mockImplementation(() => {});
		const next = jest.fn();
		edit.use({
			name: "acme",
			setup: ({ on }) => on("playback:play", handler)
		});
		edit.events.on("playback:play", next);
		edit.play();
		await Promise.resolve();
		expect(next).toHaveBeenCalledTimes(1);
		expect(log.mock.calls).toEqual([["[acme]", bug]]);
		log.mockRestore();
	});

	it("removes every plugin when the edit is disposed, newest first, and takes no more", () => {
		const removed: string[] = [];
		["first", "second"].forEach(name => edit.use({ name, setup: ({ signal }) => signal.addEventListener("abort", () => removed.push(name)) }));
		edit.dispose();
		expect(removed).toEqual(["second", "first"]);
		const setup = jest.fn();
		expect(() => edit.use({ name: "late", setup })).toThrow('Plugin "late" cannot be installed: the edit is disposed');
		expect(setup).not.toHaveBeenCalled();
	});
});
