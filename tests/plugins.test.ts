/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import type { PluginButton, PluginContext, StudioPlugin } from "@core/plugins";
import { LayoutTierObserver } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";
import type { EditConfig } from "@schemas";

import stubMatchMedia from "./helpers/match-media";
import standInCanvas from "./helpers/stand-in-canvas";

const template = {
	timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
	output: { format: "mp4", size: { width: 1280, height: 720 } }
} as EditConfig;

const button = (tooltip: string, onClick: PluginButton["onClick"] = () => {}): PluginButton => ({
	id: "title",
	icon: "<svg></svg>",
	tooltip,
	onClick
});

/** The real UI over a stand-in canvas, as a desktop or a phone shows it */
function openEditor(edit: Edit, phone = false) {
	stubMatchMedia(media => phone && media === "(pointer: coarse)");
	document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
	const root = document.querySelector<HTMLDivElement>("[data-shotstack-studio]")!;
	root.getBoundingClientRect = () => ({ width: 390, height: 340 }) as DOMRect;
	const observer = new LayoutTierObserver(root, root);
	// As the canvas publishes them
	edit.editorState.set({ tier: observer.tier, orientation: observer.orientation });
	const canvas = standInCanvas({ getLayoutTier: () => observer });
	const ui = UIController.create(edit, canvas, { selectionHandles: false });

	const controls = (): [string, HTMLElement][] => {
		if (!phone) return [...root.querySelectorAll<HTMLElement>("[data-button-id]")].map(el => [el.dataset["tooltip"]!, el]);
		const more = root.querySelector<HTMLElement>('[aria-label="More"]')!;
		if (more.hidden) return [];
		if (!document.querySelector(".ss-action-menu")) more.click();
		return [...document.querySelectorAll<HTMLElement>('.ss-action-menu [role="menuitem"]')].map(el => [el.textContent!, el]);
	};
	return {
		ui,
		labels: () => controls().map(([label]) => label),
		press: (label: string) =>
			controls()
				.find(([text]) => text === label)![1]
				.click()
	};
}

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

	it("hands the host nothing from a setup that returns a call with nothing to give", () => {
		expect(edit.use({ name: "acme", setup: ({ unstable_setLayout }) => unstable_setLayout({ desktop: { toolbars: "bottom" } }) })).toBeUndefined();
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

	it.each([
		["a desktop", false],
		["a phone", true]
	])("shows a button on %s, runs its click handler, and takes it away with the plugin", (_screen, phone) => {
		const { labels, press } = openEditor(edit, phone);
		const onClick = jest.fn();
		edit.use({ name: "acme", setup: ({ registerButton }) => registerButton(button("Add title", onClick)) });
		press("Add title");
		expect(onClick.mock.calls).toEqual([[{ position: 0, selectedClip: null }]]);
		edit.removePlugin("acme");
		expect(labels()).not.toContain("Add title");
	});

	it("shows a button's tooltip as text, whatever it holds", () => {
		const { labels } = openEditor(edit);
		edit.use({ name: "acme", setup: ({ registerButton }) => registerButton(button('Add "<b>title</b>"')) });
		expect(labels()).toEqual(['Add "<b>title</b>"']);
	});

	it("shows the button of a plugin installed before the UI", () => {
		edit.use({ name: "acme", setup: ({ registerButton }) => registerButton(button("Add title")) });
		expect(openEditor(edit).labels()).toEqual(["Add title"]);
	});

	it.each([
		["a desktop", false],
		["a phone", true]
	])("keeps buttons that share an id apart, after the host's own, on %s", (_screen, phone) => {
		const clicked: string[] = [];
		["acme", "other"].forEach(name =>
			edit.use({ name, setup: ({ registerButton }) => registerButton(button(`${name} title`, () => clicked.push(name))) })
		);
		const { ui, labels, press } = openEditor(edit, phone);
		ui.registerButton({ id: "title", icon: "<svg></svg>", tooltip: "Host title" });
		ui.on("button:title", () => clicked.push("host"));
		expect(labels()).toEqual(["Host title", "acme title", "other title"]);
		["other title", "Host title", "acme title"].forEach(press);
		expect(clicked).toEqual(["other", "host", "acme"]);
	});

	it("keeps a host button registered again in its place, as the last config, holding one replacement however often, until unregistered", () => {
		const { ui, labels } = openEditor(edit);
		const register = (id: string, tooltip: string) => ui.registerButton({ id, icon: "<svg></svg>", tooltip });
		register("title", "Add title");
		register("logo", "Add logo");
		["Add a title", "Add the title", "Title"].forEach(tooltip => register("title", tooltip));
		const shown = [labels(), edit.areas.brought("canvas.buttons").length];
		ui.unregisterButton("title");

		expect([shown, labels(), edit.areas.brought("canvas.buttons").length]).toEqual([[["Title", "Add logo"], 3], ["Add logo"], 1]);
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
		const { labels } = openEditor(edit);
		const second = jest.fn();
		edit.use({ name: "acme", setup: ({ registerButton }) => registerButton(button("Add title")) });
		expect(() => edit.use({ name: "acme", setup: second })).toThrow('Plugin "acme" is already installed');
		expect(second).not.toHaveBeenCalled();
		expect(labels()).toEqual(["Add title"]);
	});

	it.each(Object.entries(failures))("undoes a setup that %s part way, and gives the caller the error", async (_how, fail) => {
		const { labels } = openEditor(edit);
		const install = async () =>
			edit.use({
				name: "acme",
				setup: ({ registerButton }) => {
					registerButton(button("Add title"));
					return fail();
				}
			});
		await expect(install()).rejects.toBe(bug);
		expect(labels()).toEqual([]);
		expect(() => edit.use({ name: "acme", setup: () => {} })).not.toThrow();
	});

	describe("using another plugin", () => {
		const stills: StudioPlugin<{ add(): string }> = { name: "acme-stills", setup: () => ({ add: () => "still added" }) };

		it("gets the API that plugin's setup returned, by name", () => {
			edit.use(stills);
			const { add } = edit.use({ name: "acme-shortcuts", setup: ({ unstable_plugin }) => unstable_plugin<{ add(): string }>("acme-stills") });

			expect(add()).toBe("still added");
		});

		it("can't install without it, and the error names it", () => {
			const shortcuts = { name: "acme-shortcuts", setup: ({ unstable_plugin }: PluginContext) => unstable_plugin("acme-stills") };

			expect(() => edit.use(shortcuts)).toThrow('Plugin "acme-shortcuts" needs "acme-stills", which is not installed');
			edit.use(stills);
			expect(() => edit.use(shortcuts)).not.toThrow();
		});

		it("ignores a removed plugin's lookups, even once its name is installed again", () => {
			edit.use(stills);
			let lookup!: (name: string) => unknown;
			edit.use({
				name: "acme-shortcuts",
				setup: ({ unstable_plugin }) => {
					lookup = unstable_plugin;
				}
			});
			edit.removePlugin("acme-shortcuts");
			edit.use({ name: "acme-shortcuts", setup: () => {} });
			lookup("acme-stills");
			edit.removePlugin("acme-stills");

			expect(edit.plugins.has("acme-shortcuts")).toBe(true);
		});

		it("goes before the plugin it uses, even when they use each other", () => {
			const gone: string[] = [];
			const lookups: Record<string, (name: string) => unknown> = {};
			const plugin = (name: string): StudioPlugin => ({
				name,
				setup: ({ signal, unstable_plugin }) => {
					lookups[name] = unstable_plugin;
					signal.addEventListener("abort", () => gone.push(name));
				}
			});
			["acme-data", "acme-rows", "acme-diamonds", "acme-other"].forEach(name => edit.use(plugin(name)));
			lookups["acme-rows"]("acme-data");
			lookups["acme-diamonds"]("acme-rows");
			lookups["acme-data"]("acme-diamonds");
			edit.removePlugin("acme-data");

			expect([gone, edit.plugins.has("acme-other")]).toEqual([["acme-diamonds", "acme-rows", "acme-data"], true]);
		});
	});

	describe("installing plugins of its own", () => {
		const stills: StudioPlugin<{ add(): string }> = { name: "acme-stills", setup: () => ({ add: () => "still added" }) };
		const kit = (after: () => void = () => {}): StudioPlugin<{ add(): string }> => ({
			name: "acme-kit",
			setup: ({ unstable_use }) => {
				const api = unstable_use(stills);
				after();
				return api;
			}
		});

		it("installs one that goes when it goes, and hands back its API", () => {
			const { add } = edit.use(kit());
			const installed = edit.plugins.has("acme-stills");
			edit.removePlugin("acme-kit");

			expect([add(), installed, edit.plugins.has("acme-stills")]).toEqual(["still added", true, false]);
		});

		it("shares one installed already, and leaves it when it goes", () => {
			edit.use(stills);
			const { add } = edit.use(kit());
			edit.removePlugin("acme-kit");

			expect([add(), edit.plugins.has("acme-stills")]).toEqual(["still added", true]);
		});

		it("goes when one it installed is removed", () => {
			edit.use(kit());
			edit.removePlugin("acme-stills");

			expect(edit.plugins.has("acme-kit")).toBe(false);
		});

		it("takes back what it installs when it is removed as that arrives", () => {
			edit.plugins.on(() => edit.removePlugin("acme-kit"));
			const { add } = edit.use(kit());

			expect([add(), edit.plugins.has("acme-kit"), edit.plugins.has("acme-stills")]).toEqual(["still added", false, false]);
		});

		it("takes what it installed back when the rest of its setup throws", () => {
			const failing = kit(() => {
				throw new Error("No theme");
			});

			expect(() => edit.use(failing)).toThrow("No theme");
			expect(edit.plugins.has("acme-stills")).toBe(false);
		});

		it("installs nothing once it is removed", async () => {
			let resume!: () => void;
			const late = edit.use({
				name: "acme-kit",
				setup: async ({ unstable_use }) => {
					await new Promise<void>(resolve => {
						resume = resolve;
					});
					unstable_use(stills);
				}
			});
			edit.removePlugin("acme-kit");
			resume();

			await expect(late).rejects.toThrow('Plugin "acme-kit" is removed');
			expect(edit.plugins.has("acme-stills")).toBe(false);
		});
	});

	describe("standing in for one of ours", () => {
		let log: string[];
		const logged = (name: string): StudioPlugin => ({
			name,
			setup: ({ signal }) => {
				log.push(name);
				signal.addEventListener("abort", () => log.push(`${name} gone`));
			}
		});
		const kit = (name = "acme-kit"): StudioPlugin => ({
			name,
			setup: ({ unstable_replace }) => unstable_replace("markers", logged(`${name}-markers`))
		});

		beforeEach(() => {
			log = [];
		});

		it.each(["acme-kit", "acme-kit-markers"])("holds ours out until %s is removed", removed => {
			edit.use(logged("markers"));
			edit.use(kit());
			const standing = edit.plugins.has("markers");
			edit.removePlugin(removed);

			expect([log, standing, edit.plugins.has("acme-kit")]).toEqual([
				["markers", "markers gone", "acme-kit-markers", "acme-kit-markers gone", "markers"],
				false,
				false
			]);
		});

		it.each(["acme-kit", "acme-kit-markers"])("puts ours back when %s is removed as the stand-in arrives", removed => {
			edit.use(logged("markers"));
			edit.plugins.on(() => edit.plugins.has("acme-kit-markers") && edit.removePlugin(removed));
			edit.use(kit());

			expect(log).toEqual(["markers", "markers gone", "acme-kit-markers", "acme-kit-markers gone", "markers"]);
			expect(["markers", "acme-kit-markers", "acme-kit"].map(name => edit.plugins.has(name))).toEqual([true, false, false]);
		});

		describe("with its own stand-in held out by another kit", () => {
			const has = () => ["acme-kit", "acme-kit-markers", "markers"].map(name => edit.plugins.has(name));
			const other = (): StudioPlugin => ({
				name: "acme-other",
				setup: ({ unstable_replace }) => unstable_replace("acme-kit-markers", logged("other-markers"))
			});
			/** Adds the action another of its kind adds, so the two can't be in together */
			const owner = (name: string, then = () => {}): StudioPlugin => ({
				name,
				setup: ({ unstable_actions }) => {
					unstable_actions.add("markers.go", { run: () => {} });
					then();
				}
			});

			beforeEach(() => {
				edit.use(logged("markers"));
				edit.use(other());
				edit.use(kit());
			});

			it("stays, and keeps ours out, until it goes itself", () => {
				const standing = has();
				edit.removePlugin("acme-kit");
				const gone = has();
				edit.removePlugin("acme-other");

				expect([standing, gone, has()]).toEqual([
					[true, false, false],
					[false, false, true],
					[false, false, true]
				]);
			});

			it.each(["acme-kit", "acme-kit-markers"])("goes as usual when %s is removed once the other kit has gone", removed => {
				edit.removePlugin("acme-other");
				const standing = has();
				log = [];
				edit.removePlugin(removed);

				expect([standing, has(), log]).toEqual([
					[true, true, false],
					[false, false, true],
					["acme-kit-markers gone", "markers"]
				]);
			});

			it("goes, and puts ours back, when the stand-in is removed before it arrives", () => {
				edit.removePlugin("acme-kit-markers");
				const gone = has();
				edit.removePlugin("acme-other");

				expect([gone, has()]).toEqual([
					[false, false, true],
					[false, false, true]
				]);
			});

			it("says so when the stand-in is removed before it arrives and there is none of ours to put back", () => {
				edit.removePlugin("markers");
				const filled: boolean[] = [];
				edit.plugins.on(() => filled.push(edit.plugins.fills("markers")));
				edit.removePlugin("acme-kit-markers");

				expect(filled.at(-1)).toBe(false);
			});

			it.each<[string, () => void, unknown[][]]>([
				["is removed after it arrives", () => {}, []],
				[
					"throws as it arrives",
					() => {
						throw bug;
					},
					[["[acme-kit-markers]", bug]]
				]
			])("puts ours back once a stand-in that shares an action with it %s", (_, then, expected) => {
				["acme-kit", "acme-other", "markers"].forEach(name => edit.removePlugin(name));
				const reported = jest.spyOn(console, "error").mockImplementation(() => {});
				edit.use(owner("markers"));
				edit.use(other());
				edit.use({ name: "acme-kit", setup: ({ unstable_replace }) => unstable_replace("markers", owner("acme-kit-markers", then)) });
				edit.removePlugin("acme-other");
				edit.removePlugin("acme-kit-markers");
				const { calls } = reported.mock;
				reported.mockRestore();

				expect([has(), calls]).toEqual([[false, false, true], expected]);
			});

			it("stays out with its stand-in once the other kit takes that out and goes", () => {
				["acme-kit", "acme-other"].forEach(name => edit.removePlugin(name));
				edit.use(kit());
				edit.use(other());
				const taken = has();
				edit.removePlugin("acme-other");
				const left = has();
				edit.use(kit());

				expect([taken, left, has()]).toEqual([
					[false, false, true],
					[false, false, true],
					[true, true, false]
				]);
			});
		});

		it("holds back ours when it comes after the kit", () => {
			edit.use(kit());
			edit.use(logged("markers"));
			const standing = edit.plugins.has("markers");
			edit.removePlugin("acme-kit");

			expect([log, standing]).toEqual([["acme-kit-markers", "acme-kit-markers gone", "markers"], false]);
		});

		it.each([
			["ours is removed", () => edit.removePlugin("markers")],
			["the edit goes", () => edit.dispose()]
		])("leaves ours out once %s", (_, leave) => {
			const reported = jest.spyOn(console, "error").mockImplementation(() => {});
			edit.use(logged("markers"));
			edit.use(kit());
			leave();
			edit.removePlugin("acme-kit");

			expect([log, edit.plugins.has("markers"), reported.mock.calls]).toEqual([
				["markers", "markers gone", "acme-kit-markers", "acme-kit-markers gone"],
				false,
				[]
			]);
		});

		it("puts ours back when its stand-in fails", () => {
			edit.use(logged("markers"));
			const failing: StudioPlugin = {
				name: "acme-kit",
				setup: ({ unstable_replace }) => unstable_replace("markers", { name: "acme-kit-markers", setup: failures.throws })
			};

			expect(() => edit.use(failing)).toThrow(bug);
			expect([log, edit.plugins.has("markers")]).toEqual([["markers", "markers gone", "markers"], true]);
			// The failed one holds nothing out, so another can stand in
			edit.use(kit());
			expect([log.slice(3), edit.plugins.has("markers")]).toEqual([["markers gone", "acme-kit-markers"], false]);
		});

		it.each<[string, () => StudioPlugin[]]>([
			["installed ours itself", () => [{ name: "acme-user", setup: ({ unstable_use }) => unstable_use(logged("markers")) }]],
			[
				"removes ours as it goes",
				() => [
					logged("markers"),
					{
						name: "acme-user",
						setup: ({ signal, unstable_plugin }) => {
							unstable_plugin("markers");
							signal.addEventListener("abort", () => edit.removePlugin("markers"));
						}
					}
				]
			]
		])("puts ours back after a stand-in whose arrival took out a plugin that %s", (_, plugins) => {
			plugins().forEach(plugin => edit.use(plugin));
			edit.use(kit());
			const standing = [edit.plugins.has("acme-user"), edit.plugins.has("markers")];
			edit.removePlugin("acme-kit");

			expect([standing, edit.plugins.has("markers")]).toEqual([[false, false], true]);
		});

		it.each([true, false])("lets a stand-in install ours itself as it sets up, with ours in first: %s", first => {
			if (first) edit.use(logged("markers"));
			edit.use({
				name: "acme-kit",
				setup: ({ unstable_replace }) =>
					unstable_replace("markers", { name: "acme-kit-markers", setup: ({ unstable_use }) => unstable_use(logged("markers")) })
			});
			const wrapped = edit.plugins.has("markers");
			edit.removePlugin("acme-kit");

			expect([wrapped, edit.plugins.has("markers")]).toEqual([true, first]);
		});

		it("takes one stand-in at a time", () => {
			edit.use(kit());

			expect(() => edit.use(kit("acme-other"))).toThrow('"acme-kit" stands in for "markers"');
		});

		it("refuses a stand-in named after ours, and keeps ours installed", () => {
			edit.use(logged("markers"));
			const named: StudioPlugin = { name: "acme-kit", setup: ({ unstable_replace }) => unstable_replace("markers", logged("markers")) };

			expect(() => edit.use(named)).toThrow(`Plugin "acme-kit" can't name its stand-in "markers": give it a name of its own`);
			expect([log, edit.plugins.has("markers")]).toEqual([["markers"], true]);
		});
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

		it.each<[string, (listener: () => void) => void, () => void, () => unknown]>([
			[
				"an area's item",
				listener => edit.areas.on(listener),
				() => context.unstable_areas.add("canvas.assets", { id: "title", label: "Title", icon: "<svg></svg>", onClick: () => {} }),
				() => edit.areas.items("canvas.assets", [])
			],
			[
				"a layout",
				listener => edit.areas.on(listener),
				() => context.unstable_setLayout({ desktop: { toolbars: "bottom" } }),
				() => edit.areas.layout("desktop")
			],
			[
				"a canvas overlay",
				listener => edit.canvasOverlays.on(listener),
				() => context.unstable_registerCanvasOverlay({ mount: () => {} }),
				() => edit.canvasOverlays.items()
			],
			["room", listener => edit.roomClaims.on(listener), () => context.unstable_claimRoom("left", 10), () => edit.roomClaims.items()]
		])("is undone at once when its plugin is removed as it makes it: %s", (_, listen, make, state) => {
			const before = state();
			let during: unknown;
			listen(() => {
				during ??= state();
				edit.removePlugin("acme");
			});
			make();

			expect(during).not.toEqual(before);
			expect([state(), edit.plugins.has("acme")]).toEqual([before, false]);
		});

		it.each<[string, () => () => void]>([
			["room", () => context.unstable_claimRoom("left", 10)],
			["an area listener", () => context.unstable_areas.on(() => {})],
			["a frame listener", () => context.unstable_onFrame(() => {})],
			["an event listener", () => context.on("clip:added", () => {})],
			["a state listener", () => context.unstable_state.on(() => {})],
			["a keyframe listener", () => context.unstable_keyframes.on(() => {})],
			["a clip status listener", () => context.unstable_onClipStatus(() => {})],
			["a generation listener", () => context.unstable_generation.on(() => {})],
			["an item", () => context.unstable_areas.add("canvas.assets", { id: "title", label: "Title", icon: "", onClick: () => {} })]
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
				"clip statuses",
				listener => context.unstable_onClipStatus(listener),
				() => edit.getInternalEvents().emit(EditEvent.ClipLoadFailed, {} as never)
			],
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

			expect([before, heard.mock.calls.length, edit.plugins.has("acme")]).toEqual([1, 1, true]);
		});

		it("given back twice leaves another's in place", () => {
			const giveBack = context.unstable_claimRoom("left", 10);
			context.unstable_claimRoom("left", 10);
			giveBack();
			giveBack();
			const kept = edit.roomClaims.items().length;
			edit.removePlugin("acme");
			giveBack();

			expect([kept, edit.roomClaims.items()]).toEqual([1, []]);
		});
	});

	it("leaves a reinstalled plugin alone when its first install fails late", async () => {
		const { labels } = openEditor(edit);
		const first = edit.use({ name: "acme", setup: () => Promise.reject(bug) });
		edit.removePlugin("acme");
		edit.use({ name: "acme", setup: ({ registerButton }) => registerButton(button("Add title")) });
		await expect(first).rejects.toBe(bug);
		expect(labels()).toEqual(["Add title"]);
		edit.removePlugin("acme");
		expect(labels()).toEqual([]);
	});

	it("ignores what an async setup registers once its plugin is removed, even if it is installed again", async () => {
		const { labels } = openEditor(edit);
		const heard = jest.fn();
		const first = edit.use({
			name: "acme",
			setup: async ({ on, registerButton }) => {
				await Promise.resolve();
				on("playback:play", heard);
				registerButton(button("Old title"));
			}
		});
		edit.removePlugin("acme");
		edit.use({ name: "acme", setup: ({ registerButton }) => registerButton(button("New title")) });
		await first;
		edit.play();
		expect(heard).not.toHaveBeenCalled();
		expect(labels()).toEqual(["New title"]);
	});

	it.each(Object.entries(failures))("logs the error under the plugin's name and carries on when its handler %s", async (_how, handler) => {
		const log = jest.spyOn(console, "error").mockImplementation(() => {});
		const { press } = openEditor(edit);
		const next = jest.fn();
		edit.use({
			name: "acme",
			setup: ({ on, registerButton }) => {
				on("playback:play", handler);
				registerButton(button("Add title", handler));
			}
		});
		edit.events.on("playback:play", next);
		edit.play();
		press("Add title");
		await Promise.resolve();
		expect(next).toHaveBeenCalledTimes(1);
		expect(log.mock.calls).toEqual([
			["[acme]", bug],
			["[acme]", bug]
		]);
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
