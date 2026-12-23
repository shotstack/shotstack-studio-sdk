/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";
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
	["canvas-zoom", root => root.querySelector(".ss-canvas-zoom") !== null]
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

	/** Our editor over a stand-in canvas */
	const open = (options: UIControllerOptions = { mergeFields: true }): void => {
		ui = UIController.create(edit, standInCanvas(), options);
	};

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
