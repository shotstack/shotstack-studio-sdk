/**
 * @jest-environment jsdom
 */
import type { AreaTool } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginAreas } from "@core/plugins";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";
import * as pixi from "pixi.js";

import standInCanvas from "./helpers/stand-in-canvas";

describe("plugin property tools", () => {
	let edit: Edit;
	let ui: UIController;
	let layoutTier: LayoutTier;
	const layout = {
		get tier() {
			return layoutTier;
		}
	};
	// Stands in for the canvas, which publishes its tier observer's tier
	const setTier = (next: LayoutTier): void => {
		layoutTier = next;
		edit.editorState.set({ tier: next });
	};

	async function start(tier?: LayoutTier): Promise<void> {
		if (tier) layoutTier = tier;
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "Hi" }, start: 0, length: 2 }] }] },
			output: { size: { width: 1280, height: 720 }, format: "mp4" }
		});
		await edit.load();
		if (tier) edit.editorState.set({ tier });
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => (tier ? layout : undefined) }), { selectionHandles: false });
	}

	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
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
	const off = (action: string): boolean =>
		[...document.querySelectorAll(`.ss-properties [data-action="${action}"]`)].every(control => control.closest("[hidden]"));
	const inView = <T extends Element = HTMLElement>(selector: string): T | null =>
		document.querySelector<T>(`.ss-properties .ss-plugin-tool:not([hidden]) ${selector}`);
	const typeText = (text: string): void => {
		const field = inView<HTMLTextAreaElement>("[data-text-edit-area]")!;
		field.value = text;
		field.dispatchEvent(new Event("input", { bubbles: true }));
	};

	it("adds a plugin's tool to the row of the clip types it lists, on a phone, and shows its view in place of our sections", async () => {
		await start("compact");
		const { element, item } = tool("Ease", ["text"]);
		install(areas => {
			areas.add("properties.tools", { ...item, id: "ease" } as AreaTool, "clip-toolbars:position");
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
		]).toEqual([
			["clip-toolbars:edit", "clip-toolbars:style", "clip-toolbars:animate", "acme:ease", "clip-toolbars:position", "clip-toolbars:timing"],
			true,
			[[0, 0]],
			true,
			"Ease"
		]);
	});

	it("shows a plugin's added tool on desktop beside our toolbar while a clip it applies to is selected, leaving replacements to the touch panel", async () => {
		await start();
		const { element, item } = tool("Ease", ["text"]);
		const look = tool("Look");
		install(areas => {
			areas.add("properties.tools", { ...item, id: "ease" } as AreaTool);
			areas.replace("properties.tools", "clip-toolbars:style", look.item);
		});
		edit.selectClip(0, 0);
		const shown = [visible(element), element.closest(".ss-properties") === null, item.show.mock.calls[0], visible(look.element)];
		document.querySelector<HTMLElement>('.ss-text-toolbar .ss-toolbar-mode-btn[data-mode="clip"]')!.click();
		const clipMode = visible(element);

		edit.clearSelection();

		expect([shown, clipMode, visible(element), item.hide.mock.calls.length > 0]).toEqual([[true, true, [0, 0], false], true, false, true]);
	});

	it("moves a plugin's tool view from beside our toolbar into the panel when the panel comes, mounting it once in each", async () => {
		await start("desktop");
		const { element, item } = tool("Ease");
		install(areas => areas.add("properties.tools", { ...item, id: "ease" } as AreaTool));
		edit.selectClip(0, 0);
		const desktop = [visible(element), !!element.closest(".ss-properties")];

		setTier("compact");
		press("acme:ease");

		expect([desktop, [visible(element), !!element.closest(".ss-properties"), item.mount.mock.calls.length, item.dispose.mock.calls.length]]).toEqual([
			[true, false],
			[true, true, 2, 1]
		]);
	});

	it("keeps a replacement for one clip type mounted beside the plugin's replacement for another as the tools change", async () => {
		await start("compact");
		const text = tool("Look", ["text"]);
		install(areas => {
			areas.replace("properties.tools", "clip-toolbars:style", text.item);
			areas.replace("properties.tools", "clip-toolbars:style", tool("Grade", ["video"]).item);
		});
		edit.selectClip(0, 0);
		press("clip-toolbars:style");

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

		expect([row(), item.dispose.mock.calls.length, element.isConnected]).toEqual([
			["clip-toolbars:edit", "clip-toolbars:style", "clip-toolbars:animate", "clip-toolbars:position", "clip-toolbars:timing"],
			1,
			false
		]);
	});

	it("lets a plugin remove, move and replace our tools, the replacement showing its own view and label", async () => {
		await start("compact");
		const { element, item } = tool("Look");
		install(areas => {
			areas.remove("properties.tools", "clip-toolbars:animate");
			areas.move("properties.tools", "clip-toolbars:timing", "clip-toolbars:edit");
			areas.replace("properties.tools", "clip-toolbars:style", item);
		});
		edit.selectClip(0, 0);
		const tools = [row(), labels()];

		press("clip-toolbars:style");
		edit.use({
			name: "other",
			setup: ({ unstable_areas: areas }) => areas.add("properties.tools", { ...tool("Grade").item, id: "grade" } as AreaTool)
		});

		expect([tools, visible(element) && item.dispose.mock.calls.length === 0, off("bold"), off("text-edit-toggle")]).toEqual([
			[
				["clip-toolbars:timing", "clip-toolbars:edit", "clip-toolbars:style", "clip-toolbars:position"],
				["Timing", "Edit text", "Look", "Position"]
			],
			true,
			true,
			true
		]);
	});

	it("gives each of our tools a view of its own on a phone", async () => {
		await start("compact");
		edit.selectClip(0, 0);

		press("clip-toolbars:style");

		const shown = [...document.querySelectorAll(".ss-properties .ss-plugin-tool:not([hidden])")];
		expect([
			shown.map(view => !!view.querySelector('[data-action="bold"]')),
			document.querySelectorAll(".ss-properties [data-ss-off]").length
		]).toEqual([[true], 0]);
	});

	it("shows a plugin's view in place of the tool of ours it replaces, and our other tools' views beside it", async () => {
		await start("compact");
		const look = tool("Look");
		install(areas => areas.replace("properties.tools", "clip-toolbars:style", look.item));
		edit.selectClip(0, 0);
		press("clip-toolbars:style");
		const replaced = [labels(), visible(look.element), inView('[data-action="bold"]')];

		press("clip-toolbars:animate");

		expect([replaced, visible(look.element), !!inView('[data-action="transition-toggle"]')]).toEqual([
			[["Edit text", "Look", "Animate", "Position", "Timing"], true, null],
			false,
			true
		]);
	});

	it("shows a plugin's text toolbar on desktop while phones keep our tool views", async () => {
		await start("desktop");
		const kit = tool("Kit");
		install(areas => areas.replace("toolbar.text", "text", kit.item));
		edit.selectClip(0, 0);
		const desktop = [kit.item.show.mock.calls, !!document.querySelector(".ss-text-toolbar.visible")];
		kit.item.show.mockClear();

		setTier("compact");
		press("clip-toolbars:style");

		expect([desktop, kit.item.show.mock.calls, !!inView('.ss-text-toolbar [data-action="bold"]')]).toEqual([[[[0, 0]], false], [], true]);
	});

	describe("text typed in the edit tool", () => {
		beforeEach(() => jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics));

		it("applies to its clip after a switch to another tool", async () => {
			await start("compact");
			edit.selectClip(0, 0);
			press("clip-toolbars:edit");
			jest.useFakeTimers();
			typeText("Hello there");

			press("clip-toolbars:style");
			await jest.advanceTimersByTimeAsync(1000);

			expect(edit.getResolvedClip(0, 0)?.asset).toMatchObject({ text: "Hello there" });
		});

		it("applies to its clip after the tier goes from compact to touch-wide", async () => {
			await start("compact");
			edit.selectClip(0, 0);
			press("clip-toolbars:edit");
			jest.useFakeTimers();
			typeText("Hello there");

			setTier("touch-wide");
			await jest.advanceTimersByTimeAsync(1000);

			expect(edit.getResolvedClip(0, 0)?.asset).toMatchObject({ text: "Hello there" });
		});
	});
});
