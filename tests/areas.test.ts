/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { AreaButton } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import { AssetToolbar } from "@core/ui/asset-toolbar";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";
import { ActionBar } from "@timeline/components/action-bar/action-bar";
import { ClipContextMenu } from "@timeline/components/clip/clip-context-menu";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// Every image loads as a blank texture, so the edit needs no network.
jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: { on: jest.fn(), off: jest.fn() }
	}))
}));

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
		const bar = new ActionBar(edit);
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
		const ui = UIController.minimal(edit);
		const toolbar = new AssetToolbar(ui);
		const host = document.createElement("div");
		toolbar.mount(host);
		const bar = new ActionBar(edit);
		const areas = install("acme");
		areas.add("canvas.assets", { ...button("tidy"), tiers: ["desktop"] });
		areas.add("timeline.actions", { ...button("tidy"), tiers: ["compact", "touch-wide"] });

		edit.editorState.set({ tier });

		const inSidebar = [...host.querySelectorAll<HTMLElement>("[data-button-id]")].map(item => item.dataset["buttonId"]);
		expect([inSidebar, inBar(bar).filter(id => id?.startsWith("acme"))]).toEqual([sidebar, actions]);
		bar.dispose();
		toolbar.dispose();
		ui.dispose();
	});

	it("keeps ours on the tiers a replacement leaves out", () => {
		const bar = new ActionBar(edit);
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
		const bar = new ActionBar(edit);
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

	it("puts a plugin's item in the clip menu, and calls it with that clip and the time", () => {
		const onClick = jest.fn();
		install("acme").add("timeline.menu", button("tidy", onClick), "delete");
		const tracks = document.createElement("div");
		const clip = document.createElement("div");
		clip.className = "ss-clip";
		Object.assign(clip.dataset, { trackIndex: "0", clipIndex: "0" });
		tracks.append(clip);
		document.body.append(tracks);
		const menu = new ClipContextMenu(edit, tracks);
		menu.mount();

		clip.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
		const items = [...document.querySelectorAll<HTMLElement>(".ss-clip-context-menu [data-action]")];
		items.find(item => item.dataset["action"] === "acme:tidy")?.click();

		expect([items.map(item => item.dataset["action"]), onClick.mock.calls]).toEqual([
			["split", "acme:tidy", "delete"],
			[[{ position: 0, selectedClip: { trackIndex: 0, clipIndex: 0 } }]]
		]);
		menu.dispose();
		tracks.remove();
	});

	it("tells a button's plugin where the selected clip is, without handing it the clip's player", () => {
		const onClick = jest.fn();
		edit.use({ name: "acme", setup: context => context.registerButton({ id: "tidy", icon: "", tooltip: "Tidy", onClick }) });
		edit.selectClip(0, 0);
		const ui = UIController.minimal(edit);

		ui.emitButtonClick("acme:tidy");

		expect(onClick.mock.calls).toEqual([[{ position: 0, selectedClip: { trackIndex: 0, clipIndex: 0 } }]]);
		ui.dispose();
	});
});

describe("toolbar areas", () => {
	let edit: Edit;
	let ui: UIController;
	let tier: LayoutTier;
	const tierListeners = new Set<(next: LayoutTier) => void>();
	const layout = {
		get tier() {
			return tier;
		},
		subscribe: (listener: (next: LayoutTier) => void) => {
			tierListeners.add(listener);
			return () => tierListeners.delete(listener);
		}
	};
	const setTier = (next: LayoutTier): void => {
		tier = next;
		tierListeners.forEach(listener => listener(next));
	};

	beforeEach(async () => {
		tier = "desktop";
		window.matchMedia = ((media: string) => ({
			media,
			matches: false,
			addEventListener: () => {},
			removeEventListener: () => {}
		})) as unknown as typeof window.matchMedia;
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "Hi" }, start: 0, length: 2 }] }] },
			output: { size: { width: 1280, height: 720 }, format: "mp4" }
		});
		await edit.load();
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		const canvas = {
			setUIController: () => {},
			setStageInset: () => {},
			setStageReserve: () => {},
			getContentBounds: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
			getLayoutTier: () => layout,
			zoomBy: () => {},
			zoomToFit: () => {},
			overlayContainer: {}
		} as unknown as Canvas;
		ui = UIController.create(edit, canvas, { selectionHandles: false });
	});

	afterEach(() => {
		jest.restoreAllMocks();
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
		delete (window as Partial<Window>).matchMedia;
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

	const ours = (): boolean | undefined => document.querySelector(".ss-text-toolbar")?.classList.contains("visible");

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
