/**
 * @jest-environment jsdom
 */
import { Canvas } from "@canvas/shotstack-canvas";
import type { AreaButton } from "@core/areas";
import { Edit } from "@core/edit-session";
import type { PluginAreas, StudioPlugin } from "@core/plugins";
import type { LayoutTier } from "@core/ui/layout-tier";
import { UIController, type UIControllerOptions } from "@core/ui/ui-controller";
import * as pixi from "pixi.js";

import installFakeWebGL from "./helpers/fake-webgl";
import standInCanvas from "./helpers/stand-in-canvas";
import { frames, mountStudio } from "./helpers/studio-canvas";

jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

const FRAME = { left: 0, top: 0, right: 1920, bottom: 1080 };
const TIERS: LayoutTier[] = ["desktop", "touch-wide", "compact"];
const PIECES = [
	"keyframe-markers",
	"generation",
	"selection-handles",
	"asset-buttons",
	"canvas-settings",
	"canvas-zoom",
	"clip-toolbars",
	"properties-panel",
	"panel-dock"
];

let edit: Edit;
let uis: UIController[];

const host = (): HTMLElement => document.body.appendChild(document.createElement("div"));
/** A stand-in on the tier the edit has, as each canvas publishes its own there */
const standIn = () =>
	standInCanvas({
		getLayoutTier: () => ({ tier: edit.editorState.get().tier }),
		getFrame: () => ({ frame: FRAME, stage: FRAME }),
		zoomBy: jest.fn(),
		zoomToFit: jest.fn()
	});
const create = (options?: UIControllerOptions, canvas: Canvas = standIn()): UIController => {
	const ui = UIController.create(edit, canvas, options);
	uis.push(ui);
	return ui;
};
const minimal = (): UIController => {
	const ui = UIController.minimal(edit);
	uis.push(ui);
	return ui;
};
const mounted = (ui: UIController): HTMLElement => {
	const root = host();
	ui.mount(root);
	return root;
};
const installed = (names = PIECES): string[] => names.filter(name => edit.plugins.has(name));
/** Everything a UI put in the page, in order */
const nodes = (root: HTMLElement): string[] =>
	[...root.children].map(node => `${node.className} ${(node as HTMLElement).hidden} ${node.querySelectorAll("*").length}`);
const bars = (root: HTMLElement): string[] => [...root.querySelectorAll(".visible")].map(({ className }) => className);
const TEXT_BAR = "ss-toolbar ss-text-toolbar visible";

