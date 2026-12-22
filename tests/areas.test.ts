/**
 * @jest-environment jsdom
 */
import type { AreaButton, AreaTool } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import { AssetToolbar } from "@core/ui/asset-toolbar";
import { canvasButtons } from "@core/ui/canvas-chrome";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";
import { ActionBar } from "@timeline/components/action-bar/action-bar";
import { clipMenu } from "@timeline/components/clip/clip-menu-plugin";

import contextOf from "./helpers/plugin-context";
import standInCanvas from "./helpers/stand-in-canvas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

describe("areas", () => {
	let edit: Edit;

	beforeEach(async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 4 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	function install(name: string): PluginContext["unstable_areas"] {
		let areas!: PluginContext["unstable_areas"];
		edit.use({
			name,
			setup: context => {
				areas = context.unstable_areas;
			}
		});
		return areas;
	}

	const button = (id: string, onClick = jest.fn()): AreaButton => ({ id, label: id, icon: "<svg></svg>", onClick });
	const inBar = (bar: ActionBar): (string | undefined)[] =>
		[...bar.element.querySelectorAll<HTMLElement>(".ss-action-buttons > [data-action]")].map(item => item.dataset["action"]);

	it("adds, removes and moves items in an area already showing, and puts ours back when the plugin is removed", () => {
		const bar = new ActionBar(edit, contextOf(edit));
		const ours = inBar(bar);
		const areas = install("acme");

		areas.add("timeline.actions", button("tidy"), "split");
		areas.remove("timeline.actions", "trim-start");
		areas.move("timeline.actions", "delete", "undo");
		const changed = inBar(bar);
		edit.plugins.remove("acme");

		expect([changed, inBar(bar)]).toEqual([
			["delete", "undo", "redo", "play", "paste", "acme:tidy", "split", "trim-end", "more", "tracks", "cancel"],
			ours
		]);
		bar.dispose();
	});

	it.each([
		["desktop", ["acme:tidy"], []],
		["compact", [], ["acme:tidy"]]
	] as const)("on %s, shows a plugin's button only where it says it sits", (tier, sidebar, actions) => {
		const toolbar = new AssetToolbar(canvasButtons(edit, contextOf(edit)));
		const host = document.createElement("div");
		toolbar.mount(host);
		const bar = new ActionBar(edit, contextOf(edit));
		const areas = install("acme");
		areas.add("canvas.assets", { ...button("tidy"), tiers: ["desktop"] });
		areas.add("timeline.actions", { ...button("tidy"), tiers: ["compact", "touch-wide"] });

		edit.editorState.set({ tier });

		const inSidebar = [...host.querySelectorAll<HTMLElement>("[data-button-id]")].map(item => item.dataset["buttonId"]);
		expect([inSidebar, inBar(bar).filter(id => id?.startsWith("acme"))]).toEqual([sidebar, actions]);
		bar.dispose();
		toolbar.dispose();
	});

	it("keeps ours on the tiers a replacement leaves out", () => {
		const bar = new ActionBar(edit, contextOf(edit));
		install("acme").replace("timeline.actions", "split", { ...button("cut"), tiers: ["compact"] });
		const label = (): string | null | undefined => bar.element.querySelector('[data-action="split"]')?.getAttribute("aria-label");

		edit.editorState.set({ tier: "compact" });
		const compact = label();
		edit.editorState.set({ tier: "touch-wide" });

		expect([compact, label()]).toEqual(["cut", "Split"]);
		bar.dispose();
	});

	it("lets the later of two plugins replacing an item win, with a warning naming both, and puts each back in turn", () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const bar = new ActionBar(edit, contextOf(edit));
		const split = (): string | null | undefined => bar.element.querySelector('[data-action="split"]')?.getAttribute("aria-label");

		install("acme").replace("timeline.actions", "split", button("cut"));
		install("other").replace("timeline.actions", "split", button("chop"));
		const replaced = split();
		edit.plugins.remove("other");
		const back = split();
		edit.plugins.remove("acme");

		expect([replaced, back, split()]).toEqual(["chop", "cut", "Split"]);
		expect(warn.mock.calls).toEqual([[expect.stringMatching(/"other".*"acme"/)]]);
		bar.dispose();
	});

	it("puts a plugin's item in the clip menu, its label as text, and calls it with that clip and the time", () => {
		const onClick = jest.fn();
		install("acme").add("timeline.menu", { ...button("tidy", onClick), label: "<b>Tidy</b>" }, "delete");
		edit.use(clipMenu());

		edit.actions.run("clip.menu", { clipId: edit.getClipId(0, 0), x: 10, y: 10 });
		const items = [...document.querySelectorAll<HTMLElement>(".ss-clip-context-menu [data-action]")];
		items.find(item => item.dataset["action"] === "acme:tidy")?.click();

		const labels = items.map(item => item.querySelector(".ss-clip-context-menu-label")?.textContent);
		expect([items.map(item => item.dataset["action"]), labels, onClick.mock.calls]).toEqual([
			["split", "acme:tidy", "delete"],
			["Split", "<b>Tidy</b>", "Delete"],
			[[{ position: 0, selectedClip: { trackIndex: 0, clipIndex: 0 } }]]
		]);
	});

	it("a plugin's item in place of Split in the clip menu runs the plugin's click", () => {
		const onClick = jest.fn();
		install("acme").replace("timeline.menu", "split", { icon: "", label: "Cut", onClick });
		edit.use(clipMenu());

		edit.actions.run("clip.menu", { clipId: edit.getClipId(0, 0), x: 10, y: 10 });
		const split = document.querySelector<HTMLElement>('.ss-clip-context-menu [data-action="split"]');
		split?.click();

		expect([split?.textContent, onClick.mock.calls.length]).toEqual(["Cut", 1]);
	});

	it("tells a button's plugin where the selected clip is, without handing it the clip's player", () => {
		const onClick = jest.fn();
		edit.use({ name: "acme", setup: context => context.registerButton({ id: "tidy", icon: "", tooltip: "Tidy", onClick }) });
		edit.selectClip(0, 0);

		canvasButtons(edit, contextOf(edit)).emitButtonClick("acme:tidy");

		expect(onClick.mock.calls).toEqual([[{ position: 0, selectedClip: { trackIndex: 0, clipIndex: 0 } }]]);
	});

	describe("reading", () => {
		const ownTool = (id: string, extra: Record<string, unknown> = {}) => ({
			id,
			label: id,
			icon: "<svg></svg>",
			view: { mount: jest.fn(), show: jest.fn(), hide: jest.fn(), dispose: jest.fn() },
			...extra
		});
		const tool = (label: string, extra: Record<string, unknown> = {}) => ({
			id: label,
			label,
			icon: "<svg></svg>",
			mount: jest.fn(),
			dispose: jest.fn(),
			...extra
		});
		const read = (areas: PluginContext["unstable_areas"], type?: string, own: readonly unknown[] = []): string[] =>
			areas.items("properties.tools", { own: own as never, type }).map(item => item.id);

		const shown = (areas: PluginContext["unstable_areas"], type: string, own: readonly unknown[]): string[] =>
			areas.items<AreaTool>("properties.tools", { own: own as never, type }).map(item => `${item.id}=${item.label}`);

		it("a plugin reads an area as its renderer shows it", () => {
			const own = [
				ownTool("prompt", { types: ["image"] }),
				ownTool("volume", { types: ["video"] }),
				ownTool("position"),
				ownTool("pad", { tiers: ["desktop"] })
			];
			const areas = install("acme");
			areas.add("properties.tools", tool("tidy", { id: "tidy" }), "position");
			areas.add("properties.tools", tool("narrow", { id: "narrow", tiers: ["compact"] }));
			areas.replace("properties.tools", "position", { ...tool("where"), tiers: ["desktop"] });

			edit.editorState.set({ tier: "desktop" });
			const desktop = shown(areas, "image", own);
			edit.editorState.set({ tier: "compact" });
			const compact = shown(areas, "image", own);
			edit.editorState.set({ tier: null });
			const none = shown(areas, "image", own);

			expect([desktop, compact, none]).toEqual([
				["prompt=prompt", "acme:tidy=tidy", "position=where", "pad=pad"],
				["prompt=prompt", "acme:tidy=tidy", "position=position", "acme:narrow=narrow"],
				["prompt=prompt", "acme:tidy=tidy", "position=where", "pad=pad", "acme:narrow=narrow"]
			]);
		});

		it("keeps ours where a replacement leaves the tier out, and returns one copy per item that calls through to its view", () => {
			const mine = ownTool("position");
			const areas = install("acme");
			areas.replace("properties.tools", "position", { ...tool("where"), tiers: ["desktop"] });
			edit.editorState.set({ tier: "touch-wide" });

			const [first] = areas.items<AreaTool>("properties.tools", { own: [mine as never] });
			first?.mount(document.createElement("div"));
			first?.show?.(1, 2);
			first?.hide?.();
			first?.dispose();
			const [second] = areas.items<AreaTool>("properties.tools", { own: [mine as never] });
			areas.replace("properties.tools", "position", tool("there"));
			const [replaced] = areas.items<AreaTool>("properties.tools", { own: [mine as never] });

			expect([replaced?.label, replaced === first]).toEqual(["there", false]);
			expect([
				first?.label,
				first === second,
				mine.view.mount.mock.calls.length,
				mine.view.show.mock.calls,
				mine.view.hide.mock.calls.length,
				mine.view.dispose.mock.calls.length
			]).toEqual(["position", true, 1, [[1, 2]], 1, 1]);
		});

		it("hears an area change until it goes", () => {
			const heard: string[] = [];
			let off!: () => void;
			edit.use({
				name: "listener",
				setup: ({ unstable_areas: areas }) => {
					off = areas.on(area => heard.push(area));
				}
			});
			const other = install("other");

			other.add("properties.tools", tool("a"));
			edit.use({ name: "layout", setup: ({ unstable_setLayout }) => unstable_setLayout({ desktop: {} }) });
			off();
			other.add("properties.tools", tool("b"));
			const stopped = [...heard];
			edit.plugins.remove("listener");
			other.add("properties.tools", tool("c"));

			expect([stopped, heard]).toEqual([["properties.tools", "layout"], stopped]);
		});

		it("stops hearing when the listening plugin goes", () => {
			const heard: string[] = [];
			edit.use({
				name: "listener",
				setup: ({ unstable_areas: areas }) => {
					areas.on(area => heard.push(area));
				}
			});
			const other = install("other");
			edit.plugins.remove("listener");

			other.add("properties.tools", tool("a"));

			expect(heard).toEqual([]);
		});

		const setUp = (name: string, setup: (areas: PluginContext["unstable_areas"]) => void): PluginContext["unstable_areas"] => {
			let areas!: PluginContext["unstable_areas"];
			edit.use({
				name,
				setup: context => {
					areas = context.unstable_areas;
					setup(areas);
				}
			});
			return areas;
		};
		const add = (id: string) => (areas: PluginContext["unstable_areas"]) => areas.add("properties.tools", tool(id, { id }));

		it("a returning plugin's items keep their place", () => {
			setUp("a", add("x"));
			const b = setUp("b", add("y"));

			edit.plugins.remove("a");
			const away = read(b);
			const back = setUp("a", add("x"));

			expect([away, read(back)]).toEqual([["b:y"], ["a:x", "b:y"]]);
		});

		it("an earlier plugin changes a later plugin's item once both have set up", () => {
			const a = setUp("a", add("x"));
			setUp("b", add("y"));

			a.add("properties.tools", tool("z", { id: "z" }));
			a.move("properties.tools", "b:y", "a:x");
			const moved = read(a);
			a.remove("properties.tools", "b:y");

			expect([moved, read(a)]).toEqual([
				["b:y", "a:x", "a:z"],
				["a:x", "a:z"]
			]);
		});

		it("the later of two replacements wins whichever plugin ranks first, and the warning names it", () => {
			const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			const a = setUp("a", add("x"));
			const b = setUp("b", add("y"));
			const own = [ownTool("position")];

			b.replace("properties.tools", "position", tool("fromB"));
			a.replace("properties.tools", "position", tool("fromA"));

			expect([shown(a, "image", own).filter(item => item.startsWith("position")), warn.mock.calls]).toEqual([
				["position=fromA"],
				[[expect.stringMatching(/"a".*"b"/)]]
			]);
		});

		it("a listener that hears another plugin's setup removes what it added", () => {
			const listener = setUp("listener", areas => {
				add("own")(areas);
				areas.on(() => {
					if (areas.items("properties.tools").some(item => item.id === "other:t")) areas.remove("properties.tools", "other:t");
				});
			});

			setUp("other", add("t"));

			expect(read(listener)).toEqual(["listener:own"]);
		});

		it("does not hear a panel register, which is no area it can read", () => {
			const heard: string[] = [];
			setUp("listener", areas => {
				areas.on(area => heard.push(area));
			});

			edit.use({
				name: "panel",
				setup: ({ unstable_registerPanel }) => unstable_registerPanel({ id: "p", title: "P", icon: "", mount: () => {}, dispose: () => {} })
			});

			expect(heard).toEqual(["canvas.assets"]);
		});
	});
});

