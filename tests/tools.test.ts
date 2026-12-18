/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { AreaTool } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginAreas } from "@core/plugins";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

describe("plugin property tools", () => {
	let edit: Edit;
	let ui: UIController;
	let layoutTier: LayoutTier;
	const tierListeners = new Set<(next: LayoutTier) => void>();
	const layout = {
		get tier() {
			return layoutTier;
		},
		subscribe: (listener: (next: LayoutTier) => void) => {
			tierListeners.add(listener);
			return () => tierListeners.delete(listener);
		}
	};
	const setTier = (next: LayoutTier): void => {
		layoutTier = next;
		tierListeners.forEach(listener => listener(next));
	};

	async function start(tier?: LayoutTier): Promise<void> {
		if (tier) layoutTier = tier;
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "Hi" }, start: 0, length: 2 }] }] },
			output: { size: { width: 1280, height: 720 }, format: "mp4" }
		});
		await edit.load();
		if (tier)
			window.matchMedia = ((media: string) => ({
				media,
				matches: false,
				addEventListener: () => {},
				removeEventListener: () => {}
			})) as unknown as typeof window.matchMedia;
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		const canvas = {
			setUIController: () => {},
			setStageInset: () => {},
			setStageReserve: () => {},
			getContentBounds: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
			getLayoutTier: () => (tier ? layout : undefined),
			zoomBy: () => {},
			zoomToFit: () => {},
			overlayContainer: {}
		} as unknown as Canvas;
		ui = UIController.create(edit, canvas, { selectionHandles: false });
	}

	afterEach(() => {
		jest.restoreAllMocks();
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
		delete (window as Partial<Window>).matchMedia;
	});

	function tool(label: string, types?: string[]) {
		const element = document.createElement("div");
		const item = {
			label,
			icon: "<svg></svg>",
			types,
			mount: jest.fn((container: HTMLElement) => container.append(element)),
			show: jest.fn(),
			hide: jest.fn(),
			dispose: jest.fn()
		};
		return { element, item };
	}

	function install(change: (areas: PluginAreas) => void): void {
		edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => change(areas) });
	}

	const row = (): string[] => [...document.querySelectorAll<HTMLElement>(".ss-properties-tool")].map(button => button.dataset["tool"]!);
	const labels = (): string[] => [...document.querySelectorAll(".ss-properties-tool span")].map(label => label.textContent!);
	const press = (id: string): void => document.querySelector<HTMLElement>(`.ss-properties-tool[data-tool="${id}"]`)!.click();
	const visible = (element: HTMLElement): boolean => element.isConnected && !element.closest("[hidden]");
	const off = (action: string): boolean => !!document.querySelector(`.ss-properties [data-action="${action}"]`)?.closest("[data-ss-off]");

	it("adds a plugin's tool to the row of the clip types it lists, on a phone, and shows its view in place of our sections", async () => {
		await start("compact");
		const { element, item } = tool("Ease", ["text"]);
		install(areas => {
			areas.add("properties.tools", { ...item, id: "ease" } as AreaTool, "position");
			areas.add("properties.tools", { ...tool("Grade", ["video"]).item, id: "grade" } as AreaTool);
		});
		edit.selectClip(0, 0);
		const tools = row();

		press("acme:ease");

		expect([
			tools,
			visible(element),
			item.show.mock.calls,
			off("text-edit-toggle"),
			document.querySelector(".ss-properties")?.getAttribute("aria-label")
		]).toEqual([["edit", "style", "animate", "acme:ease", "position", "timing"], true, [[0, 0]], true, "Ease"]);
	});

	it("shows a plugin's added tool on desktop beside our toolbar while a clip it applies to is selected, leaving replacements to the touch panel", async () => {
		await start();
		const { element, item } = tool("Ease", ["text"]);
		const look = tool("Look");
		install(areas => {
			areas.add("properties.tools", { ...item, id: "ease" } as AreaTool);
			areas.replace("properties.tools", "style", look.item);
		});
		edit.selectClip(0, 0);
		const shown = [visible(element), element.closest(".ss-properties") === null, item.show.mock.calls[0], visible(look.element)];
		document.querySelector<HTMLElement>('.ss-text-toolbar .ss-toolbar-mode-btn[data-mode="clip"]')!.click();
		const clipMode = visible(element);

		edit.clearSelection();

		expect([shown, clipMode, visible(element), item.hide.mock.calls.length > 0]).toEqual([[true, true, [0, 0], false], true, false, true]);
	});

	it("moves a plugin's tool view from beside our toolbar into the panel when the panel comes", async () => {
		await start("desktop");
		const { element, item } = tool("Ease");
		install(areas => areas.add("properties.tools", { ...item, id: "ease" } as AreaTool));
		edit.selectClip(0, 0);
		const desktop = [visible(element), !!element.closest(".ss-properties")];

		setTier("compact");
		press("acme:ease");

		expect([desktop, [visible(element), !!element.closest(".ss-properties"), item.mount.mock.calls.length]]).toEqual([
			[true, false],
			[true, true, 1]
		]);
	});

	it("keeps a replacement for one clip type mounted beside the plugin's replacement for another as the tools change", async () => {
		await start("compact");
		const text = tool("Look", ["text"]);
		install(areas => {
			areas.replace("properties.tools", "style", text.item);
			areas.replace("properties.tools", "style", tool("Grade", ["video"]).item);
		});
		edit.selectClip(0, 0);
		press("style");

		edit.use({
			name: "other",
			setup: ({ unstable_areas: areas }) => areas.add("properties.tools", { ...tool("Ease").item, id: "ease" } as AreaTool)
		});

		expect([visible(text.element), text.item.mount.mock.calls.length, text.item.dispose.mock.calls.length]).toEqual([true, 1, 0]);
	});

	it("takes a plugin's tool away with the plugin, disposing its view", async () => {
		await start("compact");
		const { element, item } = tool("Ease");
		install(areas => areas.add("properties.tools", { ...item, id: "ease" } as AreaTool));
		edit.selectClip(0, 0);
		press("acme:ease");

		edit.removePlugin("acme");

		expect([row(), item.dispose.mock.calls.length, element.isConnected]).toEqual([["edit", "style", "animate", "position", "timing"], 1, false]);
	});

	it("lets a plugin remove, move and replace our tools, the replacement showing its own view and label", async () => {
		await start("compact");
		const { element, item } = tool("Look");
		install(areas => {
			areas.remove("properties.tools", "animate");
			areas.move("properties.tools", "timing", "edit");
			areas.replace("properties.tools", "style", item);
		});
		edit.selectClip(0, 0);
		const tools = [row(), labels()];

		press("style");
		edit.use({
			name: "other",
			setup: ({ unstable_areas: areas }) => areas.add("properties.tools", { ...tool("Grade").item, id: "grade" } as AreaTool)
		});

		expect([tools, visible(element) && item.dispose.mock.calls.length === 0, off("bold"), off("text-edit-toggle")]).toEqual([
			[
				["timing", "edit", "style", "position"],
				["Timing", "Edit text", "Look", "Position"]
			],
			true,
			true,
			true
		]);
	});
});