const open = async (): Promise<void> => {
	edit = new Edit({
		timeline: { tracks: [{ clips: [{ asset: { type: "text", text: "Original" }, start: 0, length: 1 }] }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
	await edit.load();
	edit.selectClip(0, 0);
};

beforeEach(async () => {
	uis = [];
	// Measuring text needs a DOM canvas; its size doesn't matter here.
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	await open();
});

afterEach(() => {
	uis.forEach(ui => ui.dispose());
	edit.dispose();
	jest.useRealTimers();
	jest.restoreAllMocks();
	document.body.replaceChildren();
});

describe("two UIs on one edit", () => {
	describe.each(TIERS)("on %s", tier => {
		let alone: [string[], readonly unknown[]];
		const shown = (root: HTMLElement): typeof alone => [nodes(root), edit.roomClaims.items()];

		beforeEach(() => {
			edit.editorState.set({ tier });
			const ui = create();
			alone = shown(mounted(ui));
			ui.dispose();
		});

		it("the second has all that one alone has once the first goes, and the first leaves nothing", () => {
			const first = create();
			const one = mounted(first);
			const two = mounted(create());
			const both = [nodes(one), shown(two)];
			first.dispose();

			expect(both).toEqual([[], alone]);
			expect([nodes(one), shown(two), installed()]).toEqual([[], alone, PIECES]);
			uis[2]!.dispose();
			expect([nodes(two), edit.roomClaims.items(), installed()]).toEqual([[], [], []]);
		});

		it("the first has it all back once the second goes", () => {
			const first = create();
			const one = mounted(first);
			const second = create();
			const two = mounted(second);
			second.dispose();

			expect([shown(one), nodes(two), installed()]).toEqual([alone, [], PIECES]);
		});
	});

	it("the second's bars follow the selection once the first goes", () => {
		const first = create();
		mounted(first);
		const two = mounted(create());
		first.dispose();
		const kept = bars(two);
		edit.clearSelection();
		const cleared = bars(two);
		edit.selectClip(0, 0);

		expect([kept, cleared, bars(two)]).toEqual([[TEXT_BAR], [], [TEXT_BAR]]);
	});

	it("the first keeps its views until the second mounts", () => {
		const one = mounted(create());
		const before = [...one.children];
		const second = create();
		// Places the views again
		second.registerUtility({ mount: () => {}, dispose: () => {} });
		const waiting = [...one.children];
		const two = mounted(second);

		expect([before.length > 0, waiting.every((node, at) => node === before[at]), waiting.length]).toEqual([true, true, before.length]);
		expect([one.children.length, bars(two)]).toEqual([0, [TEXT_BAR]]);
	});

	it("the second has it all when the first goes between its making and its mount", () => {
		const first = create();
		const one = mounted(first);
		const second = create();
		first.dispose();
		const between = [nodes(one), installed()];
		const two = mounted(second);

		expect([between, bars(two)]).toEqual([[[], PIECES], [TEXT_BAR]]);
	});

	it("the one made last shows the views, though the one before mounts after it", () => {
		const first = create();
		const two = mounted(create());
		const one = mounted(first);

		expect([bars(one), bars(two)]).toEqual([[], [TEXT_BAR]]);
	});

	it("one disposed before its canvas loads takes nothing as that canvas mounts it", () => {
		const first = create();
		const two = mounted(create());
		first.dispose();
		const one = mounted(first);

		expect([nodes(one), bars(two)]).toEqual([[], [TEXT_BAR]]);
	});

	describe("whose piece it is", () => {
		const theirs = (name: string): StudioPlugin => ({ name, setup: () => {} });

		it("one the host installed stays when both go", () => {
			edit.use(theirs("panel-dock"));
			const first = create();
			const second = create();
			first.dispose();
			second.dispose();

			expect(installed()).toEqual(["panel-dock"]);
		});

		it("one the host put in place of ours stays when both go", () => {
			const first = create();
			const second = create();
			edit.removePlugin("panel-dock");
			edit.use(theirs("panel-dock"));
			first.dispose();
			second.dispose();

			expect(installed()).toEqual(["panel-dock"]);
		});

		it("ours, held out by a kit, comes back for the UI that is left and goes with it", () => {
			edit.use({ name: "acme-kit", setup: ({ unstable_replace }) => unstable_replace("clip-toolbars", theirs("acme-bars")) });
			const first = create();
			mounted(first);
			const second = create();
			const two = mounted(second);
			first.dispose();
			const held = bars(two);
			edit.removePlugin("acme-kit");
			const back = bars(two);
			second.dispose();

			expect([held, back, installed()]).toEqual([[], [TEXT_BAR], []]);
		});
	});

	it.each([
		["merge-fields", { mergeFields: true }, { mergeFields: false }],
		["selection-handles", { selectionHandles: true }, { selectionHandles: false }]
	])("%s is in while a UI that asked for it is there", (name, on, off) => {
		const has = (first: UIControllerOptions, second: UIControllerOptions): boolean[] => {
			const pair = [create(first), create(second)];
			return [
				edit.plugins.has(name),
				...pair.map(ui => {
					ui.dispose();
					return edit.plugins.has(name);
				})
			];
		};

		expect([has(on, off), has(off, on), has(on, on), has(off, off)]).toEqual([
			[true, false, false],
			[true, true, false],
			[true, true, false],
			[false, false, false]
		]);
	});

	it("a button one UI registered again keeps its latest label as another UI with that id comes and goes", () => {
		const [first, second] = [create(), create()];
		const register = (ui: UIController, tooltip: string) => ui.registerButton({ id: "text", icon: "", tooltip });
		register(first, "First");
		register(first, "Second");
		register(second, "Other");
		second.dispose();

		expect(edit.areas.items<AreaButton>("canvas.buttons", []).map(({ label }) => label)).toEqual(["Second"]);
	});

	it("a button on each shows in one bar, where the UI that registered an id last answers it until it goes", () => {
		const heard: string[] = [];
		const register = (ui: UIController, name: string, id: string): void => {
			ui.registerButton({ id, icon: "<svg></svg>", tooltip: name });
			ui.on(`button:${id}`, () => heard.push(name));
		};
		const buttons = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-button-id]")];
		const press = (root: HTMLElement) => buttons(root).forEach(button => button.click());
		const first = create();
		const one = mounted(first);
		register(first, "first", "text");
		register(first, "own", "logo");
		const second = create();
		const two = mounted(second);
		register(second, "second", "text");
		press(two);
		const both = [buttons(one).length, heard.splice(0)];
		second.dispose();
		press(one);

		expect([both, heard]).toEqual([
			[0, ["second", "own"]],
			["first", "own"]
		]);
	});

	describe.each([
		["a bar", "desktop", ".ss-toolbar.visible [data-text-edit-area]"],
		["a docked pane", "touch-wide", ".ss-properties .ss-plugin-tool:not([hidden]) [data-text-edit-area]"]
	] as const)("while text typed in %s waits to apply", (_, tier, selector) => {
		const field = (root: HTMLElement) => root.querySelector<HTMLTextAreaElement>(selector);
		const text = () => (edit.getEdit().timeline.tracks[0]!.clips[0]!.asset as { text?: string }).text;
		const type = (root: HTMLElement): HTMLTextAreaElement | null => {
			const area = field(root);
			if (!area) return null;
			area.focus();
			area.value = "Typed";
			area.dispatchEvent(new Event("input", { bubbles: true }));
			return area;
		};
		/** What applied, then what one undo leaves */
		const applied = async (): Promise<unknown[]> => {
			await jest.advanceTimersByTimeAsync(1000);
			const typed = text();
			await edit.undo();
			return [typed, text(), edit.canUndo];
		};
		const ONCE = ["Typed", "Original", false];

		beforeEach(() => {
			edit.editorState.set({ tier });
			jest.useFakeTimers();
		});

		it("the second mounting applies it, and shows it", async () => {
			const one = mounted(create());
			const second = create();
			type(one);
			const two = mounted(second);
			await jest.advanceTimersByTimeAsync(0);
			const shows = field(two)?.value;

			expect([shows, await applied()]).toEqual(["Typed", ONCE]);
		});

		it("the first going ahead of the second's mount applies it", async () => {
			const first = create();
			const one = mounted(first);
			const second = create();
			type(one);
			first.dispose();
			await jest.advanceTimersByTimeAsync(0);
			const two = mounted(second);
			const shows = field(two)?.value;

			expect([shows, await applied()]).toEqual(["Typed", ONCE]);
		});

		it("the second going applies it, and the first shows it", async () => {
			const one = mounted(create());
			const second = create();
			type(mounted(second));
			second.dispose();
			await jest.advanceTimersByTimeAsync(0);
			const shows = field(one)?.value;

			expect([shows, await applied()]).toEqual(["Typed", ONCE]);
		});

		it("the first going leaves the second's field its focus and its text", async () => {
			const first = create();
			mounted(first);
			const two = mounted(create());
			const area = type(two);
			first.dispose();
			const kept = [document.activeElement === area, area?.isConnected, area?.value, text()];

			expect([kept, await applied()]).toEqual([[true, true, "Typed", "Original"], ONCE]);
		});
	});

	describe("a plugin's own view in `canvas`", () => {
		let log: string[];
		let roots: HTMLElement[];
		/** Logs where it mounts, by the order the UIs mounted in. `left` runs as it is disposed. */
		const watch = (left: (areas: PluginAreas) => void = () => {}): void => {
			log = [];
			roots = [];
			edit.use({
				name: "acme",
				setup: ({ unstable_areas: areas }) =>
					areas.add("canvas", {
						id: "view",
						mount: container => log.push(`mounts in ${roots.indexOf(container)}`),
						dispose: () => {
							left(areas);
							log.push("goes");
						}
					})
			});
		};
		const mount = (ui: UIController): void => {
			roots.push(host());
			ui.mount(roots.at(-1)!);
		};

		it.each<[string, ((areas: PluginAreas) => void) | undefined]>([
			["", undefined],
			[", though it changes the area as it goes", areas => areas.move("canvas", "acme:view")]
		])("leaves one UI before it joins the other%s", (_, left) => {
			watch(left);
			const [first, second] = [create(), create()];
			mount(first);
			mount(second);
			const handed = [...log];
			first.dispose();
			const kept = log.length;
			const third = create();
			mount(third);
			third.dispose();

			expect([handed, kept]).toEqual([["mounts in 0", "goes", "mounts in 1"], 3]);
			expect(log.slice(kept)).toEqual(["goes", "mounts in 2", "goes", "mounts in 1"]);
		});

		describe("beside a minimal UI", () => {
			it.each<[string, () => UIController[]]>([
				["made after", () => [create(), minimal()]],
				["made first", () => [minimal(), create()].reverse()]
			])("stays with the full one, the minimal one %s", (_, make) => {
				watch();
				const [full, small] = make();
				mount(full!);
				mount(small!);
				const both = [[...log], bars(roots[0]!), nodes(roots[1]!)];
				full!.dispose();

				expect(both).toEqual([["mounts in 0"], [TEXT_BAR], []]);
				expect([log.slice(1), nodes(roots[0]!), nodes(roots[1]!), installed()]).toEqual([["goes", "mounts in 1"], [], [], []]);
			});

			it("moves to a full one as that mounts, and stays as the minimal one goes", () => {
				watch();
				const full = create();
				const small = minimal();
				mount(small);
				mount(full);
				small.dispose();

				expect([log, bars(roots[1]!)]).toEqual([["mounts in 0", "goes", "mounts in 1"], [TEXT_BAR]]);
			});
		});
	});

	it("a UI's own utility stays in it while another shows the views", () => {
		const first = create();
		const own = document.createElement("i");
		const dispose = jest.fn(() => own.remove());
		first.registerUtility({ mount: container => container.append(own), dispose });
		const one = mounted(first);
		mounted(create());

		expect([[...one.children], dispose.mock.calls.length]).toEqual([[own], 0]);
	});

	it("the zoom buttons reach the edit's canvas once the first goes", () => {
		edit.editorState.set({ tier: "touch-wide" });
		const canvases = [standIn(), standIn()];
		const [first] = canvases.map(canvas => {
			edit.setCanvas(canvas);
			return create({}, canvas);
		});
		first!.dispose();
		const two = mounted(uis[1]!);
		["in", "out", "fit"].forEach(name => two.querySelector<HTMLElement>(`.ss-canvas-zoom-${name}`)?.click());

		expect(canvases.map(({ zoomBy, zoomToFit }) => [zoomBy.mock.calls, zoomToFit.mock.calls.length])).toEqual([
			[[], 0],
			[[[1.2], [1 / 1.2]], 1]
		]);
	});
});

it("a view that changes `canvas` each time it mounts stops, and says so", () => {
	const error = jest.spyOn(console, "error").mockImplementation(() => {});
	let mounts = 0;
	edit.use({
		name: "acme",
		setup: ({ unstable_areas: areas }) => {
			// It gives up in the end, so a UI that never stops it fails here and doesn't hang
			const again = () => ({
				mount: () => {
					mounts += 1;
					if (mounts < 500) areas.replace("canvas", "acme:view", again());
				},
				dispose: () => {}
			});
			areas.add("canvas", { id: "view", ...again() });
		}
	});
	const root = mounted(create());

	expect([mounts, error.mock.calls, bars(root)]).toEqual([
		100,
		[["A view changes the `canvas` area each time it mounts, so the area stays as it is"]],
		[TEXT_BAR]
	]);
});

describe("one UI mounted again", () => {
	/** Logs what a plugin's view on one tier goes through */
	const watch = (tier: LayoutTier): string[] => {
		const log: string[] = [];
		const node = document.createElement("i");
		edit.use({
			name: "acme",
			setup: ({ unstable_areas: areas }) =>
				areas.add("canvas", {
					id: "view",
					tiers: [tier],
					mount: container => {
						container.append(node);
						log.push(`mounts in ${container.id}`);
					},
					hide: () => log.push("hides"),
					dispose: () => {
						node.remove();
						log.push("goes");
					}
				})
		});
		return log;
	};
	const roots = (): HTMLElement[] => ["one", "two"].map(id => Object.assign(host(), { id }));

	it.each(TIERS)("in another root moves all it has there on %s", tier => {
		edit.editorState.set({ tier });
		const ui = create();
		const [one, two] = roots();
		ui.mount(one!);
		const before = [nodes(one!), edit.roomClaims.items()];
		ui.mount(two!);
		const after = [nodes(two!), edit.roomClaims.items()];
		const left = one!.childNodes.length;
		ui.dispose();

		expect([after, left]).toEqual([before, 0]);
		expect([two!.childNodes.length, edit.roomClaims.items()]).toEqual([0, []]);
	});

	it("in another root takes each view out of the first before it mounts, one waiting for its tier included", () => {
		const log = watch("compact");
		edit.editorState.set({ tier: "compact" });
		const ui = create();
		const [one, two] = roots();
		ui.mount(one!);
		edit.editorState.set({ tier: "desktop" });
		ui.mount(two!);
		const moved = [...log];
		edit.editorState.set({ tier: "compact" });

		expect([moved, log.slice(moved.length)]).toEqual([["mounts in one", "hides", "goes"], ["mounts in two"]]);
		expect(one!.childNodes.length).toBe(0);
	});

	it("in another root applies the text that waits as one step, and shows it there", async () => {
		jest.useFakeTimers();
		const ui = create();
		const [one, two] = roots();
		const field = (root: HTMLElement) => root.querySelector<HTMLTextAreaElement>(".ss-toolbar.visible [data-text-edit-area]");
		const text = () => (edit.getEdit().timeline.tracks[0]!.clips[0]!.asset as { text?: string }).text;
		ui.mount(one!);
		const area = field(one!)!;
		area.focus();
		area.value = "Typed";
		area.dispatchEvent(new Event("input", { bubbles: true }));
		ui.mount(two!);
		await jest.advanceTimersByTimeAsync(1000);
		const typed = [text(), field(two!)?.value];
		await edit.undo();

		expect([typed, text(), edit.canUndo]).toEqual([["Typed", "Typed"], "Original", false]);
	});

	it("in the same root leaves its views as they are", () => {
		const log = watch("desktop");
		const ui = create();
		const [one] = roots();
		ui.mount(one!);
		const before = [...one!.children];
		ui.mount(one!);

		expect([log, [...one!.children].every((node, at) => node === before[at]), one!.children.length]).toEqual([
			["mounts in one"],
			true,
			before.length
		]);
	});
});

describe("two canvases on one edit", () => {
	let canvases: Canvas[];

	const one = async (): Promise<void> => {
		edit.dispose();
		const studio = await mountStudio();
		edit = studio.edit;
		canvases = [studio.canvas];
		create({}, canvases[0]);
		edit.selectClip(0, 0);
	};
	/** A second canvas and its UI, made but not loaded */
	const another = (): void => {
		canvases.push(new Canvas(edit));
		create({}, canvases[1]);
	};
	/** Loads a canvas in a root of its own */
	const load = async (canvas: Canvas): Promise<void> => {
		document.body.innerHTML = "<div data-shotstack-studio></div>";
		await canvas.load();
		canvas.application.stop();
	};
	/** A second canvas and its UI, loaded in place of the first's root while both are still there */
	const both = async (): Promise<UIController[]> => {
		await one();
		another();
		await load(canvases[1]!);
		return uis;
	};
	/** How many parts each overlay draws */
	const drawn = (canvas: Canvas): number[] => {
		frames(canvas, 1);
		// The canvas's own guides are the one drawing beside the overlays' layers
		const layers = canvas.overlayContainer.children.filter(layer => !(layer instanceof pixi.Graphics));
		return layers.map(layer => layer.children.filter(({ visible }) => visible).length);
	};

	/** The width on screen of a corner handle, on the canvas that has them */
	const corner = (canvas: Canvas): number | undefined => {
		frames(canvas, 1);
		const parts = (node: pixi.Container): pixi.Container[] => [node, ...node.children.flatMap(parts)];
		return parts(canvas.overlayContainer)
			.find(({ cursor, visible }) => cursor && visible)
			?.getBounds().width;
	};

	afterEach(() => canvases[1]?.dispose());

	it("the second keeps its tier and its handles as the first goes", async () => {
		const [first] = await both();
		const before = [edit.editorState.get().tier, drawn(canvases[1]!), drawn(canvases[0]!)];
		first!.dispose();
		canvases[0]!.dispose();

		expect([before, [edit.editorState.get().tier, drawn(canvases[1]!)]]).toEqual([
			["desktop", [1], []],
			["desktop", [1]]
		]);
	});

	it("canvas.zoom zooms the second as the first goes, and refuses once both have", async () => {
		const [first] = await both();
		const zoom = canvases[1]!.getZoom();
		first!.dispose();
		canvases[0]!.dispose();
		await edit.actions.run("canvas.zoom", "in");
		const zoomed = canvases[1]!.getZoom();
		await edit.actions.run("canvas.zoom", "fit");
		const seen = [zoomed / zoom, canvases[1]!.getZoom(), edit.editorState.get().canvasZoom];
		uis[1]!.dispose();
		canvases.splice(1)[0]!.dispose();

		expect([seen, edit.actions.can("canvas.zoom", "in")]).toEqual([[expect.closeTo(1.2), zoom, zoom], "No canvas is loaded"]);
	});

	it("zooming the first leaves the second's handles their size", async () => {
		await both();
		drawn(canvases[1]!);
		const size = () => {
			const { width, height } = canvases[1]!.overlayContainer.getLocalBounds();
			return [width, height];
		};
		const before = [size(), canvases.map(canvas => canvas.getZoom())];
		canvases[0]!.getRootElement()!.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -100 }));
		drawn(canvases[1]!);
		const [first, second] = canvases.map(canvas => canvas.getZoom());

		expect([size(), [first! / Math.E, second]]).toEqual([before[0], [expect.closeTo(before[1]![0] as number), before[1]![1]]]);
		expect(edit.editorState.get().canvasZoom).toBe(second);
	});

	describe("the first has the handles, at their size, and the edit's zoom", () => {
		const zoomed = () => {
			canvases[0]!.setZoom(2);
			return [corner(canvases[0]!), edit.editorState.get().canvasZoom, edit.getCanvas() === canvases[0]];
		};
		const its = [expect.closeTo(8), 2, true];

		it("while the second is only made", async () => {
			await one();
			another();
			const seen = zoomed();
			canvases.pop();

			expect(seen).toEqual(its);
		});

		it("when the second fails to load", async () => {
			await one();
			another();
			document.body.innerHTML = "";
			await expect(canvases[1]!.load()).rejects.toThrow("not found");
			const seen = zoomed();
			canvases.pop();

			expect(seen).toEqual(its);
		});

		it("when it finishes loading after the second, however the second is zoomed", async () => {
			await one();
			canvases.pop()!.dispose();
			another();
			another();
			const [late, early] = canvases as [Canvas, Canvas];
			const init = late.application.init.bind(late.application);
			jest.spyOn(late.application, "init").mockImplementation(async options => {
				await load(early);
				await init(options);
			});
			await load(late);
			const seen = zoomed();
			early.setZoom(3);

			expect([seen, corner(early), corner(late), edit.editorState.get().canvasZoom]).toEqual([its, undefined, its[0], 2]);
		});

		it("once it loads again after the second", async () => {
			await both();
			const before = [corner(canvases[0]!), corner(canvases[1]!)];
			await load(canvases[0]!);

			expect([before, zoomed(), corner(canvases[1]!)]).toEqual([[undefined, its[0]], its, undefined]);
		});
	});

	it("a plugin's guide goes from the first as the second loads", async () => {
		await one();
		another();
		edit.use({ name: "acme-guide", setup: ({ unstable_guides: guides }) => guides.show("canvas", "x", 100) });
		const lit = () =>
			canvases[0]!.overlayContainer.children.filter(child => child instanceof pixi.Graphics && child.getLocalBounds().width > 0).length;
		const before = lit();
		await load(canvases[1]!);
		edit.removePlugin("acme-guide");

		expect([before, lit()]).toEqual([1, 0]);
	});

	it("an overlay leaves the first before it joins the second, one added later included", async () => {
		const log: string[] = [];
		await both();
		const watch = (name: string): void =>
			edit.use({
				name,
				setup: ({ unstable_registerCanvasOverlay }) =>
					unstable_registerCanvasOverlay({
						mount: layer => log.push(`${name} mounts in ${canvases.findIndex(({ overlayContainer }) => overlayContainer === layer.parent)}`),
						dispose: () => log.push(`${name} goes`)
					})
			});
		watch("acme-late");
		canvases[0]!.dispose();
		const second = [...log];
		canvases.push(new Canvas(edit));
		document.body.innerHTML = "<div data-shotstack-studio></div>";
		await canvases[2]!.load();
		canvases[2]!.application.stop();
		const third = [...log];
		canvases[1]!.dispose();
		const kept = log.length === third.length;
		canvases.splice(1, 1);

		expect([second, third, kept]).toEqual([["acme-late mounts in 1"], ["acme-late mounts in 1", "acme-late goes", "acme-late mounts in 2"], true]);
	});
});

