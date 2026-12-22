/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import { UIController } from "@core/ui/ui-controller";
import { Graphics } from "pixi.js";

import { canvasSettings, type PluginContext, type StudioPlugin, type Transaction } from "../src/index";

import { frames, mountStudio } from "./helpers/studio-canvas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

/** A square on the selected clip's bottom right corner. Dragging it resizes the clip about its centre. */
const corner: StudioPlugin = {
	name: "acme-corner",
	setup({
		unstable_beginTransaction: begin,
		unstable_getClipFrame: frameOf,
		unstable_registerCanvasOverlay: registerCanvasOverlay,
		unstable_state: state
	}) {
		const square = new Graphics().rect(-8, -8, 16, 16).fill(0x7c3aed);
		square.eventMode = "static";
		const selected = () => state.get().selection.at(-1);
		let resize: Transaction | null = null;
		const settle = () => {
			resize?.commit();
			resize = null;
		};
		square.on("pointerdown", () => {
			resize = begin();
		});
		square.on("globalpointermove", ({ global }) => {
			const clipId = selected();
			const frame = clipId && frameOf(clipId);
			if (!resize || !frame || !square.parent) return;
			const { x, y } = square.parent.toLocal(global);
			resize.update(clipId, { width: Math.round((x - frame.x) * 2), height: Math.round((y - frame.y) * 2) });
		});
		square.on("pointerup", settle);
		square.on("pointerupoutside", settle);
		registerCanvasOverlay({
			mount: layer => layer.addChild(square),
			draw() {
				const clipId = selected();
				const frame = clipId ? frameOf(clipId) : null;
				square.visible = frame !== null;
				if (frame) square.position.set(frame.x + frame.width - frame.pivotX, frame.y + frame.height - frame.pivotY);
			}
		});
	}
};

/** The sizes in a pane of its own, at the right edge of the stage */
const sizes: StudioPlugin = {
	name: "acme-sizes",
	setup({ edit, unstable_areas: areas, unstable_claimRoom: claimRoom, unstable_getFrame: getFrame, unstable_onFrame: onFrame }) {
		const pane = document.createElement("div");
		pane.className = "acme-sizes";
		pane.style.cssText = "position: absolute; inset: 0 auto 0 0; width: 240px";
		const square = pane.appendChild(document.createElement("button"));
		square.textContent = "Square";
		square.onclick = () => edit.setOutputSize(1080, 1080);
		areas.add("canvas", { id: "pane", mount: container => container.append(pane), dispose: () => pane.remove() });
		onFrame(() => {
			pane.style.left = `${getFrame()!.stage.right}px`;
		});
		claimRoom("right", 240);
	}
};

let edit: Edit;
let canvas: Canvas;
let ui: UIController;
let context: PluginContext;

beforeEach(async () => {
	({ edit, canvas } = await mountStudio(() => {
		// jsdom lays nothing out
		document.querySelector("[data-shotstack-studio]")!.getBoundingClientRect = () => DOMRect.fromRect({ width: 1180, height: 820 });
	}));
	const { canvas: element } = canvas.application;
	element.getBoundingClientRect = () => DOMRect.fromRect({ width: element.width, height: element.height });
	ui = UIController.create(edit, canvas);
	context = edit.use({ name: "acme-host", setup: given => given });
});

afterEach(() => {
	ui.dispose();
	canvas.dispose();
	edit.dispose();
	jest.restoreAllMocks();
});

/** A drag of the mouse between points in the edit's pixels, as the browser sends it to the page */
function drag(...points: [x: number, y: number][]): void {
	const send = (type: string, [x, y]: [number, number]) => {
		const { x: clientX, y: clientY } = canvas.getViewportContainer().toGlobal({ x, y });
		canvas.application.canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }));
		frames(canvas, 1);
	};
	send("mousedown", points[0]);
	points.slice(1).forEach(point => send("mousemove", point));
	send("mouseup", points.at(-1)!);
}

it("a plugin draws its own selection handles", async () => {
	edit.use({ name: "acme-kit", setup: ({ unstable_replace: replace }) => replace("selection-handles", corner) });
	const asset = { type: "image" as const, src: "https://example.com/a.jpg" };
	await edit.addTrack(0, { clips: [{ asset, start: 0, length: 2, width: 400, height: 200 }] });
	await context.unstable_whenSettled();
	edit.selectClip(0, 0);
	frames(canvas, 2);
	const size = () => {
		const { width, height } = edit.getClip(0, 0)!;
		return [width, height];
	};
	const history = () => (edit as unknown as { commandHistory: unknown[] }).commandHistory.length;
	const before = history();

	// Where our top left handle would be
	drag([440, 260], [400, 240]);
	const ours = [size(), history() - before];
	drag([840, 460], [860, 470], [890, 510]);
	const theirs = [size(), history() - before];
	await edit.undo();

	expect([ours, theirs, size()]).toEqual([
		[[400, 200], 0],
		[[500, 300], 1],
		[400, 200]
	]);
});

it("a plugin draws its own canvas settings in room it claims, beside the stage and clear of our docked pane", () => {
	const left = () => document.querySelector<HTMLElement>(".acme-sizes")!.style.left;
	const stage = () => context.unstable_getFrame()!.stage.right;
	const shown = () => [".ss-canvas-toolbar", ".acme-sizes"].map(part => document.querySelector(part) !== null);
	const before = [stage(), shown()];
	edit.removePlugin("canvas-settings");
	edit.use(sizes);
	const during = [stage(), left(), shown(), context.unstable_getFrame()!.frame.right <= 940];
	edit.use({ name: "acme-dock", setup: ({ unstable_setLayout: setLayout }) => setLayout({ desktop: { properties: "right" } }) });
	const docked = [stage() < 940, left() === `${stage()}px`];
	edit.removePlugin("acme-dock");
	document.querySelector<HTMLElement>(".acme-sizes button")!.click();
	const size = edit.getOutputSize();
	edit.removePlugin("acme-sizes");
	edit.use(canvasSettings());

	expect([before, during, docked, size, [stage(), shown()]]).toEqual([
		[1180, [true, false]],
		[940, "940px", [false, true], true],
		[true, true],
		{ width: 1080, height: 1080 },
		[1180, [true, false]]
	]);
});
