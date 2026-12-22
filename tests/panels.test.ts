/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import { holdRoom } from "@core/ui/canvas-chrome";
import type { LayoutTier } from "@core/ui/layout-tier";
import { propertiesPanel } from "@core/ui/properties-panel-plugin";
import { UIController } from "@core/ui/ui-controller";

import stubMatchMedia from "./helpers/match-media";
import standInCanvas from "./helpers/stand-in-canvas";

describe("plugin panels", () => {
	let edit: Edit;
	let ui: UIController;
	let insets: boolean[];

	async function start(tier?: LayoutTier, landscape = false): Promise<void> {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "Hi" }, start: 0, length: 2 }] }] },
			output: { size: { width: 1280, height: 720 }, format: "mp4" }
		});
		await edit.load();
		// The canvas publishes the tier and orientation, and this one is a stub
		edit.editorState.set({ orientation: landscape ? "landscape" : "portrait", ...(tier && { tier }) });
		// Whether a pane docks beside the stage, at each change to the room claimed. jsdom gives the root no width, so a docked pane claims its least
		edit.roomClaims.on(() => insets.push(edit.roomClaims.items().some(({ px }) => px === 296)));
		if (tier) stubMatchMedia(media => landscape && media === "(orientation: landscape)");
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => tier && { tier, subscribe: () => () => {} } }), { selectionHandles: false });
	}

	beforeEach(() => {
		insets = [];
	});

	afterEach(() => {
		jest.restoreAllMocks();
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
	});

	const gallery = { mount: jest.fn(), dispose: jest.fn() };
	function install(): void {
		let calls: PluginContext["edit"];
		gallery.mount = jest.fn((container: HTMLElement) => {
			const add = document.createElement("button");
			add.textContent = "Add";
			add.addEventListener("click", () => {
				calls.addClip(0, { asset: { type: "image", src: "https://example.com/b.jpg" }, start: 2, length: 1 });
			});
			container.append(add);
		});
		gallery.dispose = jest.fn();
		edit.use({
			name: "acme",
			setup: context => {
				calls = context.edit;
				context.unstable_registerPanel({ id: "gallery", title: "Gallery", icon: "<svg></svg>", ...gallery });
			}
		});
	}

	const dock = (): HTMLElement | null => document.querySelector(".ss-panel");
	const shown = (): unknown[] => [dock()?.hidden === false, dock()?.dataset["position"], edit.editorState.get().panel];
	const properties = (): boolean => document.querySelector<HTMLElement>(".ss-properties")?.hidden === false;
	const press = (selector: string): void => document.querySelector<HTMLElement>(selector)!.click();

	it("opens a plugin's panel from its button, docked beside the stage, and closes it from the same button", async () => {
		await start();
		install();

		press('[data-button-id="acme:gallery"]');
		const open = [...shown(), dock()?.getAttribute("aria-label"), insets.at(-1)];
		press('[data-button-id="acme:gallery"]');

		expect([open, [...shown(), insets.at(-1)]]).toEqual([
			[true, "side", "acme:gallery", "Gallery", true],
			[false, "side", null, false]
		]);
	});

	it("opens a plugin's panel as a sheet on a phone, closing the properties sheet, and Done closes it", async () => {
		await start("compact");
		install();
		edit.selectClip(0, 0);
		press(".ss-properties-tool");
		const before = properties();

		await edit.actions.run("panel.open", { id: "acme:gallery" });
		const open = [...shown(), properties()];
		press(".ss-panel-done");

		expect([before, open, [...shown(), properties()], insets.includes(true)]).toEqual([
			true,
			[true, "bottom", "acme:gallery", false],
			[false, "bottom", null, false],
			false
		]);
	});

	it("takes the docked pane's place on a tablet while the selection changes, and gives it back on Done", async () => {
		await start("touch-wide");
		install();
		edit.selectClip(0, 0);
		const before = [properties(), edit.editorState.get().panel];

		await edit.actions.run("panel.open", { id: "acme:gallery" });
		edit.clearSelection();
		const open = [...shown(), properties(), insets.at(-1)];
		press(".ss-panel-done");

		expect([before, open, [properties(), edit.editorState.get().panel, insets.at(-1)]]).toEqual([
			[true, "properties"],
			[true, "side", "acme:gallery", false, true],
			[true, "properties", true]
		]);
	});

	it("keeps the stage inset when a tool tap on a landscape phone swaps a docked plugin panel for the properties panel", async () => {
		await start("compact", true);
		install();
		edit.selectClip(0, 0);
		await edit.actions.run("panel.open", { id: "acme:gallery" });
		const open = [...shown(), insets.at(-1)];

		press(".ss-properties-tool");

		expect([open, [...shown(), properties(), insets.at(-1)]]).toEqual([
			[true, "side", "acme:gallery", true],
			[false, "side", "properties", true, true]
		]);
	});

	it("mounts a panel the first time it opens, keeps it while closed, and closes and disposes it with the plugin", async () => {
		await start();
		install();
		const mountedEarly = gallery.mount.mock.calls.length;
		await edit.actions.run("panel.open", { id: "acme:gallery" });
		await edit.actions.run("panel.close", undefined);
		await edit.actions.run("panel.open", { id: "acme:gallery" });

		edit.removePlugin("acme");

		expect([
			mountedEarly,
			gallery.mount.mock.calls.length,
			gallery.dispose.mock.calls.length,
			...shown(),
			document.querySelector('[data-button-id="acme:gallery"]')
		]).toEqual([0, 1, 1, false, "side", null, null]);
	});

	it("shows one plugin panel at a time", async () => {
		await start();
		const contents: Record<string, HTMLElement> = {};
		edit.use({
			name: "acme",
			setup: ({ unstable_registerPanel: registerPanel }) =>
				["one", "two"].forEach(id =>
					registerPanel({
						id,
						title: id,
						icon: "<svg></svg>",
						mount: container => {
							contents[id] = container;
						},
						dispose: () => {}
					})
				)
		});

		await edit.actions.run("panel.open", { id: "acme:one" });
		await edit.actions.run("panel.open", { id: "acme:two" });

		expect([contents["one"]?.hidden, contents["two"]?.hidden, dock()?.getAttribute("aria-label")]).toEqual([true, false, "two"]);
	});

	it("lets a plugin add a clip from its panel", async () => {
		await start();
		install();
		await edit.actions.run("panel.open", { id: "acme:gallery" });

		press(".ss-panel-body button");
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});

		expect(edit.getEdit().timeline.tracks[0].clips.map(clip => clip.start)).toEqual([0, 2]);
	});

	it("refuses to open a panel no plugin registered, or close one when none is open", async () => {
		await start();

		expect([edit.actions.can("panel.open", { id: "acme:gallery" }), edit.actions.can("panel.close", undefined)]).toEqual([
			'No panel "acme:gallery"',
			"No panel is open"
		]);
	});

	describe("holds the room of one pane, whatever hears its claim", () => {
		const panes = () => edit.roomClaims.items().filter(({ px }) => px === 296).length;
		const context = () => edit.use<PluginContext>({ name: "acme", setup: given => given });

		it("lays the editor out again, as the focus that a plugin's panel hands back does", async () => {
			await start("touch-wide");
			install();
			edit.selectClip(0, 0);
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			// As the canvas restages on a claim
			edit.roomClaims.on(() => edit.editorState.set({ canvasZoom: 1 / (1 + edit.roomClaims.items().length) }));
			const opener = document.body.appendChild(document.createElement("button"));
			const over = async (): Promise<number> => {
				opener.focus();
				await edit.actions.run("panel.open", { id: "acme:gallery" });
				await edit.actions.run("panel.close", undefined);
				return panes();
			};

			expect([await over(), await over(), properties(), edit.editorState.get().panel]).toEqual([1, 1, true, "properties"]);
			expect(error.mock.calls.filter(([from]) => from === "[properties-panel]")).toEqual([]);
		});

		it.each<[string, (context: PluginContext) => unknown]>([
			["undocks it", ({ unstable_setLayout: setLayout }) => setLayout({ desktop: { properties: null } })],
			["takes it out of `canvas`", ({ unstable_areas: areas }) => areas.remove("canvas", "properties-panel:panel")]
		])("%s", async (_, act) => {
			await start("desktop");
			edit.selectClip(0, 0);
			const given = context();
			let acted = false;
			edit.roomClaims.on(() => {
				if (acted || panes() === 0) return;
				acted = true;
				act(given);
			});
			given.unstable_setLayout({ desktop: { properties: "right" } });

			expect([acted, panes(), properties(), edit.editorState.get().tool]).toEqual([true, 0, false, null]);
		});

		it("gives up on a plugin that docks it by the room there is, and follows the next layout", async () => {
			await start("desktop");
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			// As the canvas restages on a claim
			edit.roomClaims.on(() => edit.editorState.set({ canvasZoom: 1 / (1 + edit.roomClaims.items().length) }));
			let turns = 0;
			const room = context();
			const stop = room.unstable_state.on(({ canvasZoom }) => {
				turns += 1;
				if (turns < 1000) room.unstable_setLayout({ desktop: { properties: canvasZoom < 1 ? null : "right" } });
			});
			room.unstable_setLayout({ desktop: { properties: "right" } });
			stop();
			const held = panes();
			const after = (["left", null, "right"] as const).map(side => {
				room.unstable_setLayout({ desktop: { properties: side } });
				return edit.roomClaims.items().map(claim => claim.side);
			});

			expect([turns < 1000, held <= 1, error.mock.calls, after]).toEqual([
				true,
				true,
				[["The room claimed changes each time it is claimed, so it stays as it is"]],
				[["left"], [], ["right"]]
			]);
		});

		it("asks again for the room a claim threw on", () => {
			const giveBack = jest.fn();
			const claimRoom = jest.fn((): (() => void) => giveBack);
			const hold = holdRoom({ unstable_claimRoom: claimRoom } as unknown as PluginContext);
			hold({ side: "left", px: 100 });
			claimRoom.mockImplementationOnce(() => {
				throw new Error("no room");
			});
			expect(() => hold({ side: "right", px: 200 })).toThrow("no room");
			hold({ side: "right", px: 200 });
			const claims = claimRoom.mock.calls.length;
			hold(null);

			expect([claims, giveBack.mock.calls.length]).toEqual([3, 2]);
		});
	});

	describe("the properties panel", () => {
		const open = () => edit.actions.attempt("panel.open", { id: "properties" });
		const close = () => edit.actions.run("panel.close", undefined);
		const state = (): unknown[] => [properties(), edit.editorState.get().panel];

		it("opens and closes as a sheet", async () => {
			await start("compact");
			edit.selectClip(0, 0);
			await open();
			const opened = state();
			await close();

			expect([opened, state()]).toEqual([
				[true, "properties"],
				[false, null]
			]);
		});

		it("opens again at once where it is docked", async () => {
			await start("touch-wide");
			const closed = await close();

			expect([closed, ...state()]).toEqual([true, true, "properties"]);
		});

		it("takes the place of a plugin's panel", async () => {
			await start("compact");
			install();
			edit.selectClip(0, 0);
			await edit.actions.run("panel.open", { id: "acme:gallery" });
			await open();

			expect([dock()?.hidden, ...state()]).toEqual([true, true, "properties"]);
		});

		it("says why it can't open", async () => {
			await start("compact");
			const unselected = [await open(), ...state()];
			ui.dispose();
			await start();
			const undocked = await open();
			edit.use({ name: "acme-dock", setup: ({ unstable_setLayout }) => unstable_setLayout({ desktop: { properties: "right" } }) });

			expect([unselected, undocked, edit.actions.can("panel.open", { id: "properties" })]).toEqual([
				[{ returned: { status: "noop", message: "Select a clip to see its properties" } }, false, null],
				{ refused: "The layout docks no properties panel on this screen" },
				undefined
			]);
		});

		it.each([
			["its plugin has gone", () => edit.removePlugin("properties-panel")],
			[
				"a plugin has taken it out of `canvas`",
				() => edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "properties-panel:panel") })
			],
			["there is no UI", () => ui.dispose()]
		])("refuses to open where %s", async (_, take) => {
			await start("compact");
			edit.selectClip(0, 0);
			take();

			expect([await open(), edit.editorState.get().panel]).toEqual([{ refused: "The editor has no properties panel" }, null]);
		});

		it.each<LayoutTier>(["compact", "touch-wide"])("opens for the view a kit puts in its place on %s", async tier => {
			await start(tier);
			edit.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) => areas.replace("canvas", "properties-panel:panel", { mount: () => {}, dispose: () => {} })
			});
			edit.selectClip(0, 0);
			const opened = [await open(), edit.editorState.get().panel];
			await close();

			expect([opened, edit.editorState.get().panel]).toEqual([[{ returned: undefined }, "properties"], null]);
		});

		it.each<[string, () => void, string | null]>([
			["says it can't open where nothing has mounted it", () => {}, null],
			[
				"leaves the state to the view a kit puts in its place, before either mounts",
				() =>
					edit.use({
						name: "acme",
						setup: ({ unstable_areas: areas }) => areas.replace("canvas", "properties-panel:panel", { mount: () => {}, dispose: () => {} })
					}),
				"properties"
			]
		])("%s", async (_, putIn, panel) => {
			await start("compact");
			ui.dispose();
			edit.use(propertiesPanel());
			putIn();
			edit.selectClip(0, 0);

			expect([await open(), edit.editorState.get().panel]).toEqual([
				{ returned: panel ? undefined : { status: "noop", message: "Select a clip to see its properties" } },
				panel
			]);
		});

		describe("a view whose dispose leaves its controls shows them once", () => {
			const tool = {
				label: "Look",
				icon: "",
				mount: (container: HTMLElement) => container.append(Object.assign(document.createElement("button"), { className: "look" })),
				dispose: () => {}
			};
			const looks = (): number => document.querySelectorAll(".look").length;

			it("as it moves with the layout", async () => {
				await start("compact");
				edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.add("properties.tools", { ...tool, id: "look" }) });
				edit.selectClip(0, 0);

				const counts = (["compact", "desktop", "compact", "desktop", "compact"] as const).map(tier => {
					edit.editorState.set({ tier });
					if (tier === "compact") press(`[data-tool="acme:look"]`);
					return looks();
				});

				expect(counts).toEqual([1, 1, 1, 1, 1]);
			});

			it("as each tool it stands in for is picked", async () => {
				await start("compact");
				edit.use({
					name: "acme",
					setup: ({ unstable_areas: areas }) => ["style", "animate"].forEach(id => areas.replace("properties.tools", `clip-toolbars:${id}`, tool))
				});
				edit.selectClip(0, 0);

				const counts = ["style", "animate", "style"].map(id => {
					press(`[data-tool="clip-toolbars:${id}"]`);
					return looks();
				});

				expect(counts).toEqual([1, 1, 1]);
			});
		});

		it.each([
			["says what it shows", true],
			["leaves the state naming it", false]
		])("comes back docked as a kit's panel in its place goes, where that %s", async (_, says) => {
			await start("touch-wide");
			edit.use({
				name: "acme",
				setup: ({ unstable_replace }) =>
					unstable_replace("properties-panel", {
						name: "acme-panel",
						setup: ({ unstable_areas: areas, unstable_state: editorState }) => {
							editorState.on(({ panel }) => {
								if (says && panel === "properties") areas.showing("panels", "properties");
							});
						}
					})
			});
			const opened = await open();
			const theirs = edit.editorState.get().panel;
			edit.removePlugin("acme");

			expect([opened, theirs, ...state()]).toEqual([{ returned: undefined }, "properties", true, "properties"]);
		});

		it("asks `panel.close` as Done is pressed, and goes with its clip whatever a plugin says", async () => {
			await start("compact");
			edit.use({
				name: "acme-keep",
				setup: ({ unstable_actions: actions }) => actions.wrap("panel.close", action => ({ ...action, can: () => "Finish first" }))
			});
			edit.selectClip(0, 0);
			press(".ss-properties-tool");

			press(".ss-properties-done");
			const kept = state();
			edit.clearSelection();
			const gone = state();
			edit.selectClip(0, 0);
			const opened = [await open(), ...state()];

			expect([kept, gone, opened]).toEqual([
				[true, "properties"],
				[false, null],
				[{ returned: undefined }, true, "properties"]
			]);
		});

		it.each([
			["its plugin goes", () => edit.removePlugin("properties-panel")],
			["the layout docks none", () => edit.editorState.set({ tier: "desktop" })]
		])("leaves the state too as %s, though a plugin refuses `panel.close`", async (_, take) => {
			await start("compact");
			edit.use({
				name: "acme-keep",
				setup: ({ unstable_actions: actions }) => actions.wrap("panel.close", action => ({ ...action, can: () => "Finish first" }))
			});
			edit.selectClip(0, 0);
			await open();

			take();

			expect(state()).toEqual([false, null]);
		});

		it.each([
			["shows its own over a selected clip", true, [true, "properties"]],
			["shows nothing without one", false, [false, null]]
		])("as a kit's panel in its place leaves the state naming it, a phone %s", async (_, selected, expected) => {
			await start("compact");
			edit.use({ name: "acme", setup: ({ unstable_replace }) => unstable_replace("properties-panel", { name: "acme-panel", setup: () => {} }) });
			if (selected) edit.selectClip(0, 0);
			await open();

			edit.removePlugin("acme");

			expect(state()).toEqual(expected);
		});

		it("warns of a wrapper that throws as it opens and closes", async () => {
			const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			await start("compact");
			edit.use({
				name: "acme-broken",
				setup: ({ unstable_actions: actions }) =>
					["panel.open", "panel.close", "properties.tool"].forEach(name =>
						actions.wrap(name, action => ({
							...action,
							run: async payload => {
								await action.run(payload);
								throw new Error("bug");
							}
						}))
					)
			});
			edit.selectClip(0, 0);
			press(".ss-properties-tool");
			press(".ss-properties-done");
			await new Promise(done => {
				setTimeout(done);
			});

			expect(warn.mock.calls.map(([message]) => String(message).match(/\S+(?= failed)/)?.[0])).toEqual([
				"properties.tool",
				"panel.open",
				"panel.close"
			]);
		});

		describe("the edit's settings in the docked pane", () => {
			const settings = (): boolean => document.querySelector<HTMLElement>(".ss-properties .ss-canvas-settings")?.closest("[hidden]") === null;

			it("show once a plugin that opens the pane late has", async () => {
				await start("touch-wide");
				edit.use({
					name: "acme-late",
					setup: ({ unstable_actions: actions }) =>
						actions.wrap("panel.open", action => ({
							...action,
							run: async payload => {
								await Promise.resolve();
								return action.run(payload);
							}
						}))
				});
				const closing = edit.actions.run("panel.close", undefined);
				const closed = properties();
				await closing;
				await new Promise(done => {
					setTimeout(done);
				});

				expect([closed, properties(), settings()]).toEqual([false, true, true]);
			});

			it("show as the pane takes the place of a plugin's panel, over which a clip was selected and let go", async () => {
				await start("touch-wide");
				install();
				await edit.actions.run("panel.open", { id: "acme:gallery" });
				edit.selectClip(0, 0);
				edit.clearSelection();
				await open();

				expect([properties(), settings()]).toEqual([true, true]);
			});
		});

		it("leaves the tool to a plugin that draws the tools itself, where none docks", async () => {
			await start();
			edit.use({ name: "acme", setup: ({ unstable_areas: areas }) => areas.showing("properties.tools", "acme:grid") });
			edit.selectClip(0, 0);

			expect(edit.editorState.get().tool).toBe("acme:grid");
		});

		it("shows one view in place of two tools under whichever is picked", async () => {
			await start("touch-wide");
			const made = document.createElement("p");
			const calls: string[] = [];
			const tool = {
				label: "Look",
				icon: "",
				mount: (container: HTMLElement) => container.append(made),
				show: () => calls.push("show"),
				hide: () => calls.push("hide"),
				dispose: () => {}
			};
			edit.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) => {
					areas.replace("properties.tools", "clip-toolbars:style", tool);
					areas.replace("properties.tools", "clip-toolbars:animate", tool);
				}
			});
			edit.selectClip(0, 0);

			const seen = ["style", "animate", "style"].map(name => {
				press(`[data-tool="clip-toolbars:${name}"]`);
				return [made.closest(".ss-properties-body [hidden]") === null && made.isConnected, calls.at(-1)];
			});

			expect(seen).toEqual([
				[true, "show"],
				[true, "show"],
				[true, "show"]
			]);
		});
	});
});