describe("two canvases in one root on a touch screen", () => {
	const MARKED = ["compact", true, "62px"];
	const CLEAR = [undefined, false, ""];
	let root: HTMLElement;
	/** What the stylesheet reads off the root */
	const marks = () => [root.dataset["ssTier"], root.hasAttribute("data-ss-claimed"), root.style.getPropertyValue("--ss-stage-claim-bottom")];
	const load = async () => {
		const canvas = new Canvas(edit);
		const ui = create({}, canvas);
		await canvas.load();
		canvas.application.stop();
		return { canvas, ui };
	};

	beforeEach(() => {
		installFakeWebGL();
		const media = (query: string) => ({ media: query, matches: query === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} });
		jest.spyOn(window, "matchMedia").mockImplementation(media as unknown as typeof window.matchMedia);
		document.body.innerHTML = "<div data-shotstack-studio></div>";
		root = document.querySelector<HTMLElement>("[data-shotstack-studio]")!;
		root.getBoundingClientRect = () => ({ width: 390, height: 640 }) as DOMRect;
	});

	it("the first leaves the second's marks as it goes, and the second clears them", async () => {
		const first = await load();
		const alone = marks();
		const second = await load();
		const both = marks();
		first.ui.dispose();
		first.canvas.dispose();
		const left = marks();
		second.ui.dispose();
		second.canvas.dispose();

		expect([alone, both, left, marks()]).toEqual([MARKED, MARKED, MARKED, CLEAR]);
	});

	it("the first leaves them though its own edit gives up its room", async () => {
		const first = await load();
		const before = edit;
		await open();
		const second = await load();
		first.ui.dispose();
		const without = marks();
		first.canvas.dispose();
		before.dispose();
		const left = marks();
		second.canvas.dispose();

		expect([without, left, marks()]).toEqual([MARKED, MARKED, CLEAR]);
	});

	it("the first clears what it marks after the second goes", async () => {
		const first = await load();
		const second = await load();
		second.ui.dispose();
		second.canvas.dispose();
		edit.roomClaims.add({ side: "bottom", px: 10 });
		const again = marks();
		first.canvas.dispose();

		expect([again.slice(1), marks()]).toEqual([[true, "10px"], CLEAR]);
	});
});
