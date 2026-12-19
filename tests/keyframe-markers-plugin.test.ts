/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import { keyframeMarkers } from "@core/ui/keyframe-markers-plugin";
import { UIController } from "@core/ui/ui-controller";
import type { Clip, Tween } from "@schemas";
import { Timeline } from "@timeline/timeline";

import { mountStudio } from "./helpers/studio-canvas";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

const FPS = 25;
/** In by 1 s, out by 2 s */
const FADE: Tween[] = [
	{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" },
	{ from: 1, to: 0, start: 1, length: 1, interpolation: "linear" }
];

let edit: Edit;
let timeline: Timeline | undefined;

const shape = (start: number, opacity: Clip["opacity"] = FADE): Clip => ({
	asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } },
	start,
	length: 2,
	opacity
});

async function mount(clips: Clip[] = [shape(0), shape(2)]): Promise<void> {
	edit = new Edit({ timeline: { tracks: [{ clips }] }, output: { format: "mp4", size: { width: 1280, height: 720 }, fps: FPS } });
	edit.use(keyframeMarkers());
	await edit.load();
	const container = document.createElement("div");
	document.body.append(container);
	timeline = new Timeline(edit, container, { actionBar: "never" });
	await timeline.load();
}

afterEach(() => {
	timeline?.dispose();
	timeline = undefined;
	edit.dispose();
	document.body.replaceChildren();
});

const clipAt = (index: number) => document.querySelectorAll<HTMLElement>(".ss-clip")[index];
const markers = (index = 0) => [...clipAt(index).querySelectorAll<HTMLButtonElement>(".ss-clip-keyframe")];
const lefts = (index = 0) => markers(index).map(marker => marker.style.left);
/** Where a time sits along a clip */
const at = (time: number, length = 2) => `${(time / length) * 100}%`;
/** The keyframes' times on the first clip, in output frames */
const frames = () => edit.keyframes.get(edit.getClipId(0, 0)!, "opacity")!.map(({ time }) => Math.round(time * FPS));
const opacity = () => edit.getEdit().timeline.tracks[0].clips[0].opacity;
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve, 0);
	});

/** Spreads a clip over 250 px, so 125 px is a second */
function lay(index = 0): void {
	clipAt(index).querySelector<HTMLElement>(".ss-clip-decoration")!.getBoundingClientRect = () =>
		DOMRect.fromRect({ x: 0, y: 0, width: 250, height: 50 });
}

function pointer(target: EventTarget, type: string, x: number, { button = 0, id = 1, kind = "mouse" } = {}): void {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 40, button });
	Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: kind }, isPrimary: { value: id === 1 } });
	target.dispatchEvent(event);
}

function key(target: Element, name: string): KeyboardEvent {
	const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
	target.dispatchEvent(event);
	return event;
}

