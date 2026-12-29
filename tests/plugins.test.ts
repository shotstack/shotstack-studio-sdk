/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";
import type { EditConfig } from "@schemas";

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
