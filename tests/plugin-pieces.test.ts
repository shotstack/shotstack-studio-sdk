/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import { type AreaTool, type AreaView, OUR_OWNERS } from "@core/areas";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginAreas, StudioPlugin } from "@core/plugins";
import { assetButtons } from "@core/ui/asset-buttons-plugin";
import { canvasSettings } from "@core/ui/canvas-settings-plugin";
import { canvasZoom } from "@core/ui/canvas-zoom-plugin";
import { clipToolbars } from "@core/ui/clip-toolbars-plugin";
import type { LayoutTier } from "@core/ui/layout-tier";
import { panelDock } from "@core/ui/panel-dock-plugin";
import { propertiesPanel } from "@core/ui/properties-panel-plugin";
import { UIController, type UIControllerOptions } from "@core/ui/ui-controller";
import { Timeline } from "@timeline/timeline";
import type { Container } from "pixi.js";

import { transport } from "../src/index";

import standInCanvas from "./helpers/stand-in-canvas";
import { frames, mountStudio } from "./helpers/studio-canvas";

// The edit's clips
const IMAGE = 0;
const TEXT = 1;
const TO_GENERATE = 2;

/** Each of our pieces, and whether it shows. The handles draw on the canvas and the markers on a timeline, neither in the DOM here. The clip menu shows on a right click. */
const PIECES: [name: string, shows: (root: HTMLElement, edit: Edit) => boolean][] = [
	["selection-handles", (_root, edit) => edit.canvasOverlays.items().length > 0],
	["keyframe-markers", (_root, edit) => edit.clipDecorations.items().length > 0],
	["merge-fields", root => root.querySelector('[data-section="merge-fields:variables"]') !== null],
	[
		"generation",
		(root, made) => {
			made.editorState.set({ selection: [made.getClipId(0, TO_GENERATE)!] });
			made.getInternalEvents().emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex: TO_GENERATE } as never);
			return root.querySelector(".ss-generate-toolbar.visible") !== null;
		}
	],
	["asset-buttons", root => root.querySelector(".ss-asset-toolbar") !== null],
	["canvas-settings", root => root.querySelector(".ss-canvas-toolbar") !== null],
	["canvas-zoom", root => root.querySelector(".ss-canvas-zoom") !== null],
	["clip-toolbars", root => root.querySelector(".ss-text-toolbar") !== null],
	[
		"properties-panel",
		(root, edit) => {
			edit.areas.setLayout({ desktop: { properties: "right" } });
			return root.querySelector(".ss-properties") !== null;
		}
	],
	["panel-dock", root => root.querySelector(".ss-panel") !== null],
	["transport", root => root.querySelector(".ss-timeline-toolbar") !== null],
	["action-bar", root => root.querySelector(".ss-action-bar") !== null],
	[
		"clip-menu",
		root => {
			root.querySelector(".ss-timeline-tracks .ss-clip")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
			const open = document.querySelector(".ss-clip-context-menu") !== null;
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
			return open;
		}
	]
];

let edit: Edit;
let ui: UIController | undefined;
let timeline: Timeline | undefined;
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
	timeline?.dispose();
	ui?.dispose();
	canvas?.dispose();
	edit.dispose();
	jest.restoreAllMocks();
	ui = undefined;
	timeline = undefined;
	canvas = undefined;
	document.body.innerHTML = "";
});

