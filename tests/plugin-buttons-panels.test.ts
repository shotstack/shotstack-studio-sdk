/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { PluginPanel } from "@core/panels";
import type { Studio } from "@core/plugins";

const panel = (mount: PluginPanel["mount"]): PluginPanel => ({ id: "looks", title: "Looks", icon: "<svg></svg>", for: "clip", mount });

describe("buttons and panels from a plugin", () => {
	let edit: Edit;
	let layout: Studio;
	let container: HTMLElement;

	const offer = (mount: PluginPanel["mount"]) => edit.use({ name: "acme", setup: studio => studio.panels.add(panel(mount)) });

	beforeEach(() => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		layout = edit.use({ name: "layout", setup: studio => studio });
		container = document.createElement("div");
	});

	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("lists a plugin's button while the plugin is there, wrapped or not", () => {
		const button = { label: "Blur", icon: "<svg></svg>", for: "clip" } as const;
		const buttons = () => layout.actions.list().filter(action => action.button);
		const heard: unknown[] = [];
		layout.actions.on(() => heard.push(buttons()));

		edit.use({ name: "acme", setup: studio => studio.actions.add("acme.blur", { run: () => {}, button }) });
		edit.use({ name: "other", setup: studio => studio.actions.wrap("acme.blur", action => ({ run: action.run })) });
		expect(buttons()).toEqual([{ name: "acme.blur", button, keys: [] }]);
		edit.removePlugin("acme");

		expect(heard).toEqual([[{ name: "acme.blur", button, keys: [] }], []]);
	});

	it("draws a panel until it is closed", () => {
		let signal: AbortSignal | undefined;
		offer((element, shown) => {
			element.append("Pick a look");
			signal = shown.signal;
		});
		const [offered] = layout.panels.list();
		expect(offered).toMatchObject({ plugin: "acme", id: "looks", title: "Looks", icon: "<svg></svg>", for: "clip" });

		const close = offered.open(container);
		expect(container.textContent).toBe("Pick a look");
		close();

		expect(signal?.aborted).toBe(true);
		expect(container.childNodes).toHaveLength(0);

		offered.open(container);
		edit.removePlugin("layout");

		expect(signal?.aborted).toBe(true);
		expect(container.childNodes).toHaveLength(0);
	});

	it("empties an open panel when its plugin goes, and tells the layout", () => {
		const heard: number[] = [];
		layout.panels.on(() => heard.push(layout.panels.list().length));
		offer(element => element.append("Pick a look"));
		layout.panels.list()[0].open(container);

		edit.removePlugin("acme");

		expect(container.childNodes).toHaveLength(0);
		expect(heard).toEqual([1, 0]);
	});

	it.each([
		[
			"throws",
			(error: Error) => {
				throw error;
			}
		],
		["rejects", (error: Error) => Promise.reject(error)]
	])("logs a panel that %s with its plugin's name, and leaves the container empty", async (_, fail) => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const broken = new Error("broken");
		offer(element => {
			element.append("half drawn");
			return fail(broken);
		});

		const close = layout.panels.list()[0].open(container);
		await Promise.resolve();

		expect(logged).toHaveBeenCalledWith("[acme]", broken);
		expect(container.childNodes).toHaveLength(0);
		expect(close).not.toThrow();
	});

	it("passes on the layout's showVideo, and has one that does nothing without it", () => {
		offer((_, shown) => shown.showVideo());
		const logged = jest.spyOn(console, "error");
		const showVideo = jest.fn();
		const [offered] = layout.panels.list();

		offered.open(container, { showVideo });
		offered.open(container);

		expect(showVideo).toHaveBeenCalledTimes(1);
		expect(logged).not.toHaveBeenCalled();
	});
});
