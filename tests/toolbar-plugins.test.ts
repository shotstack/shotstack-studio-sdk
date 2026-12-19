/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { AreaMode } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginAreas } from "@core/plugins";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

describe("plugins adding to our toolbars", () => {
	let edit: Edit;
	let ui: UIController;

	async function start(tier?: LayoutTier): Promise<void> {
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
			getLayoutTier: () => (tier ? { tier, subscribe: () => () => {} } : undefined),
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

	function view(label: string, types?: string[]) {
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

	const visible = (element: Element): boolean => element.isConnected && !element.closest("[hidden]");
	const shown = (bar: string): boolean => !!document.querySelector(bar)?.classList.contains("visible");
	const modes = (bar: string): string[] =>
		[...document.querySelectorAll<HTMLElement>(`${bar} .ss-toolbar-mode-btn:not([hidden])`)].map(button => button.dataset["mode"]!);
	const pick = (bar: string, mode: string): void =>
		[...document.querySelectorAll<HTMLElement>(`${bar} .ss-toolbar-mode-btn`)].find(button => button.dataset["mode"] === mode)!.click();
	const row = (): string[] => [...document.querySelectorAll<HTMLElement>(".ss-properties-tool")].map(button => button.dataset["tool"]!);

	describe("modes", () => {
		it("adds a plugin's mode to the switch for the clip types it lists, and shows its view in place of our toolbar while picked", async () => {
			await start();
			const ease = view("Ease", ["text"]);
			install(areas => {
				areas.add("modes", { ...ease.item, id: "ease" } as AreaMode);
				areas.add("modes", { ...view("Grade", ["video"]).item, id: "grade" } as AreaMode);
			});
			edit.selectClip(0, 0);
			const offered = modes(".ss-text-toolbar");

			pick(".ss-text-toolbar", "acme:ease");
			const picked = [shown(".ss-text-toolbar"), visible(ease.element), modes(".ss-mode-toolbar.visible"), ease.item.show.mock.calls];
			pick(".ss-mode-toolbar", "asset");

			expect([offered, picked, shown(".ss-text-toolbar"), visible(ease.element)]).toEqual([
				["asset", "clip", "acme:ease"],
				[false, true, ["asset", "clip", "acme:ease"], [[0, 0]]],
				true,
				false
			]);
		});

		it("cycles through a plugin's mode with the backtick key", async () => {
			await start();
			install(areas => areas.add("modes", { ...view("Ease").item, id: "ease" } as AreaMode));
			edit.selectClip(0, 0);
			const press = (): string | null => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "`" }));
				return document.querySelector(".ss-text-toolbar .ss-toolbar-mode-toggle")!.getAttribute("data-mode");
			};

			expect([press(), press(), press()]).toEqual(["clip", "acme:ease", "asset"]);
		});

		it("lets a plugin remove one of our modes from the switch", async () => {
			await start();
			install(areas => areas.remove("modes", "clip"));
			edit.selectClip(0, 0);

			expect(modes(".ss-text-toolbar")).toEqual(["asset"]);
		});

		it("lists a plugin's mode first in the panel's tool row on a phone, where picking it shows its view in place of our sections", async () => {
			await start("compact");
			const ease = view("Ease", ["text"]);
			install(areas => areas.add("modes", { ...ease.item, id: "ease" } as AreaMode));
			edit.selectClip(0, 0);
			const tools = row();

			document.querySelector<HTMLElement>('.ss-properties-tool[data-tool="acme:ease"]')!.click();

			expect([tools, visible(ease.element), !!ease.element.closest(".ss-properties"), ease.item.show.mock.calls]).toEqual([
				["acme:ease", "edit", "style", "animate", "position", "timing"],
				true,
				true,
				[[0, 0]]
			]);
		});

		it("takes a removed plugin's mode out of the switch, disposing its view, and returns the toolbar to asset", async () => {
			await start();
			const ease = view("Ease");
			install(areas => areas.add("modes", { ...ease.item, id: "ease" } as AreaMode));
			edit.selectClip(0, 0);
			pick(".ss-text-toolbar", "acme:ease");

			edit.removePlugin("acme");

			expect([modes(".ss-text-toolbar"), ease.item.dispose.mock.calls.length, shown(".ss-text-toolbar"), shown(".ss-mode-toolbar")]).toEqual([
				["asset", "clip"],
				1,
				true,
				false
			]);
		});
	});
});
