/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { PluginContext, StudioPlugin } from "@core/plugins";
import { assetButtons } from "@core/ui/asset-buttons-plugin";
import { canvasSettings } from "@core/ui/canvas-settings-plugin";
import { canvasZoom } from "@core/ui/canvas-zoom-plugin";
import { UIController } from "@core/ui/ui-controller";

import { mountStudio } from "./helpers/studio-canvas";

let edit: Edit;
let canvas: Canvas;
let ui: UIController | undefined;
let context: PluginContext;

const root = (): HTMLElement => document.querySelector<HTMLElement>("[data-shotstack-studio]")!;
const claimed = (side: string): string => root().style.getPropertyValue(`--ss-stage-claim-${side}`);

/** A studio whose root jsdom lays out at 1180 × 820, with `acme-room` installed before the canvas is made */
async function mount(setup: (given: PluginContext) => void = () => {}, during?: () => void): Promise<void> {
	({ edit, canvas } = await mountStudio(made => {
		root().getBoundingClientRect = () => DOMRect.fromRect({ width: 1180, height: 820 });
		made.use({
			name: "acme-room",
			setup: given => {
				context = given;
				setup(given);
			}
		});
	}, during));
}

const withUI = (): UIController => {
	ui = UIController.create(edit, canvas, { selectionHandles: false });
	return ui;
};

function view() {
	const element = document.createElement("div");
	return {
		element,
		item: {
			mount: jest.fn((container: HTMLElement) => container.append(element)),
			dispose: jest.fn(() => element.remove())
		}
	};
}

afterEach(() => {
	jest.restoreAllMocks();
	ui?.dispose();
	ui = undefined;
	canvas.dispose();
	edit.dispose();
});

