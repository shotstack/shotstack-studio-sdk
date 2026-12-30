/**
 * @jest-environment jsdom
 */
import type { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import { sec } from "@core/timing/types";
import type { Clip } from "@schemas";
import { timeToViewX } from "@timeline/interaction/interaction-calculations";
import { TRACK_HEIGHTS } from "@timeline/timeline.types";

import mountTimeline, { shape } from "./helpers/mount-timeline";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

// jsdom loads no media: any film lasts 10 seconds
Object.defineProperties(HTMLVideoElement.prototype, {
	src: {
		set(this: HTMLVideoElement) {
			setTimeout(() => this.dispatchEvent(new Event("loadedmetadata")));
		}
	},
	duration: { value: 10 }
});
const FILM = { type: "video", src: "https://example.com/film.mp4" } as Clip["asset"];

const PIXELS_PER_SECOND = 50;
const ROW_HEIGHT = TRACK_HEIGHTS["shape"];

describe("clips that follow the one before", () => {
	let edit: Edit;
	let studio: Studio;

	/** A clip that lasts to the end, over three that follow each other */
	beforeEach(async () => {
		jest.spyOn(console, "warn").mockImplementation(); // Pixi's deprecations
		jest.spyOn(HTMLMediaElement.prototype, "load").mockImplementation();
		const clip = (start: Clip["start"], length: Clip["length"]): Clip => ({ ...shape(0), start, length });
		({ edit } = await mountTimeline([{ clips: [clip(0, "end")] }, { clips: [clip(0, 4), clip("auto", 2), clip("auto", 1)] }]));
		edit.use({
			name: "acme-reads",
			setup: given => {
				studio = given;
			}
		});
	});
	afterEach(() => jest.restoreAllMocks());

	/** Each track's clips as start+length, as a plugin reads them */
	const times = () => studio.clips.tracks().map(track => track.map(({ start, length }) => `${start}+${length}`).join(" "));

	/** Drags a clip of the lower track, or one of its edges */
	async function drag(index: number, seconds: number, edge?: "left" | "right"): Promise<void> {
		const clip = document.querySelector<HTMLElement>(`.ss-clip[data-track-index="1"][data-clip-index="${index}"]`)!;
		const left = timeToViewX(edit.getPlayerClip(1, index)!.getStart(), PIXELS_PER_SECOND);
		clip.getBoundingClientRect = () => ({ left, top: ROW_HEIGHT }) as DOMRect;
		Object.defineProperty(document.querySelector(".ss-timeline-tracks"), "clientHeight", { value: 2 * ROW_HEIGHT });
		const point = (type: string, by: number) =>
			Object.assign(new Event(type, { bubbles: true }), { clientX: left + by, clientY: 1.5 * ROW_HEIGHT, button: 0, buttons: 1, pointerId: 1 });
		(edge ? clip.querySelector(`.${edge}`)! : clip).dispatchEvent(point("pointerdown", 0));
		["pointermove", "pointerup"].forEach(type => document.dispatchEvent(point(type, seconds * PIXELS_PER_SECOND)));
		await new Promise(resolve => {
			setTimeout(resolve);
		});
	}
	const first = () => edit.getClipId(1, 0)!;

	it.each<[string, () => Promise<unknown>, length: number, start?: number]>([
		["`clip.timing` with a start and a length", () => studio.actions.run("clip.timing", { clipId: first(), start: 0, length: 6 }), 6],
		["`clip.trim` to a time", () => studio.actions.run("clip.trim", { clipId: first(), edge: "end", time: 1 }), 1],
		["`updateClipTiming`", () => edit.updateClipTiming(1, 0, { length: sec(6) }), 6],
		["a drag of its right edge", () => drag(0, 2, "right"), 6],
		["a drag of its left edge", () => drag(0, 1, "left"), 3, 1],
		["a film in its place, as long as it lasts", () => edit.updateClip(1, 0, { asset: FILM, length: "auto" }), 10]
	])("read where they play after %s, undone and redone", async (_, change, length, start = 0) => {
		const end = start + length;
		const before = times();
		const after = [`0+${end + 3}`, `${start}+${length} ${end}+2 ${end + 2}+1`];

		await change();
		const changed = times();
		await edit.undo();
		const undone = times();
		await edit.redo();
		expect([changed, undone, times()]).toEqual([after, before, after]);
	});

	it("tell of a film's length once it is read, without what a drag shows", async () => {
		await edit.updateClip(1, 0, { asset: FILM });
		edit.beginTransaction().update(edit.getClipId(1, 1)!, { opacity: 0.5 });
		const heard: unknown[] = [];
		edit.events.on("timeline:updated", ({ current }) => heard.push([...times(), current.timeline.tracks[1].clips[1].opacity]));
		await edit.updateClipTiming(1, 0, { length: "auto" });
		await new Promise(resolve => {
			setTimeout(resolve, 10);
		});
		expect(heard).toEqual([
			["0+6", "0+3 3+2 5+1", undefined],
			["0+13", "0+10 10+2 12+1", undefined]
		]);
	});

	it("follow a film that a listener fails on the length of", async () => {
		edit.events.on("timeline:updated", () => {
			throw new Error("listener");
		});
		expect(await edit.updateClip(1, 0, { asset: FILM, length: "auto" })).toEqual({ status: "success" });
		expect(times()).toEqual(["0+13", "0+10 10+2 12+1"]);
	});

	it("keep their places as one is shown as another type, so that a length set next is its own", async () => {
		await edit.updateClip(1, 1, { start: 4 });
		const preview = edit.beginTransaction();
		preview.update(first(), { asset: FILM });
		preview.cancel();
		await edit.updateClipTiming(1, 0, { length: sec(3) });
		expect(times()).toEqual(["0+7", "0+3 4+2 6+1"]);
	});

	it("make room for one dropped between them, until that is undone", async () => {
		const before = times();
		await drag(2, -2);
		const after = times();
		await edit.undo();
		expect([after, times()]).toEqual([["0+7", "0+4 4+1 5+2"], before]);
	});
});
