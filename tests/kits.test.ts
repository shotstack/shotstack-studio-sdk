/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { Controls } from "@core/inputs/controls";
import { LayoutTierObserver } from "@core/ui/layout-tier";
import { UIController } from "@core/ui/ui-controller";
import { Timeline } from "@timeline/timeline";

import designKit from "./helpers/design-kit";
import keyframeKit from "./helpers/keyframe-kit";
import stubMatchMedia from "./helpers/match-media";
import standInCanvas from "./helpers/stand-in-canvas";
import timelineKit from "./helpers/timeline-kit";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

let edit: Edit;
let ui: UIController;
let timeline: Timeline;
let controls: Controls;

/** The editor a host builds, over a stand-in canvas, as a desktop or a phone shows it */
async function openEditor(phone: boolean, beforeUI?: () => void): Promise<void> {
	stubMatchMedia(media => phone && media === "(pointer: coarse)");
	Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 800 });
	document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div><div data-shotstack-timeline></div>";
	const width = phone ? 390 : 1280;
	const root = document.querySelector<HTMLDivElement>("[data-shotstack-studio]")!;
	root.getBoundingClientRect = () => ({ width, height: 700 }) as DOMRect;
	const observer = new LayoutTierObserver(root, root);
	edit = new Edit({
		timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 3 }] }] },
		output: { size: { width: 1280, height: 720 }, format: "mp4" }
	});
	await edit.load();
	// As the canvas publishes them
	edit.editorState.set({ tier: observer.tier, orientation: observer.orientation });
	beforeUI?.();
	ui = UIController.create(edit, standInCanvas({ getLayoutTier: () => observer }), { selectionHandles: false });
	const container = document.querySelector<HTMLDivElement>("[data-shotstack-timeline]")!;
	container.getBoundingClientRect = () => ({ width, height: 300 }) as DOMRect;
	timeline = new Timeline(edit, container);
	await timeline.load();
	controls = new Controls(edit);
	await controls.load();
}

afterEach(() => {
	controls.dispose();
	timeline.dispose();
	ui.dispose();
	edit.dispose();
	document.body.innerHTML = "";
});

/** A tap's action runs once the edit's command queue reaches it */
const settled = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

// What a person can see and press
const shown = (found: HTMLElement) => !found.closest("[hidden]");
const element = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find(shown)!;
const button = (label: string) => [...document.querySelectorAll<HTMLElement>("button")].find(found => found.textContent === label && shown(found))!;

/** Opens a panel from the canvas's toolbar, or its More menu on a phone */
function openPanel(title: string, phone: boolean): void {
	if (!phone) {
		element(`[data-tooltip="${title}"]`).click();
		return;
	}
	element('[aria-label="More"]').click();
	[...document.querySelectorAll<HTMLElement>('.ss-action-menu [role="menuitem"]')].find(item => item.textContent === title && shown(item))!.click();
}

/** On a phone the tool waits in the properties panel's row; on desktop its view shows while the clip is selected */
const pickTool = (tool: string, phone: boolean) => phone && element(`.ss-properties-tool[data-tool="${tool}"]`).click();

const key = (code: string, init: KeyboardEventInit = {}) =>
	document.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init }));

const exported = () =>
	edit
		.getEdit()
		.timeline.tracks.map(({ clips }) =>
			clips.map(({ asset, start, length, filter, opacity }) => ({ src: "src" in asset ? asset.src : undefined, start, length, filter, opacity }))
		);
const src = (name: string) => `https://example.com/${name}.jpg`;

describe.each([
	["a desktop", false],
	["a phone", true]
])("on %s", (_, phone) => {
	it("a design-first kit adds a scene from its panel, styles, trims and reorders it, and undoes", async () => {
		await openEditor(phone);
		edit.use(designKit());
		const scenes = () => [...document.querySelectorAll<HTMLElement>(".acme-scene")];

		openPanel("Photos", phone);
		button("beach").click();
		await settled();
		scenes()[0].click();
		pickTool("acme-design:filters", phone);
		button("greyscale").click();
		await settled();
		edit.seek(2);
		element('[data-tool="trim"]').click();
		await settled();
		const trimmed = exported();
		element('[data-tool="last"]').click();
		await settled();
		const reordered = exported();
		element('[data-tool="undo"]').click();
		await settled();

		const a = { src: src("a"), filter: "greyscale" };
		expect([trimmed, reordered, exported()]).toEqual([
			[
				[
					{ ...a, start: 0, length: 2 },
					{ src: src("beach"), start: 2, length: 3 }
				]
			],
			[
				[
					{ src: src("beach"), start: 0, length: 3 },
					{ ...a, start: 3, length: 2 }
				]
			],
			[
				[
					{ ...a, start: 0, length: 2 },
					{ src: src("beach"), start: 2, length: 3 }
				]
			]
		]);
	});

	it("a timeline-first kit adds a clip at the playhead from its panel, styles, trims and reorders it, and undoes", async () => {
		await openEditor(phone);
		edit.use(timelineKit());

		edit.seek(3);
		openPanel("Media", phone);
		button("clip").click();
		await settled();
		edit.selectClip(0, 1);
		pickTool("acme-timeline:opacity", phone);
		button("half").click();
		await settled();
		edit.seek(5);
		if (phone) element('.ss-action-bar [data-action="trim-end"]').click();
		else key("KeyW");
		await settled();
		edit.selectClip(0, 0);
		if (!phone) element(".ss-clip").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
		element('[data-action="acme-timeline:last"]').click();
		await settled();
		const reordered = exported();
		if (phone) element('.ss-action-bar [data-action="undo"]').click();
		else key("KeyZ", { metaKey: true });
		await settled();

		const clip = { src: src("clip"), start: 3, length: 2, opacity: 0.5 };
		expect([reordered, exported()]).toEqual([[[clip, { src: src("a"), start: 5, length: 3 }]], [[{ src: src("a"), start: 0, length: 3 }, clip]]]);
	});
});

describe("a keyframe kit", () => {
	const count = (selector: string) => document.querySelectorAll(selector).length;
	const add = (time: number) => edit.actions.run("keyframe.add", { clipId: edit.getClipId(0, 0), path: "opacity", time, value: time / 2 });

	it.each([
		["after", false],
		["before", true]
	])("installed %s our UI stands in for our markers until it is removed", async (_, first) => {
		await openEditor(false, first ? () => edit.use(keyframeKit()) : undefined);
		if (!first) edit.use(keyframeKit());
		await add(0);
		await add(1);
		await add(2);
		edit.selectClip(0, 0);
		await settled();
		const standing = [count(".ss-clip-keyframe"), count(".acme-keyframe")];
		button("1.00 s").click();
		await settled();
		const times = edit.keyframes.get(edit.getClipId(0, 0)!, "opacity")!.map(({ time }) => time);
		edit.removePlugin("acme-keyframes");
		await settled();

		expect([standing, times, count(".ss-clip-keyframe"), count(".acme-keyframe")]).toEqual([[0, 3], [0, 2], 2, 0]);
	});
});