describe("our pieces", () => {
	let root: HTMLElement;
	const newEdit = () =>
		new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 },
							{ asset: { type: "text", text: "Hi" }, start: 1, length: 1 },
							// Still to generate
							{ asset: { type: "image", prompt: "A harbour at dusk" }, start: 2, length: 1 }
						]
					}
				]
			},
			output: { format: "mp4", size: { width: 1280, height: 720 } }
		});

	beforeEach(() => {
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		root = document.querySelector<HTMLElement>("[data-shotstack-studio]")!;
		edit = newEdit();
	});

	/** Our editor over a stand-in canvas, which publishes its tier as the canvas does */
	const open = (options: UIControllerOptions = { mergeFields: true }, tier: LayoutTier = "desktop"): void => {
		edit.editorState.set({ tier });
		ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => ({ tier: edit.editorState.get().tier }) }), options);
	};
	/** With a timeline too, as an app opens both, its action bar shown on desktop. Its load is done by the time it returns. */
	const openAll = (): void => {
		open();
		timeline = new Timeline(edit, root.appendChild(document.createElement("div")), { actionBar: "always" });
		timeline.load();
	};
	// The edit writes the selection before it tells anyone
	const select = (clipIndex = IMAGE): void => {
		edit.editorState.set({ selection: [edit.getClipId(0, clipIndex)!], heldTool: null });
		edit.getInternalEvents().emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex } as never);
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
	/** Our tools' ids, by name */
	const tools = (...names: string[]) => names.map(name => `clip-toolbars:${name}`);
	const panelRow = () => [...root.querySelectorAll(".ss-properties-tool")].map(tool => tool.textContent);
	const pressTool = (id: string) => root.querySelector<HTMLElement>(`.ss-properties-tool[data-tool="${id}"]`)?.click();
	/** A plugin's bar, which shows and hides as ours do */
	const plainBar = () => {
		const element = document.createElement("div");
		element.className = "acme-bar";
		const view: Omit<AreaView, "id"> = {
			mount: container => container.prepend(element),
			show: () => element.classList.add("visible"),
			hide: () => element.classList.remove("visible"),
			dispose: () => element.remove()
		};
		return { element, view };
	};
	const TEXT_BAR = "ss-toolbar ss-text-toolbar visible";
	const IMAGE_BAR = "ss-media-toolbar visible";
	const PLUGIN_BAR = "acme-bar visible";
	const shownBars = () => [...root.querySelectorAll(":scope > .visible")].map(({ className }) => className);

	it.each(PIECES)("removes, replaces and restores %s", (name, shows) => {
		openAll();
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
		openAll();
		const held = [shows(root, edit), stubbed()];
		edit.removePlugin("acme-kit");

		expect([held, [shows(root, edit), stubbed()]]).toEqual([
			[false, true],
			[true, false]
		]);
	});

	it.each(
		(["desktop", "touch-wide", "compact"] as const).flatMap(tier =>
			[assetButtons, canvasSettings, canvasZoom, clipToolbars, propertiesPanel, panelDock].map((make): [string, LayoutTier, () => StudioPlugin] => [
				make().name,
				tier,
				make
			])
		)
	)("puts %s back where it was among the canvas's parts, used again on %s", (name, tier, make) => {
		edit.areas.setLayout({ desktop: { properties: "right" } });
		open({}, tier);
		const order = () => [...root.children].map(({ className }) => className);
		const before = order();
		edit.removePlugin(name);
		const without = order();
		edit.use(make());

		// Zoom sits in the strip on a touch screen
		expect([without.length < before.length, order()]).toEqual([name !== "canvas-zoom" || tier === "desktop", before]);
	});

	it("a host's own `transport()` draws what the timeline's did", () => {
		openAll();
		const header = () => root.querySelector(".ss-timeline-header")!.innerHTML;
		const before = header();
		edit.removePlugin("transport");
		const without = header();
		edit.use(transport());

		expect([without === before, header() === before]).toEqual([false, true]);
	});

	it.each<[control: string, action: string, press: string | (() => void)]>([
		["Done on a plugin's panel", "panel.close", ".ss-panel-done"],
		["the mode switch", "toolbar.mode", ".visible .ss-toolbar-mode-btn[data-mode='clip']"],
		["its key", "toolbar.mode", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "`" }))],
		["an opacity keyframe", "keyframe.add", ".visible [data-opacity-keyframe]"],
		["Play", "playback.toggle", ".ss-play-btn"],
		["a step back", "playhead.step", "[data-action='skip-back']"],
		["a step on", "playhead.step", "[data-action='skip-forward']"],
		["the timeline's zoom", "timeline.zoom", "[data-action='zoom-in']"],
		["the tool a clip opens on", "properties.tool", () => select(TO_GENERATE)],
		["the mode it opens on", "toolbar.mode", () => select(TO_GENERATE)],
		[
			"a merge field's Remove",
			"merge.remove",
			() =>
				['[data-section="merge-fields:variables"]', ".ss-variable-item button"].forEach(button => root.querySelector<HTMLElement>(button)!.click())
		]
	])("log what a plugin throws around %s", async (_, action, press) => {
		edit = new Edit({ ...newEdit().getEdit(), merge: [{ find: "NAME", replace: "Bo" }] });
		openAll();
		select();
		edit.use({
			name: "acme-throws",
			setup: ({ unstable_actions: actions, unstable_registerPanel: registerPanel }) => {
				registerPanel({ id: "gallery", title: "Gallery", icon: "", mount: () => {}, dispose: () => {} });
				actions.wrap(action, inner => ({
					...inner,
					run: () => {
						throw new Error("Broken wrapper");
					}
				}));
			}
		});
		await edit.actions.run("panel.open", { id: "acme-throws:gallery" });
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		if (typeof press === "string") root.querySelector<HTMLElement>(press)!.click();
		else press();
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});

		// Selecting a clip can ask for its tool twice
		expect(new Set(error.mock.calls.map(([said, { message }]) => `${said} ${message}`))).toEqual(
			new Set([`Action "${action}" failed: Broken wrapper`])
		);
	});

	it.each<LayoutTier>(["touch-wide", "compact"])("gives way to the bars from %s with the focus on a tool", tier => {
		open({}, tier);
		select(TEXT);
		const { remove } = Element.prototype;
		// Chrome sends focusout as an element holding the focus goes, and the removal throws where a listener has removed it meanwhile
		jest.spyOn(Element.prototype, "remove").mockImplementation(function leave(this: Element) {
			const { parentNode } = this;
			if (this.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
			if (this.parentNode !== parentNode) throw new DOMException("The node to remove has gone", "NotFoundError");
			remove.call(this);
		});
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		root.querySelector<HTMLElement>(".ss-properties-tool")!.focus();

		edit.editorState.set({ tier: "desktop" });

		expect([error.mock.calls.map(([, thrown]) => String(thrown)), shownBars()]).toEqual([[], [TEXT_BAR]]);
	});

	it("keep the focus in a settings field as a plugin adds settings of its own", () => {
		open({}, "touch-wide");
		const field = root.querySelector<HTMLElement>(".ss-properties input")!;
		field.focus();

		edit.use({
			name: "acme",
			setup: ({ unstable_areas: areas }) =>
				areas.add("properties.settings", { id: "notes", mount: container => container.append("Notes"), dispose: () => {} })
		});

		const settings = [...root.querySelectorAll(".ss-properties .ss-plugin-tool")];
		expect([document.activeElement, settings.length, settings.at(-1)?.textContent]).toEqual([field, 2, "Notes"]);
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

			root.querySelector<HTMLButtonElement>('.ss-properties-launcher [data-tool="clip-toolbars:timing"]')!.click();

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
						const items = areas.items<AreaTool>("properties.tools", { type: "image" });
						read = ids(items);
						items[0]!.mount(host);
						items[0]!.show?.(0, 0);
					}
				})
		});

		expect([read, host.querySelector(".ss-media-toolbar.visible") !== null, root.querySelector(".ss-properties")]).toEqual([
			tools("fit", "animate", "position", "timing"),
			true,
			null
		]);
	});

	describe("our tools drawn by a kit", () => {
		// A section laid open is a group, where a floating bar's is a menu
		const groups = (within: ParentNode) => within.querySelectorAll('.visible [role="group"]').length;
		const drawn = (id: string, draw: (tool: AreaTool, areas: PluginAreas) => void): void =>
			edit.use({
				name: "acme-kit",
				setup: ({ unstable_areas: areas }) =>
					draw(
						areas.items<AreaTool>("properties.tools", { every: true }).find(tool => tool.id === `clip-toolbars:${id}`)!,
						areas
					)
			});

		it("lay their sections open in the kit's own card, with others in it, and hide and show in place", () => {
			open();
			select();
			const card = root.appendChild(document.createElement("div"));
			const shown = () => [...card.querySelectorAll(".visible")].filter(bar => !bar.closest("[hidden]")).map(bar => groups(bar.parentElement!));
			let fit!: AreaTool;
			drawn("fit", (tool, areas) => {
				fit = tool;
				const animate = areas.items<AreaTool>("properties.tools", { every: true }).find(({ id }) => id === "clip-toolbars:animate")!;
				[fit, animate].forEach(view => {
					view.mount(card);
					view.show?.(0, 0);
				});
			});
			const both = shown();
			fit.hide?.();
			const one = shown();
			fit.show?.(0, 0);
			const again = shown();
			fit.dispose();

			expect([both.length, both.includes(0), one.length, again, card.children.length]).toEqual([2, false, 1, both, 1]);
		});

		it("leave the card they were in for the next, and keep text still waiting to apply as they hide", () => {
			open();
			select(TEXT);
			const [first, second] = [0, 1].map(() => root.appendChild(document.createElement("div")));
			const field = () => second!.querySelector<HTMLTextAreaElement>(".ss-tool:not([hidden]) textarea")?.value;
			let text!: AreaTool;
			drawn("edit", tool => {
				text = tool;
				[first!, second!].forEach(card => {
					tool.mount(card);
					tool.show?.(0, TEXT);
				});
			});
			const moved = [first!.childElementCount, field()];
			const area = second!.querySelector("textarea")!;
			area.value = "Bye";
			area.dispatchEvent(new Event("input"));
			text.hide?.();
			const hidden = field();
			text.show?.(0, TEXT);

			expect([moved, hidden, field()]).toEqual([[0, "Hi"], undefined, "Bye"]);
		});

		it("lay the merge fields' section out as our panel does too, though not in our own menu", () => {
			open();
			select();
			const card = root.appendChild(document.createElement("div"));
			const source = (within: ParentNode) => within.querySelector('input[aria-label="Dynamic Source"]');
			root.querySelector<HTMLElement>('[data-section="merge-fields:advanced"]')!.click();
			const inMenu = [source(root) !== null, source(root)?.closest(".ss-tool") ?? null];
			let section!: AreaView;
			edit.use({
				name: "acme-kit",
				setup: ({ unstable_areas: areas }) => {
					section = areas.items<AreaView>("sections", { every: true }).find(({ id }) => id === "merge-fields:advanced")!;
				}
			});
			section.mount(card);
			section.show?.(0, 0);
			const inCard = source(card)?.closest(".ss-tool:not([hidden])")?.parentElement === card;
			section.hide?.();

			expect([inMenu, inCard, source(card)?.closest("[hidden]") !== null]).toEqual([[true, null], true, true]);
		});

		it.each<[string, (tool: AreaTool, areas: PluginAreas) => void]>([
			["beside our toolbar", (tool, areas) => areas.add("properties.tools", { ...tool, id: "fit", docked: false })],
			["in place of our toolbar", (tool, areas) => areas.replace("toolbar.image", "image", tool)],
			["in a menu of our toolbar", (tool, areas) => areas.add("sections", { ...tool, id: "fit" })],
			["in a mode", (tool, areas) => areas.add("modes", { ...tool, id: "fit" })]
		])("stay a floating bar %s", (_, draw) => {
			open();
			select();
			drawn("fit", draw);
			root.querySelector<HTMLElement>('.visible [data-mode="acme-kit:fit"]')?.click();

			expect([root.querySelectorAll('.visible [data-action="fit"]').length > 0, groups(root)]).toEqual([true, 0]);
		});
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
			tools("fit", "animate", "position", "timing").map(id => [id, "function"]),
			tools("edit", "style", "animate", "position", "timing").map(id => [id, "function"])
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
		const ours = [
			"canvas-settings:settings",
			"canvas-zoom:zoom",
			"asset-buttons:assets",
			"clip-toolbars:bars",
			"properties-panel:panel",
			"panel-dock:dock"
		];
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
			"properties.tools": tools("edit", "style", "volume", "fade", "duck", "fit", "animate", "source", "position", "timing"),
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
		edit.use({ name: "acme-kit", setup: ({ unstable_areas: areas }) => areas.remove("properties.tools", "clip-toolbars:timing") });
		open({});
		select();
		const undocked = root.querySelector(".ss-properties");

		edit.areas.setLayout({ desktop: { properties: "right" } });

		expect([undocked, panelRow(), ids(reader().items("properties.tools", { type: "image" }))]).toEqual([
			null,
			["Fit", "Animate", "Position"],
			tools("fit", "animate", "position")
		]);
	});

	describe("the clip toolbars", () => {
		const backtick = (): string => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "`" }));
			return edit.editorState.get().picked.mode;
		};
		const takeOut = () => edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "clip-toolbars:bars") });
		const replaceTextBar = () => {
			const bar = plainBar();
			edit.use({ name: "acme-bar", setup: ({ unstable_areas: areas }) => areas.replace("toolbar.text", "text", bar.view) });
			return bar.element;
		};
		/** The edit's own selection, which a bar coming late reads. No player is built here. */
		const preselect = (clipIndex: number): void => {
			edit.editorState.set({ selection: [edit.getClipId(0, clipIndex)!] });
			jest.spyOn(edit, "getSelectedClipInfo").mockReturnValue({ trackIndex: 0, clipIndex, player: {} as never });
		};

		it("a plugin that replaces `clip-toolbars` renders `toolbar.text` through the area read", () => {
			open({});
			const bar = plainBar();
			edit.use({ name: "acme-bar", setup: ({ unstable_areas: areas }) => areas.add("toolbar.text", { id: "ink", ...bar.view }) });
			const host = document.createElement("div");
			let read: string[] = [];
			edit.use({
				name: "acme-kit",
				setup: ({ unstable_replace }) =>
					unstable_replace("clip-toolbars", {
						name: "acme-toolbars",
						setup: ({ on, unstable_areas: areas }) => {
							areas.add("canvas", { id: "bars", mount: container => container.append(host), dispose: () => host.remove() });
							on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => {
								const views = areas.items<AreaView>("toolbar.text");
								read = ids(views);
								views.forEach(view => {
									view.mount(host);
									view.show?.(trackIndex, clipIndex);
								});
							});
						}
					})
			});

			select(TEXT);

			expect([read, bar.element.parentElement === host, bar.element.className, root.querySelectorAll(".ss-text-toolbar").length]).toEqual([
				["acme-bar:ink"],
				true,
				PLUGIN_BAR,
				0
			]);
		});

		it("a plugin replacing only `toolbar.text` leaves phones on our tool views, a clip of another type keeping the tool picked", () => {
			open({});
			replaceTextBar();
			const viewIn = (selector: string) => root.querySelector(`.ss-properties .ss-plugin-tool:not([hidden]) > ${selector}.visible`) !== null;
			select(TEXT);
			const desktop = shownBars();

			edit.editorState.set({ tier: "compact" });
			pressTool("clip-toolbars:animate");
			const phone = [shownBars(), viewIn(".ss-text-toolbar"), edit.editorState.get().tool];
			select(IMAGE);

			expect([desktop, phone, viewIn(".ss-media-toolbar"), edit.editorState.get().tool]).toEqual([
				[PLUGIN_BAR],
				[[], true, "clip-toolbars:animate"],
				true,
				"clip-toolbars:animate"
			]);
		});

		it("our tools come back in today's order after a kit that replaced `clip-toolbars` leaves", () => {
			open({}, "compact");
			edit.use({
				name: "acme-ease",
				setup: ({ unstable_areas: areas }) => areas.add("properties.tools", { id: "ease", label: "Ease", icon: "", ...plainBar().view })
			});
			select(TO_GENERATE);
			const before = panelRow();
			edit.use(kit("clip-toolbars"));
			const without = panelRow();
			edit.removePlugin("acme-kit");

			expect([before, without, panelRow()]).toEqual([
				["Prompt", "Fit", "Animate", "Position", "Timing", "Ease"],
				["Prompt", "Ease"],
				["Prompt", "Fit", "Animate", "Position", "Timing", "Ease"]
			]);
		});

		it("come back on the clip selected while a kit stood in for them", () => {
			open({});
			select(IMAGE);
			preselect(IMAGE);
			edit.use(kit("clip-toolbars"));
			const without = [root.querySelectorAll(".ss-media-toolbar").length, edit.editorState.get().mode];
			edit.removePlugin("acme-kit");

			expect([without, shownBars(), edit.editorState.get().mode]).toEqual([[0, null], [IMAGE_BAR], "asset"]);
		});

		it("come with Prompt for a clip still to generate that was selected before our UI", () => {
			preselect(TO_GENERATE);
			open({}, "compact");

			expect([panelRow(), edit.editorState.get().tool]).toEqual([["Prompt", "Fit", "Animate", "Position", "Timing"], "generation:prompt"]);
		});

		it("leave `canvas` with everything they hold, and come back the same, whichever bar shows", () => {
			open({});
			edit.areas.setLayout({ desktop: { toolbars: "bottom" } });
			replaceTextBar();
			select(TEXT);
			const nodes = [...root.children];
			const edge = () => root.getAttribute("data-ss-toolbars");
			const start = [shownBars(), edge()];

			takeOut();
			const out = [root.querySelectorAll(".ss-media-toolbar").length, shownBars(), edge(), backtick(), edit.editorState.get().mode];
			edit.removePlugin("acme-bare");
			const back = [shownBars(), edge(), root.children.length, [...root.children].every((node, at) => node === nodes[at])];

			takeOut();
			select(IMAGE);
			const outAgain = shownBars();
			edit.removePlugin("acme-bare");

			expect([start, out, back]).toEqual([
				[[PLUGIN_BAR], "bottom"],
				[0, [], null, "asset", "asset"],
				[[PLUGIN_BAR], "bottom", nodes.length, true]
			]);
			expect([outAgain, shownBars(), backtick()]).toEqual([[], [IMAGE_BAR], "clip"]);

			ui?.dispose();
			expect([[...root.children].map(({ tagName }) => tagName), edge()]).toEqual([["CANVAS"], null]);
		});

		it("don't bring back a plugin's bar that left while they were out", () => {
			preselect(TEXT);
			edit.use(kit("clip-toolbars"));
			open({});
			const bar = replaceTextBar();
			edit.removePlugin("acme-kit");
			const shown = shownBars();

			takeOut();
			edit.removePlugin("acme-bar");
			edit.removePlugin("acme-bare");

			expect([shown, bar.isConnected, shownBars()]).toEqual([[PLUGIN_BAR], false, [TEXT_BAR]]);
		});

		it('on desktop with `properties: "right"`, a clip that can be generated gets Prompt, and no second tool for the mode', () => {
			open({});
			edit.areas.setLayout({ desktop: { properties: "right" } });
			select(TO_GENERATE);

			expect([panelRow(), shownBars()]).toEqual([["Prompt", "Fit", "Animate", "Position", "Timing"], []]);
		});

		it("show the generate bar the first time its mode is picked, its switch in step with our other bars'", () => {
			jest.spyOn(edit, "hasAssetGenerator").mockReturnValue(true);
			open({});
			edit.use({
				name: "acme-ease",
				setup: ({ unstable_areas: areas }) => areas.add("modes", { id: "ease", label: "Ease", icon: "", ...plainBar().view })
			});

			select(IMAGE);
			root.querySelector<HTMLElement>('.ss-media-toolbar.visible [data-mode="generate"]')!.click();

			const toggle = root.querySelector<HTMLElement>(":scope > .ss-generate-toolbar.visible .ss-toolbar-mode-toggle");
			const offered = [...(toggle?.querySelectorAll<HTMLElement>(".ss-toolbar-mode-btn") ?? [])].map(button => button.dataset["mode"]);
			expect([shownBars(), offered, toggle?.style.getPropertyValue("--ss-mode-index")]).toEqual([
				["ss-generate-toolbar visible"],
				["asset", "clip", "generate", "acme-ease:ease"],
				"2"
			]);
			// The text bars' switch has no generate segment
			expect(root.querySelector('.ss-text-toolbar [data-mode="generate"]:not(.ss-toolbar-mode-toggle)')).toBeNull();
		});

		it("give a plugin's replacement for `generate` the place of the generate bar, under our switch and with no warning", () => {
			const warn = jest.spyOn(console, "warn");
			open({});
			const bar = plainBar();
			edit.use({
				name: "acme-generate",
				setup: ({ unstable_areas: areas }) => areas.replace("modes", "generate", { label: "Make", icon: "", ...bar.view })
			});

			select(TO_GENERATE);

			expect([shownBars(), bar.element.closest(".ss-mode-toolbar") !== null, warn.mock.calls]).toEqual([["ss-mode-toolbar visible"], true, []]);
		});

		it("take plugins' decorations off their fields in the panel as they go", () => {
			open({}, "compact");
			const made: jest.SpyInstance[] = [];
			edit.use({
				name: "acme-marks",
				setup: ({ unstable_areas: areas }) =>
					areas.add("fields", {
						id: "mark",
						decorate: () => {
							const { view } = plainBar();
							made.push(jest.spyOn(view, "dispose"));
							return view;
						}
					})
			});
			select(IMAGE);
			pressTool("clip-toolbars:position");
			const decorated = made.length;

			edit.removePlugin("clip-toolbars");

			expect([decorated > 0, made.map(dispose => dispose.mock.calls.length).filter(calls => calls !== 1)]).toEqual([true, []]);
		});

		describe("`registerToolbar`", () => {
			it("puts its toolbar in place of ours for the types it names, until the UI goes", () => {
				open({});
				const bar = plainBar();
				const dispose = jest.spyOn(bar.view, "dispose");
				ui!.registerToolbar(["text", "rich-text"], bar.view);

				select(TEXT);
				const text = shownBars();
				select(IMAGE);
				const image = shownBars();
				ui!.dispose();

				expect([text, image, bar.element.isConnected, dispose.mock.calls.length]).toEqual([[PLUGIN_BAR], [IMAGE_BAR], false, 1]);
			});

			it("mounts its toolbar once, through redraws and from one of its types to another", () => {
				open({});
				const bar = plainBar();
				const mount = jest.spyOn(bar.view, "mount");
				ui!.registerToolbar(["text", "image"], bar.view);
				[TEXT, IMAGE, TEXT].forEach(clip => {
					select(clip);
					edit.actions.run("toolbar.mode", { mode: "clip" });
					edit.actions.run("toolbar.mode", { mode: "asset" });
				});

				expect([mount.mock.calls.length, shownBars()]).toEqual([1, [PLUGIN_BAR]]);
			});

			it("locks its toolbar's fields for each of its types", () => {
				open({});
				edit.use({
					name: "acme-lock",
					setup: ({ unstable_actions: actions }) =>
						actions.wrap<{ path: string }>("clip.set", action => ({
							...action,
							can: ({ path }) => (path === "opacity" ? "Locked by Acme" : undefined)
						}))
				});
				const bar = plainBar();
				bar.element.innerHTML = '<div><label data-path="opacity"></label><input /></div>';
				ui!.registerToolbar(["text", "image"], bar.view);

				const locks = [TEXT, IMAGE, TEXT].map(clip => {
					select(clip);
					return [bar.element.querySelector("label")!.title, bar.element.querySelector("input")!.hasAttribute("inert")];
				});

				expect(locks).toEqual(Array(3).fill(["Locked by Acme", true]));
			});

			it.each<[string, (view: Parameters<UIController["registerToolbar"]>[1]) => void]>([
				["in two calls", view => ["text", "image"].forEach(type => ui!.registerToolbar(type, view))],
				["twice for one type", view => ["text", "text"].forEach(type => ui!.registerToolbar(type, view))]
			])("mounts a toolbar given %s once, and leaves none of it in the page", (_, register) => {
				open({});
				const copies: HTMLElement[] = [];
				const bar = {
					mount: (container: HTMLElement) => {
						copies.push(container.appendChild(document.createElement("div")));
					},
					dispose: () => copies.at(-1)!.remove()
				};
				select(TEXT);
				register(bar);
				[IMAGE, TEXT].forEach(select);
				const mounted = copies.filter(({ isConnected }) => isConnected).length;
				ui!.dispose();

				expect([copies.length, mounted, copies.filter(({ isConnected }) => isConnected)]).toEqual([1, 1, []]);
			});

			it("adds a toolbar for a type we have none for", () => {
				edit = new Edit({
					timeline: { tracks: [{ clips: [{ asset: { type: "html", html: "<p>Hi</p>" }, start: 0, length: 1 }] }] },
					output: { format: "mp4", size: { width: 1280, height: 720 } }
				});
				open({});
				ui!.registerToolbar("html", plainBar().view);

				select();

				expect(shownBars()).toEqual([PLUGIN_BAR]);
			});

			it("gives way to a plugin's replacement, whichever came first", () => {
				open({});
				const plugins = replaceTextBar();
				const registered = plainBar();
				ui!.registerToolbar("text", registered.view);

				select(TEXT);

				expect([shownBars(), plugins.isConnected, registered.element.isConnected]).toEqual([[PLUGIN_BAR], true, false]);
			});
		});
	});

	describe("generation", () => {
		const modes = () => [...root.querySelectorAll<HTMLElement>(".visible .ss-toolbar-mode-btn:not([hidden])")].map(button => button.dataset["mode"]);
		const toolIds = () => ids(edit.areas.items("properties.tools", [], "compact", "image"));
		const ours = tools("fit", "animate", "position", "timing");
		/** Puts a plugin's view in place of `generate`, for the types named or for every clip */
		const make = (name: string, types?: string[]): StudioPlugin => ({
			name,
			setup: ({ unstable_areas: areas }) => areas.replace("modes", "generate", { label: "Make", icon: "", types, ...plainBar().view })
		});

		it("removing it hides the prompt tool and the generate mode", () => {
			open({});
			select(TO_GENERATE);
			const before = [toolIds(), modes()];

			edit.removePlugin("generation");

			expect([before, toolIds(), modes()]).toEqual([
				[
					["generation:prompt", ...ours],
					["asset", "clip", "generate"]
				],
				ours,
				["asset", "clip"]
			]);
		});

		it("takes prompt and the generate mode out for a clip that can't be generated, whatever a kit installed first did with them", () => {
			edit.use({
				name: "acme-first",
				setup: ({ unstable_areas: own }) => {
					own.move("properties.tools", "generation:prompt");
					own.replace("properties.tools", "generation:prompt", { label: "Ask", icon: "", ...plainBar().view });
				}
			});
			open({});
			const offered = [IMAGE, TO_GENERATE, IMAGE].map(clip => {
				select(clip);
				return [toolIds().includes("generation:prompt"), modes().includes("generate")];
			});

			expect(offered).toEqual([
				[false, false],
				[true, true],
				[false, false]
			]);
		});

		it.each([
			["before `create()`", true],
			["after it", false]
		])("a kit's tool and mode anchored on ours keep their places for the same clip, with the kit installed %s", (_, first) => {
			const install = () =>
				edit.use({
					name: "acme",
					setup: ({ unstable_areas: own }) => {
						const item = () => ({ label: "Mine", icon: "", ...plainBar().view });
						own.add("properties.tools", { ...item(), id: "tool" }, "generation:prompt");
						own.add("modes", { ...item(), id: "last" });
						own.add("modes", { ...item(), id: "anchored" }, "generate");
					}
				});
			if (first) install();
			open({}, "touch-wide");
			if (!first) install();
			const orders = [IMAGE, TO_GENERATE, IMAGE].map(clip => {
				select(clip);
				return [
					ids(edit.areas.items("properties.tools", [], "touch-wide", "image")),
					ids(
						edit.areas.items(
							"modes",
							["asset", "clip", "generate"].map(id => ({ id })),
							"touch-wide",
							"image"
						)
					)
				];
			});

			const plain = [
				[...ours, "acme:tool"],
				["asset", "clip", "acme:last", "acme:anchored"]
			];
			expect(orders).toEqual([
				plain,
				[
					["acme:tool", "generation:prompt", ...ours],
					["asset", "clip", "acme:anchored", "generate", "acme:last"]
				],
				plain
			]);
		});

		it("prompt leads again after a kit that replaced it leaves", () => {
			open({}, "compact");
			select(TO_GENERATE);
			const before = toolIds();
			edit.use(kit("generation"));
			const without = toolIds();
			edit.removePlugin("acme-kit");

			expect([before, without, toolIds(), panelRow()]).toEqual([
				["generation:prompt", ...ours],
				ours,
				["generation:prompt", ...ours],
				["Prompt", "Fit", "Animate", "Position", "Timing"]
			]);
		});

		it("offers a kit's `generate` by its own rule, whichever came first", () => {
			const offered = () =>
				[IMAGE, TO_GENERATE].map(clip => {
					select(clip);
					return modes().includes("generate");
				});
			edit.use(make("acme-first"));
			open({});
			const first = offered();
			edit.removePlugin("acme-first");
			edit.use(make("acme-later"));

			expect([first, offered()]).toEqual([
				[false, true],
				[false, true]
			]);
		});

		it("once gone, leaves a kit's own `generate` to the clip types it names", () => {
			open({});
			select(IMAGE);
			edit.removePlugin("generation");
			edit.use(make("acme-make", ["image"]));
			const image = modes();
			select(TEXT);
			const text = modes();
			edit.actions.run("toolbar.mode", { mode: "generate" });
			const picked = edit.editorState.get().mode;
			select(IMAGE);

			expect([image, text, picked, shownBars(), edit.editorState.get().mode]).toEqual([
				["asset", "clip", "generate"],
				["asset", "clip"],
				"asset",
				["ss-mode-toolbar visible"],
				"generate"
			]);
		});

		it("two kits that replace `generate` still warn, naming both", () => {
			const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			open({});
			edit.use(make("acme-make"));
			edit.use(make("other-make"));

			expect(warn.mock.calls).toEqual([[expect.stringMatching(/"other-make".*"generate".*"acme-make"/)]]);
		});
	});

	it("a node that a plugin's view mounts elsewhere as it hides stays there", () => {
		open();
		const node = document.createElement("div");
		const elsewhere = document.body.appendChild(document.createElement("section"));
		edit.use({
			name: "acme-view",
			setup: ({ unstable_areas: areas }) =>
				areas.add("canvas", {
					id: "own",
					mount: container => container.append(node),
					hide: () => elsewhere.append(node),
					dispose: () => node.remove()
				})
		});

		edit.use({ name: "acme-kit", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "acme-view:own") });

		expect(node.parentNode).toBe(elsewhere);
	});

	describe("a kit installed before `create()`", () => {
		const TIERS: LayoutTier[] = ["desktop", "touch-wide", "compact"];
		const MARK = "acme-kit:mark";
		/** Fits any area */
		const filler = () => ({ label: "", icon: "", mount: () => {}, dispose: () => {}, decorate: () => null, trigger: /$^/, suggest: () => [] });
		type Shown = { id: string }[];

		it.each<[string, (areas: PluginAreas, area: "canvas", id: string) => void, (shown: Shown, item: { id: string }) => boolean]>([
			["removes", (areas, area, id) => areas.remove(area, id), (shown, { id }) => !ids(shown).includes(id)],
			// Ours come before the kit's own until it moves them last
			["moves", (areas, area, id) => areas.move(area, id), (shown, { id }) => ids(shown).indexOf(id) > ids(shown).indexOf(MARK)],
			["replaces", (areas, area, id) => areas.replace(area, id, filler()), (shown, item) => ids(shown).includes(item.id) && !shown.includes(item)]
		])("%s any item our plugins add to an area", (_, change, changed) => {
			/** Our items, each with its area as the tiers that show the area's items have it, for a clip that has every one */
			const ours = () => {
				const made = jest.spyOn(edit.areas, "change");
				openAll();
				select(TO_GENERATE);
				return made.mock.calls.flatMap(([owner, area, { kind, ...rest }]) =>
					kind === "add" && owner !== "acme-kit" && "item" in rest
						? [{ area, item: rest.item, shown: TIERS.map(tier => edit.areas.items(area, [], tier)) }]
						: []
				);
			};
			const plain = ours();
			timeline?.dispose();
			ui?.dispose();
			edit.dispose();
			edit = newEdit();
			edit.use({
				name: "acme-kit",
				setup: ({ unstable_areas: areas }) => {
					new Set(plain.map(({ area }) => area)).forEach(area => areas.add(area as "canvas", { ...filler(), id: "mark" }));
					plain.forEach(({ area, item }) => change(areas, area as "canvas", item.id));
				}
			});
			const unchanged = ours().filter(({ item, shown }, at) => {
				// Where the item shows without the kit
				const tiers = plain[at]!.shown.map(items => ids(items).includes(item.id));
				return !tiers.includes(true) || shown.some((items, tier) => tiers[tier] && !changed(items, item));
			});

			expect([
				["transport:bar", "action-bar:bar"].filter(id => !plain.some(({ item }) => item.id === id)),
				plain.length > 20,
				unchanged.map(({ area, item }) => `${area} ${item.id}`)
			]).toEqual([[], true, []]);
		});

		it("finds our plugins ranked in the order `create()` and then a timeline install them", () => {
			const use = jest.spyOn(edit.plugins, "use");
			openAll();

			expect(["ui", ...use.mock.calls.map(([{ name }]) => name)]).toEqual(OUR_OWNERS);
		});
	});

	it("`minimal()` installs none of our pieces", () => {
		ui = UIController.minimal(edit);

		expect(PIECES.map(([name]) => name).filter(name => edit.plugins.has(name))).toEqual([]);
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
