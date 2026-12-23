/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { AreaTool } from "@core/areas";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginAreas, StudioPlugin } from "@core/plugins";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController, type UIControllerOptions } from "@core/ui/ui-controller";
import type { Container } from "pixi.js";

import standInCanvas from "./helpers/stand-in-canvas";
import { frames, mountStudio } from "./helpers/studio-canvas";

/** Each of our pieces, and whether it shows. The handles draw on the canvas and the markers on a timeline, neither in the DOM here. */
const PIECES: [name: string, shows: (root: HTMLElement, edit: Edit) => boolean][] = [
	["selection-handles", (_root, edit) => edit.canvasOverlays.items().length > 0],
	["keyframe-markers", (_root, edit) => edit.clipDecorations.items().length > 0],
	["merge-fields", root => root.querySelector('[data-section="merge-fields:variables"]') !== null],
	["asset-buttons", root => root.querySelector(".ss-asset-toolbar") !== null],
	["canvas-settings", root => root.querySelector(".ss-canvas-toolbar") !== null],
	["canvas-zoom", root => root.querySelector(".ss-canvas-zoom") !== null],
	[
		"properties-panel",
		(root, edit) => {
			edit.areas.setLayout({ desktop: { properties: "right" } });
			return root.querySelector(".ss-properties") !== null;
		}
	],
	["panel-dock", root => root.querySelector(".ss-panel") !== null]
];

let edit: Edit;
let ui: UIController | undefined;
let canvas: Canvas | undefined;

/** Marks the page while it is installed */
const stub = (name: string): StudioPlugin => ({
	name,
	setup: ({ signal }) => {
		const mark = document.body.appendChild(document.createElement("i"));
		mark.className = "acme-stub";
		signal.addEventListener("abort", () => mark.remove());
	}
});
const stubbed = () => document.querySelector(".acme-stub") !== null;
const kit = (name: string): StudioPlugin => ({ name: "acme-kit", setup: ({ unstable_replace }) => unstable_replace(name, stub(`acme-${name}`)) });

afterEach(() => {
	ui?.dispose();
	canvas?.dispose();
	edit.dispose();
	ui = undefined;
	canvas = undefined;
	document.body.innerHTML = "";
});

