/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { AreaButton } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import { AssetToolbar } from "@core/ui/asset-toolbar";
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