describe("toolbar areas", () => {
	let edit: Edit;
	let ui: UIController;
	let tier: LayoutTier;
	const layout = {
		get tier() {
			return tier;
		}
	};
	// Stands in for the canvas, which publishes its tier observer's tier
	const setTier = (next: LayoutTier): void => {
		tier = next;
		edit.editorState.set({ tier: next });
	};

	beforeEach(async () => {
		tier = "desktop";
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "Hi" }, start: 0, length: 2 }] }] },
			output: { size: { width: 1280, height: 720 }, format: "mp4" }
		});
		await edit.load();
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => layout }), { selectionHandles: false });
	});

	afterEach(() => {
		jest.restoreAllMocks();
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
	});

	function view(show: () => void = () => {}) {
		const element = document.createElement("div");
		const item = {
			id: "bar",
			mount: jest.fn((container: HTMLElement) => container.append(element)),
			show: jest.fn(show),
			hide: jest.fn(),
			dispose: jest.fn(() => element.remove())
		};
		return { element, item };
	}

	// On a phone ours shows in the panel's tool view
	const ours = (): boolean =>
		[...document.querySelectorAll(".ss-text-toolbar")].some(bar => bar.classList.contains("visible") && !bar.closest(".ss-plugin-tool[hidden]"));

	it("lets a plugin replace our text toolbar, and puts ours back when the plugin is removed", () => {
		const { element, item } = view();
		edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.replace("toolbar.text", "text", item) });
		edit.selectClip(0, 0);
		const replaced = [ours(), element.isConnected, item.show.mock.calls];

		edit.plugins.remove("acme");

		expect([replaced, [ours(), element.isConnected, item.dispose.mock.calls.length]]).toEqual([
			[false, true, [[0, 0]]],
			[true, false, 1]
		]);
	});

	it("shows a plugin's view beside ours for the clip's type, and hides both with the selection", () => {
		const { element, item } = view();
		edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("toolbar.text", item) });
		edit.selectClip(0, 0);
		const shown = [ours(), element.isConnected, item.show.mock.calls.length];

		edit.clearSelection();

		expect([shown, [ours(), item.hide.mock.calls.length > 0]]).toEqual([
			[true, true, 1],
			[false, true]
		]);
	});

	it("shows a plugin's view added to the clip toolbar's area while that toolbar shows, beside ours", () => {
		edit.selectClip(0, 0);
		document.querySelector<HTMLElement>('.ss-text-toolbar .ss-toolbar-mode-btn[data-mode="clip"]')!.click();
		const { element, item } = view();

		edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("toolbar.clip", item) });

		expect([element.isConnected, item.show.mock.calls, document.querySelectorAll(".ss-clip-toolbar").length]).toEqual([true, [[0, 0]], 1]);
	});

	it("shows a replacement kept to the desktop tier only there, leaving ours in the panel on a phone, and keeps it mounted meanwhile", () => {
		const { element, item } = view();
		edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.replace("toolbar.text", "text", { ...item, tiers: ["desktop"] }) });
		edit.selectClip(0, 0);
		const desktop = [ours(), element.isConnected];

		setTier("compact");
		edit.use({ name: "other", setup: ({ unstable_areas: areas }) => areas.add("toolbar.image", view().item) });

		expect([desktop, [ours(), item.hide.mock.calls.length > 0, item.dispose.mock.calls.length]]).toEqual([
			[false, true],
			[true, true, 0]
		]);
	});

	it("keeps a replacement for one tier mounted beside the plugin's replacement for another as the area changes", () => {
		const desktop = view();
		edit.use({
			name: "acme",
			setup: ({ unstable_areas: areas }) => {
				areas.replace("toolbar.text", "text", { ...desktop.item, tiers: ["desktop"] });
				areas.replace("toolbar.text", "text", { ...view().item, tiers: ["compact"] });
			}
		});
		edit.selectClip(0, 0);

		edit.use({ name: "other", setup: ({ unstable_areas: areas }) => areas.add("toolbar.text", view().item) });

		expect([desktop.element.isConnected, desktop.item.mount.mock.calls.length, desktop.item.dispose.mock.calls.length]).toEqual([true, 1, 0]);
	});

	it("keeps showing ours when a plugin's view throws, and names the plugin", () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const { item } = view(() => {
			throw new Error("bug");
		});
		edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("toolbar.text", item, "text") });

		edit.selectClip(0, 0);

		expect([ours(), error.mock.calls[0]?.[0]]).toEqual([true, "[acme]"]);
	});
});
