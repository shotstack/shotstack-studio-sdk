/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import type { PluginLayouts } from "@core/layouts";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

describe("kit layouts", () => {
	let edit: Edit;
	let ui: UIController;
	let tier: LayoutTier;
	let landscape: boolean;
	let insets: Array<[boolean, string | undefined]>;
	let bounds: { left: number; right: number; top: number; bottom: number };
	const tierListeners = new Set<(next: LayoutTier) => void>();
	const layoutTier = {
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

	async function start(first: LayoutTier): Promise<void> {
		tier = first;
		landscape = false;
		insets = [];
		bounds = { left: 0, right: 100, top: 0, bottom: 100 };
		window.matchMedia = ((media: string) => ({
			media,
			get matches() {
				return media === "(orientation: landscape)" && landscape;
			},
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
			setStageInset: (docked: boolean, side?: string) => insets.push([docked, side]),
			setStageReserve: () => {},
			getContentBounds: () => bounds,
			getLayoutTier: () => layoutTier,
			zoomBy: () => {},
			zoomToFit: () => {},
			overlayContainer: {}
		} as unknown as Canvas;
		ui = UIController.create(edit, canvas, { selectionHandles: false });
	}

	afterEach(() => {
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
		delete (window as Partial<Window>).matchMedia;
	});

	const install = (name: string, layouts: PluginLayouts): void =>
		edit.use({ name, setup: ({ unstable_setLayout: setLayout }) => setLayout(layouts) });
	const root = (): HTMLElement => document.querySelector<HTMLElement>("[data-shotstack-studio]")!;
	const pane = (): HTMLElement | null => document.querySelector<HTMLElement>(".ss-properties");

	it("floats the toolbars at the bottom on desktop, and puts them back at the top with the kit's removal", async () => {
		await start("desktop");
		install("kit", { desktop: { toolbars: "bottom" } });
		const bottom = root().dataset["ssToolbars"];

		edit.removePlugin("kit");

		expect([bottom, root().dataset["ssToolbars"]]).toEqual(["bottom", undefined]);
	});

	it("leaves the root without the toolbars' edge once the controller goes", async () => {
		await start("desktop");
		install("kit", { desktop: { toolbars: "bottom" } });

		ui.dispose();

		expect(root().dataset["ssToolbars"]).toBeUndefined();
	});

	it("keeps the toolbars' edge to desktop, as the panel holds them on a touch screen", async () => {
		await start("touch-wide");
		install("kit", { "touch-wide": { toolbars: "bottom" } } as PluginLayouts);

		expect(root().dataset["ssToolbars"]).toBeUndefined();
	});

	it("docks the properties pane on a tablet's left, narrowing the stage from that side", async () => {
		await start("touch-wide");
		install("kit", { "touch-wide": { properties: "left" } });
		edit.selectClip(0, 0);

		expect([pane()?.dataset["position"], pane()?.dataset["side"], insets.at(-1)]).toEqual(["side", "left", [true, "left"]]);
	});

	it("returns a dragged toolbar to the edge the stylesheet gives it on a double click", async () => {
		await start("desktop");
		install("kit", { desktop: { toolbars: "bottom" } });
		edit.selectClip(0, 0);
		const toolbar = document.querySelector<HTMLElement>(".ss-text-toolbar")!;
		Object.assign(toolbar.style, { left: "40px", top: "300px", transform: "none" });

		toolbar.querySelector(".ss-toolbar-drag-handle")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

		expect([toolbar.style.left, toolbar.style.top, toolbar.style.transform]).toEqual(["", "", ""]);
	});

	it("opens a tablet's panel as a sheet when a kit puts it at the bottom", async () => {
		await start("touch-wide");
		install("kit", { "touch-wide": { properties: "bottom" } });
		edit.selectClip(0, 0);

		const done = pane()?.querySelector<HTMLElement>(".ss-properties-done");

		expect([pane()?.dataset["position"], pane()?.dataset["side"], done?.hidden, insets.at(-1)?.[0]]).toEqual(["bottom", undefined, false, false]);
	});

	it("keeps desktop's toolbars floating when a kit asks it for a properties panel", async () => {
		await start("desktop");
		install("kit", { desktop: { properties: "left" } } as PluginLayouts);
		edit.selectClip(0, 0);

		expect([pane(), insets]).toEqual([null, []]);
	});

	it("switches layouts as a resize crosses tiers", async () => {
		await start("desktop");
		landscape = true;
		install("kit", { desktop: { toolbars: "bottom" }, compact: { properties: "left" } });
		edit.selectClip(0, 0);
		const desktop = [root().dataset["ssToolbars"], !!pane()?.isConnected];

		setTier("compact");
		const phone = [root().dataset["ssToolbars"], pane()?.isConnected, pane()?.dataset["side"]];
		setTier("desktop");

		expect([desktop, phone, [root().dataset["ssToolbars"], !!pane()?.isConnected]]).toEqual([
			["bottom", false],
			[undefined, true, "left"],
			["bottom", false]
		]);
	});

	it("opens plugins' panels on the side the kit names", async () => {
		await start("desktop");
		edit.use({
			name: "kit",
			setup: ({ unstable_setLayout: setLayout, unstable_registerPanel: registerPanel }) => {
				setLayout({ desktop: { panels: "left" } });
				registerPanel({ id: "gallery", title: "Gallery", icon: "<svg></svg>", mount: () => {}, dispose: () => {} });
			}
		});

		document.querySelector<HTMLElement>('[data-button-id="kit:gallery"]')!.click();
		const dock = document.querySelector<HTMLElement>(".ss-panel")!;

		expect([dock.dataset["position"], dock.dataset["side"], insets.at(-1)]).toEqual(["side", "left", [true, "left"]]);
	});

	it("takes a later kit's choice field by field, and the earlier kit's back when the later one goes", async () => {
		await start("touch-wide");
		install("first", { "touch-wide": { properties: "left", panels: "left" } });
		install("second", { "touch-wide": { properties: "right" } });
		edit.selectClip(0, 0);
		const dock = (): string | undefined => document.querySelector<HTMLElement>(".ss-panel")?.dataset["side"];
		const both = [pane()?.dataset["side"], dock(), insets.at(-1)];

		edit.removePlugin("second");

		expect([both, [pane()?.dataset["side"], dock(), insets.at(-1)]]).toEqual([
			["right", "left", [true, "right"]],
			["left", "left", [true, "left"]]
		]);
	});

	it("drops only the removed kit's layout when two kits pass the same one", async () => {
		await start("touch-wide");
		const left: PluginLayouts = { "touch-wide": { properties: "left" } };
		install("first", left);
		install("second", { "touch-wide": { properties: "right" } });
		install("third", left);

		edit.removePlugin("third");

		expect(pane()?.dataset["side"]).toBe("right");
	});

	it("moves an open panel, and the room the stage leaves it, when a kit changes its side", async () => {
		await start("desktop");
		edit.use({
			name: "gallery",
			setup: ({ unstable_registerPanel: registerPanel }) =>
				registerPanel({ id: "gallery", title: "Gallery", icon: "<svg></svg>", mount: () => {}, dispose: () => {} })
		});
		document.querySelector<HTMLElement>('[data-button-id="gallery:gallery"]')!.click();
		const right = insets.at(-1);

		install("kit", { desktop: { panels: "left" } });

		expect([right, insets.at(-1), document.querySelector<HTMLElement>(".ss-panel")!.dataset["side"]]).toEqual([
			[true, "right"],
			[true, "left"],
			"left"
		]);
	});

	it("keeps a phone's panel along the bottom while it is taller than wide, whichever side a kit docks it to", async () => {
		await start("compact");
		install("kit", { compact: { properties: "left" } });
		edit.selectClip(0, 0);

		expect([pane()?.dataset["position"], pane()?.dataset["side"], insets.filter(([docked]) => docked)]).toEqual(["bottom", undefined, []]);
	});

	it("keeps the desktop sidebars on the stage beside a docked pane", async () => {
		await start("desktop");
		Object.defineProperty(root(), "clientWidth", { value: 1000 });
		bounds = { left: 380, right: 640, top: 0, bottom: 100 };
		root().style.setProperty("--ss-stage-inset-left", "370px");
		ui.updateToolbarPositions();
		const { left } = document.querySelector<HTMLElement>(".ss-asset-toolbar")!.style;
		root().style.removeProperty("--ss-stage-inset-left");
		root().style.setProperty("--ss-stage-inset", "370px");
		ui.updateToolbarPositions();

		expect([left, document.querySelector<HTMLElement>(".ss-canvas-toolbar")!.style.left]).toEqual(["382px", "570px"]);
	});
});