describe("our pieces", () => {
	let root: HTMLElement;

	beforeEach(() => {
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		root = document.querySelector<HTMLElement>("[data-shotstack-studio]")!;
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { format: "mp4", size: { width: 1280, height: 720 } }
		});
	});

	/** Our editor over a stand-in canvas, which publishes its tier as the canvas does */
	const open = (options: UIControllerOptions = { mergeFields: true }, tier: LayoutTier = "desktop"): void => {
		edit.editorState.set({ tier });
		ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => ({ tier }) }), options);
	};
	// The edit writes the selection before it tells anyone
	const select = (): void => {
		edit.editorState.set({ selection: [edit.getClipId(0, 0)!], heldTool: null });
		edit.getInternalEvents().emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex: 0 } as never);
	};
	/** A plugin's view of the areas */
	const reader = (): PluginAreas => {
		let areas: PluginAreas | undefined;
		edit.use({
			name: "acme-reader",
			setup: ({ unstable_areas: read }) => {
				areas = read;
			}
		});
		return areas!;
	};
	const ids = (items: { id: string }[]) => items.map(({ id }) => id);
	const panelRow = () => [...root.querySelectorAll(".ss-properties-tool")].map(tool => tool.textContent);

	it.each(PIECES)("removes, replaces and restores %s", (name, shows) => {
		open();
		const installed = shows(root, edit);
		edit.use(kit(name));
		const replaced = [shows(root, edit), stubbed()];
		edit.removePlugin(`acme-${name}`);
		const restored = [shows(root, edit), stubbed()];
		edit.removePlugin(name);

		expect([installed, replaced, restored, shows(root, edit)]).toEqual([true, [false, true], [true, false], false]);
	});

	it.each(PIECES)("a plugin installed first under %s holds ours back until it leaves", (name, shows) => {
		edit.use(kit(name));
		open();
		const held = [shows(root, edit), stubbed()];
		edit.removePlugin("acme-kit");

		expect([held, [shows(root, edit), stubbed()]]).toEqual([
			[false, true],
			[true, false]
		]);
	});

	describe("taken out of `canvas` by a plugin that then leaves", () => {
		const PARTS = [".ss-properties", ".ss-properties-launcher", ".ss-panel"];
		const count = () => PARTS.map(part => root.querySelectorAll(part).length);
		const takeOut = (): void => {
			edit.use({
				name: "acme-bare",
				setup: ({ unstable_areas: areas }) => ["properties-panel:panel", "panel-dock:dock"].forEach(id => areas.remove("canvas", id))
			});
		};

		it.each<[LayoutTier, number[]]>([
			["compact", [1, 1, 1]],
			["touch-wide", [1, 0, 1]]
		])("our panel and dock come back once each on %s, and leave nothing once disposed", (tier, ours) => {
			open({}, tier);
			select();
			const before = count();
			takeOut();
			const out = [count(), edit.roomClaims.items().filter(({ px }) => px === 296).length, edit.editorState.get().tool];
			edit.removePlugin("acme-bare");
			const back = count();
			ui?.dispose();

			expect([before, out, back, count()]).toEqual([ours, [[0, 0, 0], 0, null], ours, [0, 0, 0]]);
		});

		it.each<LayoutTier>(["compact", "touch-wide"])("leaves nothing on %s when the UI goes while they are out", tier => {
			open({}, tier);
			select();
			takeOut();
			ui?.dispose();

			expect(count()).toEqual([0, 0, 0]);
		});

		it("a tool still opens the sheet from the launcher on a phone", () => {
			open({}, "compact");
			select();
			takeOut();
			edit.removePlugin("acme-bare");

			root.querySelector<HTMLButtonElement>('.ss-properties-launcher [data-tool="timing"]')!.click();

			const sheet = root.querySelector<HTMLElement>(".ss-properties")!;
			expect([sheet.hidden, sheet.querySelector(".ss-plugin-tool:not([hidden]) > .ss-clip-toolbar.visible") !== null]).toEqual([false, true]);
		});
	});

	it("a plugin that replaces `properties-panel` renders our tool views through the area read", () => {
		open({}, "touch-wide");
		const host = root.appendChild(document.createElement("div"));
		let read: string[] = [];
		edit.use({
			name: "acme-kit",
			setup: ({ unstable_replace }) =>
				unstable_replace("properties-panel", {
					name: "acme-panel",
					setup: ({ unstable_areas: areas }) => {
						const tools = areas.items<AreaTool>("properties.tools", { type: "image" });
						read = ids(tools);
						tools[0]!.mount(host);
						tools[0]!.show?.(0, 0);
					}
				})
		});

		expect([read, host.querySelector(".ss-media-toolbar.visible") !== null, root.querySelector(".ss-properties")]).toEqual([
			["fit", "animate", "position", "timing"],
			true,
			null
		]);
	});

	it('on desktop with `properties: "right"`, docks our panel right, and a replacement reads our tool views by clip type', () => {
		open({});
		edit.areas.setLayout({ desktop: { properties: "right" } });
		select();
		const pane = root.querySelector<HTMLElement>(".ss-properties");
		const docked = [pane?.dataset["side"], pane?.hidden, edit.roomClaims.items(), panelRow()];
		let read: unknown[] = [];

		edit.use({
			name: "acme-kit",
			setup: ({ unstable_replace }) =>
				unstable_replace("properties-panel", {
					name: "acme-panel",
					setup: ({ unstable_areas: areas }) => {
						read = ["image", "text"].map(type => areas.items<AreaTool>("properties.tools", { type }).map(({ id, mount }) => [id, typeof mount]));
					}
				})
		});

		expect(docked).toEqual(["right", false, [{ side: "right", px: 296 }], ["Fit", "Animate", "Position", "Timing"]]);
		expect(read).toEqual([
			["fit", "animate", "position", "timing"].map(id => [id, "function"]),
			["edit", "style", "animate", "position", "timing"].map(id => [id, "function"])
		]);
		expect([root.querySelector(".ss-properties"), edit.roomClaims.items()]).toEqual([null, []]);
	});

	it('on desktop with the default layout, `items("properties.tools")` holds no tools of ours', () => {
		open();
		select();
		const areas = reader();

		expect([areas.items("properties.tools"), areas.items("properties.tools", { type: "image" }), root.querySelector(".ss-properties")]).toEqual([
			[],
			[],
			null
		]);
	});

	it.each([false, true])("keeps every area ours fill in its default order, with merge fields %s", mergeFields => {
		open({ mergeFields });
		const ours = ["canvas-settings:settings", "canvas-zoom:zoom", "asset-buttons:assets", "properties-panel:panel", "panel-dock:dock"];
		const merge = mergeFields
			? {
					sections: ["merge-fields:advanced"],
					"canvas.settings": ["merge-fields:variables"],
					fields: ["merge-fields:labels"],
					completions: ["merge-fields:fields"]
				}
			: {};
		const touch = {
			canvas: ours.filter(id => id !== "canvas-zoom:zoom"),
			"canvas.strip": ["canvas-zoom:zoom"],
			"properties.settings": ["canvas-settings:settings"],
			// Prompt waits for a clip that can be generated
			"properties.tools": ["edit", "style", "volume", "fade", "duck", "fit", "animate", "source", "position", "timing"],
			...merge
		};
		const AREAS = [
			"canvas.buttons",
			"canvas.assets",
			"canvas",
			"canvas.strip",
			"properties.settings",
			"properties.tools",
			"modes",
			"sections",
			"canvas.settings",
			"fields",
			"completions"
		];
		const shown = (tier: LayoutTier) =>
			Object.fromEntries(AREAS.map(area => [area, ids(edit.areas.items(area, [], tier))]).filter(([, items]) => items.length > 0));

		expect({ desktop: shown("desktop"), "touch-wide": shown("touch-wide"), compact: shown("compact") }).toEqual({
			desktop: { canvas: ours, "properties.settings": ["canvas-settings:settings"], ...merge },
			"touch-wide": touch,
			compact: touch
		});
	});

	it("keeps a tool that a kit installed first removes out of our panel once a layout docks one", () => {
		edit.use({ name: "acme-kit", setup: ({ unstable_areas: areas }) => areas.remove("properties.tools", "timing") });
		open({});
		select();
		const undocked = root.querySelector(".ss-properties");

		edit.areas.setLayout({ desktop: { properties: "right" } });

		expect([undocked, panelRow(), ids(reader().items("properties.tools", { type: "image" }))]).toEqual([
			null,
			["Fit", "Animate", "Position"],
			["fit", "animate", "position"]
		]);
	});

	it("`minimal()` installs none of our pieces", () => {
		ui = UIController.minimal(edit);

		expect(["generation", ...PIECES.map(([name]) => name)].filter(name => edit.plugins.has(name))).toEqual([]);
	});

	it("`selectionHandles: false` leaves the handles out", () => {
		open({ selectionHandles: false });

		expect(edit.plugins.has("selection-handles")).toBe(false);
	});
});

describe("our selection handles", () => {
	it("draw on the selected clip, above an overlay installed after them", async () => {
		({ edit, canvas } = await mountStudio());
		ui = UIController.create(edit, canvas);
		let later: Container | undefined;
		edit.use({
			name: "acme-guides",
			setup: ({ unstable_registerCanvasOverlay }) =>
				unstable_registerCanvasOverlay({
					mount: layer => {
						later = layer;
					}
				})
		});
		edit.selectClip(0, 0);
		frames(canvas, 1);
		const { overlayContainer } = canvas;
		overlayContainer.sortChildren();
		const top = overlayContainer.children.at(-1)!;
		// The outline with its handles shows; the other selected clips' outlines, the focus glow and the size label don't
		const shown = top.children.filter(part => part.visible).length;

		expect([top === later, shown]).toEqual([false, 1]);
	});
});
