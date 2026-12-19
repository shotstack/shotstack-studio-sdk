/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";

import type { PluginContext } from "../src/index";
import sceneStrip from "./helpers/scene-strip";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: new (jest.requireActual("@core/events/asset-load-tracker").AssetLoadTracker)()
	}))
}));

const image = (name: string, start: number, length: number) =>
	({ asset: { type: "image", src: `https://example.com/${name}.jpg` }, start, length }) as Clip;

let coarse: boolean;
let width: number;
let pointerListeners: Set<() => void>;
let edit: Edit;
let timeline: Timeline;
let container: HTMLElement;

beforeEach(() => {
	coarse = false;
	width = 1100;
	pointerListeners = new Set();
	window.matchMedia = jest.fn(
		(media: string) =>
			({
				media,
				get matches() {
					return media === "(pointer: coarse)" && coarse;
				},
				addEventListener: (_: string, listener: () => void) => pointerListeners.add(listener),
				removeEventListener: (_: string, listener: () => void) => pointerListeners.delete(listener)
			}) as unknown as MediaQueryList
	);
	Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 800 });
});

afterEach(() => {
	if (timeline.element.isConnected) timeline.dispose();
	container.remove();
	edit.dispose();
	jest.restoreAllMocks();
});

/** A real edit of three scenes under a real timeline. `before` runs ahead of the timeline's load. */
async function mount(before?: () => void): Promise<void> {
	edit = new Edit({
		timeline: { tracks: [{ clips: [image("a", 0, 2), image("b", 2, 2), image("c", 4, 2)] }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 30 }
	});
	await edit.load();
	before?.();
	container = document.createElement("div");
	container.getBoundingClientRect = () => ({ width, height: 300 }) as DOMRect;
	document.body.append(container);
	timeline = new Timeline(edit, container, { actionBar: "never" });
	await timeline.load();
}

/** A phone has a coarse pointer and a narrow container */
function becomePhone(phone: boolean): void {
	coarse = phone;
	width = phone ? 360 : 1100;
	pointerListeners.forEach(listener => listener());
}

const ours = () => container.querySelector(".ss-timeline-tracks") !== null;
const scenes = () => [...container.querySelectorAll<HTMLElement>(".acme-scene")].map(scene => scene.textContent);
const tool = (name: string) => container.querySelector<HTMLButtonElement>(`[data-tool="${name}"]`)!;

/** A tap's action runs once the edit's command queue reaches it */
const settled = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

/** A finger's tap: the pointer events a touch screen sends, then the click */
function tap(target: HTMLElement): void {
	["pointerdown", "pointerup"].forEach(type => {
		// jsdom has no PointerEvent
		const press = new MouseEvent(type, { bubbles: true, cancelable: true });
		Object.defineProperty(press, "pointerType", { value: "touch" });
		target.dispatchEvent(press);
	});
	target.click();
}

describe("the timeline area", () => {
	it("shows a plugin's timeline in our timeline's place, and ours again once the plugin goes", async () => {
		await mount();
		const before = ours();
		edit.use(sceneStrip());
		const replaced = [ours(), scenes(), timeline.element.isConnected];
		edit.removePlugin("acme-scenes");
		const back = [ours(), container.querySelectorAll(".ss-clip").length, scenes()];

		expect([before, replaced, back]).toEqual([true, [false, ["0s, 2s", "2s, 2s", "4s, 2s"], true], [true, 3, []]]);
	});

	it("shows the later of two replacements, and the earlier once the later goes", async () => {
		await mount();
		const blank = {
			name: "acme-blank",
			setup: ({ unstable_areas: areas }: PluginContext) =>
				areas.replace("timeline", "timeline", { mount: (host: HTMLElement) => host.append("blank"), dispose: () => undefined })
		};
		jest.spyOn(console, "warn").mockImplementation(() => undefined);
		edit.use(sceneStrip());
		edit.use(blank);
		const later = [container.querySelectorAll(".ss-timeline-view").length, scenes().length, timeline.element.textContent];
		edit.removePlugin("acme-blank");

		expect([later, container.querySelectorAll(".ss-timeline-view").length, scenes().length]).toEqual([[1, 0, "blank"], 1, 3]);
	});

	it("starts with a plugin's timeline installed before ours loads", async () => {
		await mount(() => edit.use(sceneStrip()));

		expect([ours(), scenes()]).toEqual([false, ["0s, 2s", "2s, 2s", "4s, 2s"]]);
	});

	it("leaves our timeline unbuilt while replaced, so edits draw nothing of ours", async () => {
		await mount();
		edit.use(sceneStrip());
		await edit.addClip(0, image("d", 6, 1));

		expect([ours(), container.querySelectorAll(".ss-clip").length, scenes()]).toEqual([false, 0, ["0s, 2s", "2s, 2s", "4s, 2s", "6s, 1s"]]);
	});

	it("leaves playback to the replacement, with nothing of ours drawing", async () => {
		const frames = new Map<number, FrameRequestCallback>();
		let next = 0;
		jest.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
			next += 1;
			frames.set(next, callback);
			return next;
		});
		jest.spyOn(window, "cancelAnimationFrame").mockImplementation(id => frames.delete(id));
		await mount();
		edit.play();
		const playing = frames.size;
		edit.use(sceneStrip());
		const replaced = frames.size;
		edit.pause();
		edit.play();

		expect([playing, replaced, frames.size]).toEqual([1, 0, 0]);
	});

	it("mounts a plugin's timeline once across the tiers it covers, and disposes it once it leaves", async () => {
		await mount();
		const mounted = jest.fn();
		const disposed = jest.fn();
		edit.use({
			name: "acme-blank",
			setup: ({ unstable_areas: areas }) => areas.replace("timeline", "timeline", { mount: mounted, dispose: disposed })
		});
		becomePhone(true);
		edit.removePlugin("acme-blank");

		expect([mounted.mock.calls.length, disposed.mock.calls.length]).toEqual([1, 1]);
	});

	it("logs a replacement that throws, and brings ours back once it goes", async () => {
		await mount();
		const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
		const install = () =>
			edit.use({
				name: "acme-broken",
				setup: ({ unstable_areas: areas }) =>
					areas.replace("timeline", "timeline", {
						mount: () => {
							throw new Error("no strip");
						},
						dispose: () => undefined
					})
			});

		expect(install).not.toThrow();
		edit.removePlugin("acme-broken");
		expect([error.mock.calls[0]?.[0], ours()]).toEqual(["[acme-broken]", true]);
	});

	it("takes the replacement's edits back with undo, as it does ours", async () => {
		await mount();
		edit.use(sceneStrip());
		edit.seek(3);
		tool("split").click();
		container.querySelectorAll<HTMLElement>(".acme-scene")[1].click();
		const { disabled } = tool("split");
		tool("split").click();
		await settled();
		const split = scenes();
		await edit.undo();

		expect([disabled, split, scenes()]).toEqual([false, ["0s, 2s", "2s, 1s", "3s, 1s", "4s, 2s"], ["0s, 2s", "2s, 2s", "4s, 2s"]]);
	});

	it("shows ours on the tiers the replacement leaves out", async () => {
		await mount(() => edit.use(sceneStrip(["compact"])));
		const desktop = [ours(), scenes().length];
		becomePhone(true);
		const phone = [ours(), scenes().length];
		becomePhone(false);

		expect([desktop, phone, [ours(), scenes().length]]).toEqual([
			[true, 0],
			[false, 3],
			[true, 0]
		]);
	});

	it("works by touch on a phone", async () => {
		coarse = true;
		width = 360;
		await mount(() => edit.use(sceneStrip(["compact"])));
		tap(container.querySelectorAll<HTMLElement>(".acme-scene")[2]);
		tap(tool("trim"));
		const pressed = container.querySelectorAll<HTMLElement>(".acme-scene")[2].getAttribute("aria-pressed");
		edit.seek(5);
		tap(tool("trim"));
		await settled();

		expect([pressed, scenes()]).toEqual(["true", ["0s, 2s", "2s, 2s", "4s, 1s"]]);
	});

	it("is empty while a plugin removes ours", async () => {
		await mount();
		edit.use({ name: "acme-bare", setup: ({ unstable_areas: areas }) => areas.remove("timeline", "timeline") });

		expect([ours(), timeline.element.isConnected, timeline.element.textContent]).toEqual([false, true, ""]);
	});

	it("disposes the plugin's timeline with ours", async () => {
		await mount();
		const dispose = jest.fn();
		edit.use({
			name: "acme-blank",
			setup: ({ unstable_areas: areas }) => areas.replace("timeline", "timeline", { mount: () => undefined, dispose })
		});
		timeline.dispose();
		edit.removePlugin("acme-blank");

		expect([dispose.mock.calls.length, container.childElementCount, timeline.element.childElementCount]).toEqual([1, 0, 0]);
	});
});