describe("canvas room", () => {
	it("a canvas view mounts in the canvas container and leaves with its plugin", async () => {
		await mount();
		withUI();
		const { element, item } = view();
		edit.use({ name: "acme-pane", setup: ({ unstable_areas: areas }) => areas.add("canvas", { id: "pane", ...item }) });
		const mounted = element.parentElement === root();
		edit.plugins.remove("acme-pane");

		expect([mounted, element.isConnected, item.mount.mock.calls.length, item.dispose.mock.calls.length]).toEqual([true, false, 1, 1]);
	});

	it("keeps a canvas view outside the container while off its tier, mounted once", async () => {
		await mount();
		withUI();
		const { element, item } = view();
		edit.use({ name: "acme-pane", setup: ({ unstable_areas: areas }) => areas.add("canvas", { id: "pane", tiers: ["desktop"], ...item }) });
		const tier = jest.spyOn(canvas.getLayoutTier()!, "tier", "get").mockReturnValue("compact");
		edit.editorState.set({ tier: "compact" });
		const away = element.isConnected;
		tier.mockReturnValue("desktop");
		edit.editorState.set({ tier: "desktop" });

		expect([away, element.parentElement === root(), item.mount.mock.calls.length, item.dispose.mock.calls.length]).toEqual([false, true, 1, 0]);
	});

	it("mounts a canvas view once when another arrives as it mounts, each with its own nodes", async () => {
		await mount();
		withUI();
		const first = view();
		const second = view();
		edit.use({
			name: "acme-pane",
			setup: ({ unstable_areas: areas }) => {
				first.item.mount.mockImplementationOnce((container: HTMLElement) => {
					container.append(first.element);
					areas.add("canvas", { id: "second", tiers: ["desktop"], ...second.item });
				});
				areas.add("canvas", { id: "first", ...first.item });
			}
		});
		jest.spyOn(canvas.getLayoutTier()!, "tier", "get").mockReturnValue("compact");
		edit.editorState.set({ tier: "compact" });

		const mounts = [first.item.mount.mock.calls.length, second.item.mount.mock.calls.length];
		expect([mounts, first.element.isConnected, second.element.isConnected]).toEqual([[1, 1], true, false]);
	});

	it("lays out for the tier a view's mount publishes once that mount returns, mounting the view once", async () => {
		await mount();
		const [first, desktop, compact] = [view(), view(), view()];
		first.item.mount.mockImplementationOnce((container: HTMLElement) => {
			container.append(first.element);
			jest.spyOn(canvas.getLayoutTier()!, "tier", "get").mockReturnValue("compact");
			edit.editorState.set({ tier: "compact" });
		});
		edit.use({
			name: "acme-pane",
			setup: ({ unstable_areas: areas }) => {
				areas.add("canvas", { id: "first", ...first.item });
				areas.add("canvas", { id: "desktop", tiers: ["desktop"], ...desktop.item });
				areas.add("canvas", { id: "compact", tiers: ["compact"], ...compact.item });
			}
		});
		withUI();

		expect([first.item.mount.mock.calls.length, ...[first, desktop, compact].map(({ element }) => element.isConnected)]).toEqual([
			1,
			true,
			false,
			true
		]);
	});

	it("claimed room narrows the stage", async () => {
		await mount();
		context.unstable_claimRoom("right", 370);

		expect([context.unstable_getFrame()?.stage, claimed("right")]).toEqual([{ left: 0, top: 0, right: 810, bottom: 820 }, "370px"]);
	});

	it("claims add up and give back", async () => {
		await mount();
		const giveBack = context.unstable_claimRoom("left", 100);
		edit.use({
			name: "acme-other",
			setup: other => {
				other.unstable_claimRoom("left", 50);
			}
		});
		const added = [canvas.getFrame()?.stage.left, claimed("left")];
		giveBack();
		// The plugin leaving gives back nothing twice, so the other plugin's room stays
		edit.plugins.remove("acme-room");
		const kept = [canvas.getFrame()?.stage.left, claimed("left")];
		edit.plugins.remove("acme-other");

		expect([added, kept, [canvas.getFrame()?.stage.left, claimed("left")]]).toEqual([
			[150, "150px"],
			[50, "50px"],
			[0, ""]
		]);
	});

	it("turns down a claim on an unknown side, or of a negative or unreal size", async () => {
		await mount();
		const claims = [
			() => context.unstable_claimRoom("top" as "left", 10),
			() => context.unstable_claimRoom("left", Number.NaN),
			() => context.unstable_claimRoom("left", -1)
		];

		claims.forEach(claim => expect(claim).toThrow(RangeError));
		expect(canvas.getFrame()?.stage).toEqual({ left: 0, top: 0, right: 1180, bottom: 820 });
	});

	it("frame listeners hear a zoom and a claim", async () => {
		await mount();
		const heard: Array<number | undefined> = [];
		const off = context.unstable_onFrame(() => heard.push(context.unstable_getFrame()?.stage.bottom));
		canvas.setZoom(0.5);
		context.unstable_claimRoom("bottom", 120);
		off();
		canvas.setZoom(1);

		expect(heard).toEqual([820, 700]);
	});

	it("registerUtility mounts through canvas", async () => {
		await mount();
		const { element, item } = view();
		withUI().registerUtility(item, "acme-utility");
		const mounted = element.parentElement === root();
		edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "acme-utility") });
		const removed = element.isConnected;
		edit.plugins.remove("acme-bare");
		const back = element.parentElement === root();
		ui?.dispose();

		expect([mounted, removed, back, item.mount.mock.calls.length, item.dispose.mock.calls.length]).toEqual([true, false, true, 1, 1]);
	});

	it("a claim made before the canvas exists narrows the stage it loads with", async () => {
		let before: unknown[] = [];
		await mount(given => {
			given.unstable_claimRoom("right", 200);
			before = [given.unstable_getFrame(), given.unstable_getLayout()];
		});

		expect([before, context.unstable_getFrame()?.stage, claimed("right")]).toEqual([
			[null, { toolbars: "top", properties: null, panels: "right" }],
			{ left: 0, top: 0, right: 980, bottom: 820 },
			"200px"
		]);
	});

	it("counts a claim made while the canvas loads", async () => {
		await mount(undefined, () => context.unstable_claimRoom("right", 200));

		expect([context.unstable_getFrame()?.stage, claimed("right")]).toEqual([{ left: 0, top: 0, right: 980, bottom: 820 }, "200px"]);
	});

	it("puts our asset bar back in its place in the canvas container when the plugin that removed it leaves", async () => {
		await mount();
		withUI();
		const children = () => [...root().children];
		const bar = root().querySelector(".ss-asset-toolbar")!;
		const place = children().indexOf(bar);
		edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "asset-buttons:assets") });
		const removed = !root().contains(bar);
		edit.plugins.remove("acme-bare");

		// Something sits after it, so a bar put back at the end would show as moved
		expect([place > -1 && place < children().length - 1, removed, children().indexOf(bar)]).toEqual([true, true, place]);
	});

	it("keeps our asset bar out of a root the host had detached when a plugin removed it, and puts it back when the plugin leaves", async () => {
		await mount();
		withUI();
		const host = root();
		const bar = host.querySelector(".ss-asset-toolbar")!;
		const place = [...host.children].indexOf(bar);
		host.remove();
		edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("canvas", "asset-buttons:assets") });
		document.body.append(host);
		const out = !host.contains(bar);
		edit.plugins.remove("acme-bare");

		expect([out, [...host.children].indexOf(bar)]).toEqual([true, place]);
	});

	it.each<[string, string, () => StudioPlugin]>([
		["asset-buttons", "assets", assetButtons],
		["canvas-settings", "settings", canvasSettings],
		["canvas-zoom", "zoom", canvasZoom]
	])("puts `%s` back in its place, taken out and used again, and a kit's view in the same one", async (name, item, plugin) => {
		await mount();
		withUI();
		const order = () => [...root().children].map(({ className }) => className);
		const first = order();
		edit.removePlugin(name);
		const without = order();
		edit.use(plugin());
		const back = order();
		const { element, item: theirs } = view();
		element.className = "acme";
		edit.use({ name: "acme-kit", setup: ({ unstable_areas: areas }) => areas.replace("canvas", `${name}:${item}`, theirs) });
		const replaced = order();
		edit.removePlugin("acme-kit");

		const place = first.findIndex((shown, at) => shown !== without[at]);
		expect([first.length - without.length, back, replaced, order()]).toEqual([1, first, without.toSpliced(place, 0, "acme"), first]);
	});

	it("marks the root only while room is claimed", async () => {
		await mount();
		const marked = (): boolean => root().hasAttribute("data-ss-claimed");
		const before = marked();
		const giveBack = context.unstable_claimRoom("bottom", 120);
		const held = marked();
		giveBack();

		expect([before, held, marked()]).toEqual([false, true, false]);
	});
});
