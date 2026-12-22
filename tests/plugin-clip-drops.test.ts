/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";
import { TIMELINE_PADDING } from "@timeline/timeline.types";

import { mountStudio } from "./helpers/studio-canvas";

const PPS = 50;

let edit: Edit;
let canvas: Canvas;
let timeline: Timeline;
let item: HTMLElement;
/** What the browser finds at any point */
let under: Element | null;

const square = (length: number): Clip => ({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 100, height: 100 } }, start: 0, length });

/** A gallery whose one item drags `clip` */
async function mount(clip: Clip = square(3)): Promise<void> {
	({ edit, canvas } = await mountStudio(made =>
		made.use({
			name: "acme-gallery",
			setup: ({ unstable_dragClip: dragClip }) => {
				item = document.createElement("div");
				item.id = "acme-item";
				item.addEventListener("pointerdown", event => dragClip(event, clip));
				document.body.append(item);
			}
		})
	));
	item.getBoundingClientRect = () => DOMRect.fromRect({ x: 600, y: 400, width: 40, height: 30 });
	const container = document.createElement("div");
	document.body.append(container);
	timeline = new Timeline(edit, container, { actionBar: "never" });
	await timeline.load();
	timeline.setZoom(PPS);
	under = null;
	document.elementFromPoint = () => under;
}

afterEach(() => {
	timeline.dispose();
	canvas.dispose();
	edit.dispose();
});

function pointer(target: EventTarget, type: string, x: number, y: number, { button = 0, id = 1 } = {}): MouseEvent {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button });
	Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: "mouse" }, isPrimary: { value: id === 1 } });
	target.dispatchEvent(event);
	return event;
}

const tracksElement = () => document.querySelector(".ss-timeline-tracks")!;
const trackAt = (index: number) => document.querySelector(`.ss-track[data-track-index="${index}"]`)!;
/** The client point over a time on the first track */
const onTrack = (time: number) => [TIMELINE_PADDING + time * PPS, 10] as const;

/** Presses the item, drags to a point over `target`, and lifts there */
function drag(target: Element | null, [x, y]: readonly [number, number]): void {
	pointer(item, "pointerdown", 610, 410);
	under = target;
	pointer(document, "pointermove", x, y);
	pointer(document, "pointerup", x, y);
}

/** Each track's clips as [start, length] */
async function tracks(): Promise<number[][][]> {
	// The drop's action runs on
	await new Promise(resolve => {
		setTimeout(resolve, 0);
	});
	return edit.getEdit().timeline.tracks.map(track => track.clips.map(clip => [clip.start as number, clip.length as number]));
}

const ghosts = () => document.querySelectorAll("#acme-item, [data-shotstack-drag]").length - 1;

