/**
 * @jest-environment jsdom
 */
import type { AreaDecoration, AreaTool, AreaView } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginAreas } from "@core/plugins";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";
import * as pixi from "pixi.js";

import standInCanvas from "./helpers/stand-in-canvas";

describe("plugins adding to our toolbars", () => {
	let edit: Edit;
	let ui: UIController;

	async function start(tier?: LayoutTier): Promise<void> {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "text", text: "Hi" }, start: 0, length: 2 },
							{ asset: { type: "text", text: "Bye" }, start: 2, length: 2 }
						]
					}
				]
			},
			output: { size: { width: 1280, height: 720 }, format: "mp4" }
		});
		await edit.load();
		// The canvas publishes its tier and orientation, and this one is a stub on a screen that matches no media query
		edit.editorState.set({ tier: tier ?? null, orientation: "portrait" });
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => (tier ? { tier, subscribe: () => () => {} } : undefined) }), {
			selectionHandles: false
		});
	}

	afterEach(() => {
		ui.dispose();
		edit.dispose();
		document.body.innerHTML = "";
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
	const press = (tool: string): void => document.querySelector<HTMLElement>(`.ss-properties-tool[data-tool="${tool}"]`)!.click();

	describe("modes", () => {
		it("adds a plugin's mode to the switch for the clip types it lists, and shows its view in place of our toolbar while picked", async () => {
			await start();
			const ease = view("Ease", ["text"]);
			install(areas => {
				areas.add("modes", { ...ease.item, id: "ease" } as AreaTool);
				areas.add("modes", { ...view("Grade", ["video"]).item, id: "grade" } as AreaTool);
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
			install(areas => areas.add("modes", { ...view("Ease").item, id: "ease" } as AreaTool));
			edit.selectClip(0, 0);
			const backtick = (): string | null => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "`" }));
				return document.querySelector(".ss-text-toolbar .ss-toolbar-mode-toggle")!.getAttribute("data-mode");
			};

			expect([backtick(), backtick(), backtick()]).toEqual(["clip", "acme:ease", "asset"]);
		});

		it("keep to their own editor where a page has two", async () => {
			await start();
			edit.selectClip(0, 0);
			const [first, firstUi, root] = [edit, ui, document.querySelector<HTMLElement>("[data-shotstack-studio]")!];
			await start();
			document.body.append(root);
			install(areas => areas.add("modes", { ...view("Ease").item, id: "ease" } as AreaTool));
			edit.selectClip(0, 0);
			pick(".ss-text-toolbar", "clip");
			const switches = [...document.querySelectorAll<HTMLElement>(".ss-text-toolbar .ss-toolbar-mode-toggle")].map(toggle => [
				toggle.dataset["mode"],
				[...toggle.querySelectorAll<HTMLElement>("button:not([hidden])")].map(button => button.dataset["mode"])
			]);
			firstUi.dispose();
			first.dispose();

			expect(switches).toEqual([
				["clip", ["asset", "clip", "acme:ease"]],
				["asset", ["asset", "clip"]]
			]);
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
			install(areas => areas.add("modes", { ...ease.item, id: "ease" } as AreaTool));
			edit.selectClip(0, 0);
			const tools = row();

			press("acme:ease");

			expect([tools, visible(ease.element), !!ease.element.closest(".ss-properties"), ease.item.show.mock.calls]).toEqual([
				["acme:ease", "clip-toolbars:edit", "clip-toolbars:style", "clip-toolbars:animate", "clip-toolbars:position", "clip-toolbars:timing"],
				true,
				true,
				[[0, 0]]
			]);
		});

		it("shows only the clip just selected as a plugin picks its mode from the change of selection", async () => {
			await start();
			const own = view("Own");
			install(areas => areas.add("toolbar.clip", { ...own.item, id: "own" }));
			const second = edit.getClipId(0, 1);
			edit.use({
				name: "acme-picker",
				setup: ({ unstable_state: state, unstable_actions: actions }) => {
					let [was] = state.get().selection;
					state.on(({ selection: [clipId] }) => {
						if (clipId === was) return;
						was = clipId;
						actions.run("toolbar.mode", { mode: clipId === second ? "clip" : "asset" });
					});
				}
			});
			edit.selectClip(0, 0);

			edit.selectClip(0, 1);

			expect([own.item.show.mock.calls, visible(own.element)]).toEqual([[[0, 1]], true]);
		});

		it("takes a removed plugin's mode out of the switch, disposing its view, and returns the toolbar to asset", async () => {
			await start();
			const ease = view("Ease");
			install(areas => areas.add("modes", { ...ease.item, id: "ease" } as AreaTool));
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

	describe("sections", () => {
		const trigger = (bar: string, section: string): HTMLElement | null =>
			[...document.querySelectorAll<HTMLElement>(`${bar} [data-section]`)].find(button => button.dataset["section"] === section) ?? null;

		it("adds a plugin's section to the toolbar of the clip types it lists, as a button whose menu holds its view", async () => {
			await start();
			const fields = view("Fields", ["text"]);
			install(areas => {
				areas.add("sections", { ...fields.item, id: "fields" } as AreaTool);
				areas.add("sections", { ...view("Grade", ["video"]).item, id: "grade" } as AreaTool);
			});
			edit.selectClip(0, 0);
			const found = [trigger(".ss-text-toolbar", "acme:fields")?.getAttribute("aria-label"), trigger(".ss-text-toolbar", "acme:grade")];

			trigger(".ss-text-toolbar", "acme:fields")!.click();
			const menu = fields.element.closest(".ss-toolbar-popup");

			expect([found, fields.item.show.mock.calls, menu?.classList.contains("visible"), !!menu?.closest(".ss-text-toolbar")]).toEqual([
				["Fields", null],
				[[0, 0]],
				true,
				true
			]);
		});

		it("makes a plugin's section one of the properties panel's tools on a phone", async () => {
			await start("compact");
			const fields = view("Fields", ["text"]);
			install(areas => areas.add("sections", { ...fields.item, id: "fields" } as AreaTool));
			edit.selectClip(0, 0);
			const tools = row();

			press("acme:fields");

			expect([
				tools,
				visible(fields.element),
				!!fields.element.closest(".ss-properties"),
				document.querySelector(".ss-properties [data-section]")
			]).toEqual([
				["clip-toolbars:edit", "clip-toolbars:style", "clip-toolbars:animate", "clip-toolbars:position", "clip-toolbars:timing", "acme:fields"],
				true,
				true,
				null
			]);
		});

		it("keeps our toolbar's sections in the order the area gives, through a move and a replace", async () => {
			await start();
			install(areas => {
				areas.add("sections", { ...view("One").item, id: "one" } as AreaTool);
				areas.add("sections", { ...view("Two").item, id: "two" } as AreaTool);
				areas.add("sections", { ...view("Three").item, id: "three" } as AreaTool);
			});
			edit.selectClip(0, 0);
			const order = (): (string | null)[] =>
				[...document.querySelectorAll(".ss-text-toolbar [data-section]")].map(button => button.getAttribute("aria-label"));
			const before = order();

			edit.use({
				name: "tidy",
				setup: ({ unstable_areas }) => {
					unstable_areas.move("sections", "acme:three", "acme:one");
					unstable_areas.replace("sections", "acme:one", { ...view("Uno").item } as Omit<AreaTool, "id">);
				}
			});

			expect([before, order()]).toEqual([
				["One", "Two", "Three"],
				["Three", "Uno", "Two"]
			]);
		});

		it("gives a plugin's own toolbar the sections, whose views show in the menus it returns", async () => {
			await start();
			const fields = view("Fields", ["text"]);
			const bar = view("Bar");
			const menu = document.createElement("div");
			const setSections = jest.fn((sections: readonly AreaTool[]) => sections.map(() => menu));
			install(areas => {
				areas.add("sections", { ...fields.item, id: "fields" } as AreaTool);
				areas.replace("toolbar.text", "text", { ...bar.item, setSections });
			});
			edit.selectClip(0, 0);

			const [given] = setSections.mock.calls.at(-1)!;
			expect([given.map(({ id, label }) => [id, label]), menu.contains(fields.element), Object.isFrozen(given[0])]).toEqual([
				[["acme:fields", "Fields"]],
				true,
				true
			]);
		});

		it("gives a plugin's toolbar its sections once it has mounted, and from the copy that mounted it alone", async () => {
			await start();
			const bar = view("Bar");
			const heard: string[] = [];
			bar.item.mount.mockImplementation(() => heard.push("mount"));
			const setSections = (sections: readonly AreaTool[]) => {
				heard.push(`sections ${sections.map(({ id }) => id).join(" ")}`);
				return [];
			};
			let theirs!: PluginAreas;
			install(areas => {
				theirs = areas;
				areas.add("sections", { ...view("Fields").item, id: "fields" } as AreaTool);
				areas.replace("toolbar.text", "text", { ...bar.item, setSections });
			});
			await edit.actions.run("toolbar.mode", { mode: "clip" });
			edit.selectClip(0, 0);
			const unmounted = [...heard];
			await edit.actions.run("toolbar.mode", { mode: "asset" });
			const mounted = [...heard];
			theirs.items<AreaView>("toolbar.text", { every: true })[0]!.setSections!([]);

			expect([unmounted, mounted, heard.length]).toEqual([[], ["mount", "sections acme:fields"], 2]);
		});

		it("shows a plugin's toolbar again once another plugin has shown it elsewhere", async () => {
			await start();
			const bar = view("Bar");
			let theirs!: PluginAreas;
			install(areas => areas.replace("toolbar.text", "text", bar.item));
			edit.use({
				name: "other",
				setup: ({ unstable_areas: areas }) => {
					theirs = areas;
				}
			});
			edit.selectClip(0, 0);
			const elsewhere = document.body.appendChild(document.createElement("div"));
			const [borrowed] = theirs.items<AreaView>("toolbar.text", { every: true });
			borrowed!.mount(elsewhere);
			const taken = elsewhere.contains(bar.element);
			edit.selectClip(0, 1);

			expect([taken, elsewhere.contains(bar.element), visible(bar.element), bar.item.show.mock.calls.at(-1)]).toEqual([true, false, true, [0, 1]]);
		});

		it("shows a plugin's toolbar whose `setSections` throws, and names the plugin", async () => {
			await start();
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			const bar = view("Bar");
			install(areas => {
				areas.add("sections", { ...view("Fields").item, id: "fields" } as AreaTool);
				areas.replace("toolbar.text", "text", {
					...bar.item,
					setSections: () => {
						throw new Error("bug");
					}
				});
			});
			edit.selectClip(0, 0);

			expect([bar.item.show.mock.calls, error.mock.calls.at(-1)?.[0]]).toEqual([[[0, 0]], "[acme]"]);
			error.mockRestore();
		});

		it("takes a removed plugin's section out of our toolbar, disposing its view", async () => {
			await start();
			const fields = view("Fields");
			install(areas => areas.add("sections", { ...fields.item, id: "fields" } as AreaTool));
			edit.selectClip(0, 0);

			edit.removePlugin("acme");

			expect([trigger(".ss-text-toolbar", "acme:fields"), fields.item.dispose.mock.calls.length]).toEqual([null, 1]);
		});
	});

	describe("canvas settings", () => {
		const trigger = (section: string): HTMLElement | null =>
			[...document.querySelectorAll<HTMLElement>(".ss-canvas-toolbar [data-section]")].find(button => button.dataset["section"] === section) ?? null;

		it("adds a plugin's section to the canvas toolbar, as a button whose menu holds its view while open", async () => {
			await start();
			const fields = view("Fields");
			install(areas => areas.add("canvas.settings", { ...fields.item, id: "fields" } as AreaTool));
			const found = trigger("acme:fields")?.getAttribute("aria-label");

			trigger("acme:fields")!.click();
			const menu = fields.element.closest(".ss-canvas-toolbar-popup");
			const open = [menu?.classList.contains("visible"), fields.item.show.mock.calls.length];
			document.body.click();

			expect([found, open, menu?.classList.contains("visible"), fields.item.hide.mock.calls.length]).toEqual(["Fields", [true, 1], false, 1]);
		});

		it("keeps a plugin's section in the canvas strip on a phone", async () => {
			await start("compact");
			const fields = view("Fields");
			install(areas => areas.add("canvas.settings", { ...fields.item, id: "fields" } as AreaTool));

			trigger("acme:fields")!.click();

			expect([
				document.querySelector(".ss-canvas-toolbar")?.getAttribute("data-layout"),
				trigger("acme:fields")!.hidden,
				visible(fields.element),
				fields.element.closest(".ss-canvas-toolbar-popup")?.classList.contains("visible")
			]).toEqual(["strip", false, true, true]);
		});

		it("leaves a phone's section out while no canvas has a tier, as on desktop", async () => {
			await start();
			install(areas => areas.add("canvas.settings", { ...view("Fields").item, id: "fields", tiers: ["compact"] } as AreaTool));

			expect(trigger("acme:fields")).toBeNull();
		});

		it("keeps the canvas toolbar's sections in the order the area gives, through a move and a replace", async () => {
			await start();
			install(areas => {
				areas.add("canvas.settings", { ...view("One").item, id: "one" } as AreaTool);
				areas.add("canvas.settings", { ...view("Two").item, id: "two" } as AreaTool);
				areas.add("canvas.settings", { ...view("Three").item, id: "three" } as AreaTool);
			});
			const order = (): (string | null)[] =>
				[...document.querySelectorAll(".ss-canvas-toolbar [data-section]")].map(button => button.getAttribute("aria-label"));
			const before = order();

			edit.use({
				name: "tidy",
				setup: ({ unstable_areas }) => {
					unstable_areas.move("canvas.settings", "acme:three", "acme:one");
					unstable_areas.replace("canvas.settings", "acme:one", { ...view("Uno").item } as Omit<AreaTool, "id">);
				}
			});

			expect([before, order()]).toEqual([
				["One", "Two", "Three"],
				["Three", "Uno", "Two"]
			]);
		});

		it("takes a removed plugin's section out of the canvas toolbar, disposing its view", async () => {
			await start();
			const fields = view("Fields");
			install(areas => areas.add("canvas.settings", { ...fields.item, id: "fields" } as AreaTool));

			edit.removePlugin("acme");

			expect([trigger("acme:fields"), fields.item.dispose.mock.calls.length]).toEqual([null, 1]);
		});
	});

	describe("field decorations", () => {
		function decoration(id: string, paths?: string[]) {
			const made: Array<{ path: string } & ReturnType<typeof view>> = [];
			const decorate = (path: string) => {
				const decorated = view(path);
				made.push({ path, ...decorated });
				return decorated.item;
			};
			return { item: { id, paths, decorate } as AreaDecoration, made };
		}

		it("puts a plugin's decoration on each of our fields with a path it lists, shown for the selected clip", async () => {
			await start();
			const text = decoration("text", ["asset.font.lineHeight"]);
			const richText = decoration("rich-text", ["asset.style.lineHeight"]);
			install(areas => {
				areas.add("fields", text.item);
				areas.add("fields", richText.item);
			});
			edit.selectClip(0, 0);
			const [made] = text.made;

			expect([
				text.made.map(({ path }) => path),
				!!made?.element.closest('.ss-text-toolbar [data-path="asset.font.lineHeight"]'),
				made?.item.show.mock.calls,
				richText.made.length
			]).toEqual([["asset.font.lineHeight"], true, [[0, 0]], 0]);
		});

		it("keeps a plugin's decoration on its field in the properties panel on a phone", async () => {
			await start("compact");
			const text = decoration("text", ["asset.font.lineHeight"]);
			install(areas => areas.add("fields", text.item));
			edit.selectClip(0, 0);
			press("clip-toolbars:style");

			expect(text.made.map(({ element }) => !!element.closest('.ss-properties [data-path="asset.font.lineHeight"]'))).toEqual([true]);
		});

		it("decorates and locks the fields of a plugin's toolbar as it does ours", async () => {
			await start();
			edit.use({
				name: "acme-bar",
				setup: ({ unstable_areas: areas, unstable_actions: actions }) => {
					const bar = document.createElement("div");
					bar.innerHTML = '<label class="acme" data-path="opacity"></label><input />';
					areas.replace("toolbar.text", "text", { mount: container => container.append(bar), dispose: () => bar.remove() });
					actions.wrap<{ path: string }>("clip.set", action => ({
						...action,
						can: ({ path }) => (path === "opacity" ? "Locked by Acme" : undefined)
					}));
				}
			});
			const every = decoration("every");
			install(areas => areas.add("fields", every.item));
			edit.selectClip(0, 0);

			const field = document.querySelector<HTMLElement>(".acme")!;
			expect([
				every.made.map(({ element, path }) => [path, field.contains(element)]),
				field.title,
				field.nextElementSibling?.hasAttribute("inert")
			]).toEqual([[["opacity", true]], "Locked by Acme", true]);
		});

		it("takes a removed plugin's decorations off our fields, disposing their views", async () => {
			await start();
			const every = decoration("every");
			install(areas => areas.add("fields", every.item));
			edit.selectClip(0, 0);
			const count = every.made.length;

			edit.removePlugin("acme");

			expect([count > 0, every.made.filter(({ element, item }) => element.isConnected || item.dispose.mock.calls.length !== 1)]).toEqual([true, []]);
		});
	});

	describe("field locks", () => {
		// jsdom has no canvas to measure text with, and a changed text clip lays its text out again
		beforeEach(() => jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics));
		afterEach(() => jest.restoreAllMocks());

		const lineHeight = (): HTMLElement => document.querySelector<HTMLElement>('.ss-text-toolbar [data-path="asset.font.lineHeight"]')!;
		const lock = (field: HTMLElement): [string, boolean] => [field.title, !!field.nextElementSibling?.hasAttribute("inert")];

		it("locks a field while a plugin refuses to set its property, with the reason as its title", async () => {
			await start();
			let reason: string | undefined = "Bound to LINE";
			edit.use({
				name: "acme",
				setup: ({ unstable_actions: actions }) =>
					actions.wrap<{ clipId: string; path: string; value: unknown }>("clip.set", action => ({
						...action,
						can: payload => (payload.path === "asset.font.lineHeight" && reason) || action.can?.(payload)
					}))
			});
			edit.selectClip(0, 0);
			const locked = lock(lineHeight());

			reason = undefined;
			await edit.updateClip(0, 0, { length: 3 });

			expect([locked, lock(lineHeight())]).toEqual([
				["Bound to LINE", true],
				["", false]
			]);
		});

		describe("on a plugin's own toolbar", () => {
			let reason: string | undefined;
			const field = (): HTMLElement => document.querySelector<HTMLElement>(".acme")!;
			const marks = () => [
				field().getAttribute("title"),
				field().nextElementSibling!.hasAttribute("inert"),
				field().hasAttribute("data-ss-locked"),
				field().querySelector(".ss-field-decoration") !== null
			];
			const change = () => edit.updateClip(0, 0, { length: edit.getResolvedClip(0, 0)!.length === 3 ? 2 : 3 });

			/** Shows a toolbar whose one field the plugin refuses while `reason` is set, and decorates it if asked */
			async function show(html: string, decorated = false, draw?: (clipIndex: number) => void): Promise<void> {
				await start();
				const holder = document.createElement("div");
				holder.innerHTML = html;
				const nodes = [...holder.childNodes];
				edit.use({
					name: "acme-bar",
					setup: ({ unstable_areas: areas, unstable_actions: actions }) => {
						areas.replace("toolbar.text", "text", {
							mount: container => container.append(...nodes),
							show: draw && ((_, clipIndex) => draw(clipIndex)),
							dispose: () => nodes.forEach(node => node.remove())
						});
						if (decorated) areas.add("fields", { id: "mark", decorate: () => ({ mount: () => {}, dispose: () => {} }) });
						actions.wrap<{ path: string }>("clip.set", action => ({ ...action, can: ({ path }) => (path === "opacity" ? reason : undefined) }));
					}
				});
				edit.selectClip(0, 0);
			}

			/** As a toolbar sets its field up for a clip */
			const set = (title: string, inert: boolean): void => {
				field().title = title;
				field().nextElementSibling!.toggleAttribute("inert", inert);
			};

			beforeEach(() => {
				reason = undefined;
			});

			const OWN = '<div><label class="acme" data-path="opacity" title="Mine"></label><input inert /></div>';
			const BARE = '<div><label class="acme" data-path="opacity"></label><input /></div>';

			it("leaves a field nobody refuses as the plugin has it, through an edit", async () => {
				await show(OWN);
				const before = marks();
				await change();

				expect([before, marks()]).toEqual([
					["Mine", true, false, false],
					["Mine", true, false, false]
				]);
			});

			it.each([
				["its own title and `inert`", OWN, ["Mine", true, false, false]],
				["neither", BARE, [null, false, false, false]]
			])("puts back what a field with %s had, as it unlocks", async (_, html, own) => {
				reason = "Locked by Acme";
				await show(html);
				await change();
				const locked = marks();
				reason = undefined;
				await change();

				expect([locked, marks()]).toEqual([["Locked by Acme", true, true, false], own]);
			});

			it.each([
				["off", true],
				["on", false]
			])("shows the next clip as the toolbar sets it up, with its control turned %s", async (_, first) => {
				reason = "Locked by Acme";
				await show(BARE, false, clipIndex => set(clipIndex ? "Second" : "First", clipIndex ? !first : first));
				const locked = marks();
				reason = undefined;
				edit.selectClip(0, 1);
				const next = marks();
				await change();

				expect([locked, next, marks()]).toEqual([
					["Locked by Acme", true, true, false],
					["Second", !first, false, false],
					["Second", !first, false, false]
				]);
			});

			it("puts back what the toolbar set as it drew a locked clip again", async () => {
				let draws = 0;
				reason = "Locked by Acme";
				await show(BARE, false, () => {
					draws += 1;
					set(`Draw ${draws}`, draws === 1);
				});
				const before = draws;
				install(areas => areas.add("properties.tools", { ...view("More").item, id: "more" }));
				const locked = marks();
				const drawn = draws;
				reason = undefined;
				await change();

				expect([before, drawn > before, locked, marks()]).toEqual([
					1,
					true,
					["Locked by Acme", true, true, false],
					[`Draw ${drawn}`, false, false, false]
				]);
			});

			it("keeps a title the toolbar wrote over the reason, as the lock lifts", async () => {
				reason = "Locked by Acme";
				await show(OWN);
				field().title = "Mine still";
				await change();
				const locked = marks();
				field().title = "Mine at last";
				reason = undefined;
				await change();

				expect([locked, marks()]).toEqual([
					["Locked by Acme", true, true, false],
					["Mine at last", true, false, false]
				]);
			});

			it.each<[string, () => unknown]>([
				["the lock lifts", () => change()],
				["our bars go", () => edit.removePlugin("clip-toolbars")]
			])("takes its marks off a field that another plugin mounts somewhere else, as %s", async (_, act) => {
				reason = "Locked by Acme";
				await show(BARE, true);
				const locked = marks();
				const elsewhere = document.body.appendChild(document.createElement("div"));
				edit.use({
					name: "acme-host",
					setup: ({ unstable_areas: areas }) => areas.items<AreaView>("toolbar.text", { every: true }).forEach(bar => bar.mount(elsewhere))
				});
				reason = undefined;
				await act();

				expect([locked, elsewhere.contains(field()), marks()]).toEqual([["Locked by Acme", true, true, true], true, [null, false, false, false]]);
			});

			it("locks and decorates a label mounted straight into the container", async () => {
				reason = "Locked by Acme";
				await show('<label class="acme" data-path="opacity"></label><input />', true);

				expect(marks()).toEqual(["Locked by Acme", true, true, true]);
			});
		});

		it("sets a clip's property by path through clip.set", async () => {
			await start();
			const clipId = edit.getClipId(0, 0)!;

			await edit.actions.run("clip.set", { clipId, path: "asset.font.lineHeight", value: 2 });

			expect(edit.getResolvedClip(0, 0)?.asset).toMatchObject({ type: "text", text: "Hi", font: { lineHeight: 2 } });
		});
	});
});