describe("keyframe markers", () => {
	it("mark the selected clip's opacity keyframes along its length", async () => {
		await mount();
		const unselected = [lefts(0), lefts(1)];
		edit.selectClip(0, 1);

		expect([unselected, lefts(0), lefts(1), markers(1).map(marker => marker.getAttribute("aria-label"))]).toEqual([
			[[], []],
			[],
			[at(0), at(1), at(2)],
			["Opacity keyframe at 0.00 s", "Opacity keyframe at 1.00 s", "Opacity keyframe at 2.00 s"]
		]);
	});

	it("seek to a keyframe a click, a tap or a key activates, a press that wobbles included", async () => {
		await mount();
		edit.selectClip(0, 1);
		lay(1);
		pointer(markers(1)[1], "pointerdown", 100);
		pointer(document, "pointermove", 102);
		pointer(markers(1)[1], "pointerup", 102);
		const clicked = edit.playbackTime;
		pointer(document, "pointermove", 160);
		const hovered = lefts(1);
		pointer(markers(1)[0], "pointerdown", 100, { kind: "touch" });
		pointer(document, "pointermove", 106, { kind: "touch" });
		pointer(markers(1)[0], "pointerup", 106, { kind: "touch" });
		const tapped = edit.playbackTime;
		markers(1)[2].click();

		expect([clicked, hovered, tapped, edit.playbackTime]).toEqual([3, [at(0), at(1), at(2)], 2, 4]);
	});

	it("move a keyframe a frame for each Left or Right, each press a step to undo, and keep the editor's keys from the marker's", async () => {
		await mount();
		edit.selectClip(0, 0);
		const heard: string[] = [];
		const hear = (event: KeyboardEvent) => heard.push(event.key);
		document.addEventListener("keydown", hear);
		const marker = markers()[1];
		marker.focus();
		const right = key(marker, "ArrowRight");
		await settle();
		key(marker, "ArrowRight");
		await settle();
		const twice = frames();
		key(marker, "ArrowLeft");
		await settle();
		["Enter", " ", "k"].forEach(name => key(marker, name));
		const back = frames();
		await edit.undo();
		document.removeEventListener("keydown", hear);

		expect([right.defaultPrevented, twice, back, frames(), heard, document.activeElement === marker]).toEqual([
			true,
			[0, 27, 50],
			[0, 26, 50],
			[0, 27, 50],
			["k"],
			true
		]);
	});

	it("drag a keyframe to the frame under the pointer, as one step to undo", async () => {
		await mount();
		edit.selectClip(0, 0);
		lay();
		const marker = markers()[1];
		pointer(marker, "pointerdown", 100);
		pointer(document, "pointermove", 106);
		const started = marker.style.left;
		pointer(document, "pointermove", 115);
		const during = [marker.style.left, frames()];
		pointer(document, "pointerup", 115);
		marker.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
		await settle();
		const dropped = [lefts(), frames(), opacity()];
		await edit.undo();

		expect([started, during, dropped, frames(), edit.playbackTime]).toEqual([
			at(1.04),
			[at(1.12), [0, 25, 50]],
			[
				[at(0), at(1.12), at(2)],
				[0, 28, 50],
				[
					{ from: 0, to: 1, start: 0, length: 1.12, interpolation: "linear" },
					{ from: 1, to: 0, start: 1.12, length: expect.closeTo(0.88), interpolation: "linear" }
				]
			],
			[0, 25, 50],
			0
		]);
	});

	it("put a keyframe back when its drop is refused, its drag cancelled or returned, or another button pressed", async () => {
		await mount();
		edit.selectClip(0, 0);
		lay();
		const marker = markers()[1];
		pointer(marker, "pointerdown", 100);
		pointer(document, "pointermove", 230);
		pointer(document, "pointerup", 230);
		await settle();
		const refused = marker.style.left;
		pointer(marker, "pointerdown", 100);
		pointer(document, "pointermove", 150);
		pointer(document, "pointermove", 100);
		pointer(document, "pointerup", 100);
		await settle();
		const returned = [marker.style.left, edit.canUndo];
		pointer(marker, "pointerdown", 100);
		pointer(document, "pointermove", 150);
		pointer(document, "pointercancel", 150);
		const cancelled = marker.style.left;
		pointer(document, "pointerup", 150);
		pointer(marker, "pointerdown", 100, { button: 2 });
		pointer(document, "pointermove", 150);
		const otherButton = marker.style.left;
		pointer(document, "pointerup", 150);
		await settle();

		expect([refused, returned, cancelled, otherButton, frames(), edit.playbackTime]).toEqual([at(1), [at(1), false], at(1), at(1), [0, 25, 50], 0]);
	});

	it("follow only the pointer that pressed the marker", async () => {
		await mount();
		edit.selectClip(0, 0);
		lay();
		const marker = markers()[1];
		pointer(marker, "pointerdown", 100);
		pointer(document, "pointermove", 115);
		pointer(document, "pointermove", 300, { id: 2 });
		pointer(document, "pointerup", 300, { id: 2 });
		pointer(document, "pointercancel", 300, { id: 2 });
		const during = marker.style.left;
		pointer(document, "pointermove", 175);
		pointer(document, "pointerup", 175);
		await settle();

		expect([during, frames()]).toEqual([at(1.12), [0, 40, 50]]);
	});

	it("drop nothing once the plugin is gone", async () => {
		await mount();
		edit.selectClip(0, 0);
		lay();
		pointer(markers()[1], "pointerdown", 100);
		pointer(document, "pointermove", 175);
		edit.removePlugin("keyframe-markers");
		pointer(document, "pointerup", 175);
		await settle();

		expect([lefts(), frames()]).toEqual([[], [0, 25, 50]]);
	});

	it("hide keyframes past a trimmed end, and keep them", async () => {
		await mount();
		edit.selectClip(0, 0);
		await edit.updateClip(0, 0, { length: 1.5 });

		expect([lefts(), opacity()]).toEqual([[at(0, 1.5), at(1, 1.5)], FADE]);
	});

	it("mark a first keyframe once a second joins it in the edit", async () => {
		await mount([shape(0, 1)]);
		edit.selectClip(0, 0);
		const clipId = edit.getClipId(0, 0)!;
		await edit.actions.run("keyframe.add", { clipId, path: "opacity", time: 0.4 });
		await edit.updateClip(0, 0, { position: "top" });
		const first = lefts();
		await edit.actions.run("keyframe.add", { clipId, path: "opacity", time: 1.2, value: 0 });

		expect([first, lefts()]).toEqual([[], [at(0.4), at(1.2)]]);
	});

	it.each([
		["is a merge field", "{{ OPACITY }}"],
		["has a merge field in its tweens", [{ from: "{{ OPACITY }}", to: 1, start: 0, length: 2, interpolation: "linear" }]],
		["eases without naming its easing", [{ from: 0, to: 1, start: 0, length: 2, interpolation: "bezier" }]],
		[
			"has tweens that overlap",
			[
				{ from: 0, to: 1, start: 0, length: 1.5, interpolation: "linear" },
				{ from: 1, to: 0, start: 1, length: 1, interpolation: "linear" }
			]
		]
	])("mark nothing, and leave the opacity alone, when it %s", async (_, value) => {
		await mount([shape(0, value as unknown as Clip["opacity"])]);
		edit.selectClip(0, 0);

		expect([lefts(), opacity()]).toEqual([[], value]);
	});

	it("mark an eased animation's keyframes", async () => {
		await mount([
			shape(0, [
				{ from: 0, to: 1, start: 0, length: 1, interpolation: "bezier", easing: "easeIn" },
				{ from: 1, to: 1, start: 1, length: 1, interpolation: "constant" }
			])
		]);
		edit.selectClip(0, 0);

		expect(lefts()).toEqual([at(0), at(1)]);
	});

	it.each([
		{ host: false, left: false },
		{ host: true, left: true }
	])("come with the editor's UI, and go with it unless the host installed them: $host", async ({ host, left }) => {
		const studio = await mountStudio(made => host && made.use(keyframeMarkers()));
		edit = studio.edit;
		const ui = UIController.create(edit, studio.canvas);
		const installed = edit.plugins.has("keyframe-markers");
		ui.dispose();
		studio.canvas.dispose();

		expect([installed, edit.plugins.has("keyframe-markers")]).toEqual([true, left]);
	});
});