describe("dragging a clip in from a plugin", () => {
	it("drops on the canvas at the playhead, on the top track or above what plays there", async () => {
		await mount();
		edit.playbackTime = 1;
		drag(canvas.application.canvas, [50, 50]);
		const overlapping = await tracks();
		edit.selectClip(1, 0);
		edit.playbackTime = 5;
		drag(canvas.application.canvas, [50, 50]);

		expect([overlapping, await tracks()]).toEqual([
			[[[1, 3]], [[0, 2]]],
			[
				[
					[1, 3],
					[5, 3]
				],
				[[0, 2]]
			]
		]);
	});

	it("drops on a timeline track at the time under the pointer", async () => {
		await mount();
		drag(trackAt(0), onTrack(4));

		expect(await tracks()).toEqual([
			[
				[0, 2],
				[4, 3]
			]
		]);
	});

	it.each<[string, () => void]>([
		["the canvas", () => drag(canvas.application.canvas, [50, 50])],
		["a track", () => drag(trackAt(0), onTrack(4))]
	])("logs what a plugin throws around a drop on %s", async (_, drop) => {
		await mount();
		edit.actions.wrap("clip.add", action => ({
			...action,
			run: () => {
				throw new Error("Broken wrapper");
			}
		}));
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		drop();
		const landed = await tracks();
		const logged = error.mock.calls;
		error.mockRestore();

		expect([landed, logged]).toEqual([[[[0, 2]]], [['Action "clip.add" failed:', new Error("Broken wrapper")]]]);
	});

	it("drops below the last track onto a track of its own", async () => {
		await mount();
		drag(tracksElement(), [TIMELINE_PADDING + 4 * PPS, 1000]);

		expect(await tracks()).toEqual([[[0, 2]], [[4, 3]]]);
	});

	it("finds the track under the pointer in scrolled tracks", async () => {
		await mount();
		const height = parseFloat((trackAt(0) as HTMLElement).style.height);
		tracksElement().getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 800, height: 300 });
		drag(trackAt(0), [TIMELINE_PADDING + 4 * PPS, 110]);
		const unscrolled = await tracks();
		Object.defineProperty(tracksElement(), "scrollTop", { value: height });
		drag(tracksElement(), [TIMELINE_PADDING + 8 * PPS, 110]);

		expect([unscrolled, await tracks()]).toEqual([
			[
				[
					[0, 2],
					[4, 3]
				]
			],
			[
				[
					[0, 2],
					[4, 3]
				],
				[[8, 3]]
			]
		]);
	});

	it("adds nothing for a click, a lift away from both, another finger's lift, a cancel or another button", async () => {
		await mount();
		drag(document.body, [50, 50]);
		under = canvas.application.canvas;
		pointer(item, "pointerdown", 610, 410);
		pointer(document, "pointermove", 613, 412);
		pointer(document, "pointerup", 613, 412);
		pointer(item, "pointerdown", 610, 410);
		pointer(document, "pointermove", 50, 50, { id: 2 });
		pointer(document, "pointerup", 612, 411);
		pointer(item, "pointerdown", 610, 410);
		pointer(document, "pointermove", 50, 50);
		pointer(document, "pointermove", 60, 60, { id: 2 });
		pointer(document, "pointerup", 60, 60, { id: 2 });
		pointer(document, "pointercancel", 50, 50);
		pointer(document, "pointerup", 50, 50);
		pointer(item, "pointerdown", 610, 410, { button: 2 });
		pointer(document, "pointermove", 50, 50);
		pointer(document, "pointerup", 50, 50);

		expect([await tracks(), ghosts()]).toEqual([[[[0, 2]]], 0]);
	});

	it("moves a copy of the item with the pointer until it lands, keeping text and images still", async () => {
		await mount();
		const press = pointer(item, "pointerdown", 610, 410);
		pointer(document, "pointermove", 700, 450);
		const ghost = document.querySelector<HTMLElement>("[data-shotstack-drag]");
		const during = [ghost?.id, ghost?.style.left, ghost?.style.top, ghost?.style.translate, ghosts()];
		const imageDrag = new Event("dragstart", { bubbles: true, cancelable: true });
		item.dispatchEvent(imageDrag);
		pointer(document, "pointerup", 700, 450);

		expect([during, ghosts(), press.defaultPrevented, imageDrag.defaultPrevented]).toEqual([["", "600px", "400px", "90px 40px", 1], 0, true, true]);
	});

	it("marks the track a timeline drop lands on until the pointer leaves or lifts", async () => {
		await mount();
		await edit.actions.run("clip.add", { clip: square(1), trackIndex: 1, start: 0 });
		const marked = () => [0, 1].filter(index => trackAt(index).classList.contains("drop-target"));
		const height = parseFloat((trackAt(0) as HTMLElement).style.height);
		pointer(item, "pointerdown", 610, 410);
		under = trackAt(1);
		pointer(document, "pointermove", TIMELINE_PADDING, height + 10);
		const over = marked();
		under = canvas.application.canvas;
		pointer(document, "pointermove", 50, 50);
		const away = marked();
		under = trackAt(1);
		pointer(document, "pointermove", TIMELINE_PADDING, height + 10);
		pointer(document, "pointerup", TIMELINE_PADDING, height + 10);

		expect([over, away, marked()]).toEqual([[1], [], []]);
	});

	it("drops nothing once its plugin is gone", async () => {
		await mount();
		pointer(item, "pointerdown", 610, 410);
		under = canvas.application.canvas;
		pointer(document, "pointermove", 50, 50);
		edit.removePlugin("acme-gallery");
		pointer(document, "pointerup", 50, 50);

		expect([await tracks(), ghosts()]).toEqual([[[[0, 2]]], 0]);
	});

	it("drops nothing that isn't a clip", async () => {
		const notAClip = { asset: { type: "shape" }, start: 0, length: 3 } as unknown as Clip;
		await mount(notAClip);
		drag(canvas.application.canvas, [50, 50]);

		expect([await tracks(), edit.actions.can("clip.add", { clip: notAClip })]).toEqual([[[[0, 2]]], "Not a clip"]);
	});

	it("forgets a timeline that is gone", async () => {
		await mount();
		const container = document.createElement("div");
		document.body.append(container);
		const gone = new Timeline(edit, container, { actionBar: "never" });
		await gone.load();
		const element = container.querySelector(".ss-timeline-tracks");
		const registered = () => edit.dropTargets.items().some(target => target.element === element);
		const before = registered();
		gone.dispose();

		expect([before, registered()]).toEqual([true, false]);
	});
});
