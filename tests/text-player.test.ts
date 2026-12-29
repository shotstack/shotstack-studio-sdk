/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

// Lato's file lands once `landLato` is called, Oswald's fails, and any other font's lands at once
let landLato: () => void;
let failLato: () => void;
let lato: Promise<void>;
Object.assign(globalThis, {
	FontFace: class {
		constructor(readonly family: string) {}

		load(): Promise<void> {
			if (this.family === "Oswald") return Promise.reject(new Error("A network error occurred."));
			return this.family === "Lato" ? lato : Promise.resolve();
		}
	}
});

let edit: Edit;
let canvas: Canvas;

const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});
const inFont = (family: string) => ({ asset: { type: "text", text: "Hi", font: { family, size: 40 } } }) as Pick<Clip, "asset">;
const pick = (family: string) => edit.updateClipById(edit.getClipId(0, 1)!, inFont(family));
const player = () => edit.getPlayerByClipId(edit.getClipId(0, 1)!) as unknown as { text: pixi.Text | null; notifyDimensionsChanged(): void };
const drawn = () => player().text?.style.fontFamily;

beforeEach(async () => {
	lato = new Promise((resolve, reject) => {
		landLato = resolve;
		failLato = () => reject(new Error("A network error occurred."));
	});
	// jsdom has no 2D context to measure text with
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	({ edit, canvas } = await mountStudio());
});

afterEach(() => {
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
});

describe("a text clip ends on the last change made", () => {
	it("when an earlier font's file lands after it", async () => {
		await edit.addClip(0, { ...inFont("Open Sans"), start: 2, length: 1 });
		await settle();
		await pick("Lato");
		await pick("Montserrat");
		await settle();
		landLato();
		await settle();

		expect(drawn()).toBe("Montserrat");
	});

	it("when the first font is still loading", async () => {
		await edit.addClip(0, { ...inFont("Lato"), start: 2, length: 1 });
		await settle();
		await pick("Montserrat");
		await settle();
		landLato();
		await settle();

		expect(drawn()).toBe("Montserrat");
	});

	it("when its font's file fails, before an earlier one lands", async () => {
		await edit.addClip(0, { ...inFont("Open Sans"), start: 2, length: 1 });
		await settle();
		await pick("Lato");
		await pick("Oswald");
		await settle();
		landLato();
		await settle();

		expect(drawn()).toBe("Oswald");
	});

	it.each([
		["its font's file fails while the first font loads", "Oswald", () => landLato()],
		["the first font's file fails after it", "Montserrat", () => failLato()]
	])("when %s, and the clip loads", async (_, family, settleLato) => {
		const failed = jest.fn();
		edit.events.on("clip:loadFailed", failed);
		await edit.addClip(0, { ...inFont("Lato"), start: 2, length: 1 });
		await settle();
		await pick(family);
		await settle();
		settleLato();
		await settle();

		expect([drawn(), failed.mock.calls]).toEqual([family, []]);
	});

	it("when a resize ends while its font loads", async () => {
		await edit.addClip(0, { ...inFont("Open Sans"), start: 2, length: 1 });
		await settle();
		await pick("Lato");
		player().notifyDimensionsChanged();
		landLato();
		await settle();

		expect(drawn()).toBe("Lato");
	});

	it("before the edit settles, when its size changes as its font loads", async () => {
		await edit.addClip(0, { ...inFont("Open Sans"), start: 2, length: 1 });
		await settle();
		await pick("Lato");
		await edit.updateClipById(edit.getClipId(0, 1)!, { width: 300 });
		const settled = jest.fn();
		const waiting = edit.whenSettled().then(() => settled(drawn()));
		await settle();
		const early = settled.mock.calls.length;
		landLato();
		await waiting;

		expect([early, settled.mock.calls]).toEqual([0, [["Lato"]]]);
	});

	it.each([
		["lands", () => landLato()],
		["fails", () => failLato()]
	])("and draws and reports nothing once deleted, when its font's file %s", async (_, settleLato) => {
		const failed = jest.fn();
		edit.events.on("clip:loadFailed", failed);
		await edit.addClip(0, { ...inFont("Lato"), start: 2, length: 1 });
		await settle();
		const deleted = player();
		await edit.deleteClip(0, 1);
		settleLato();
		await settle();

		expect([deleted.text === null, failed.mock.calls]).toEqual([true, []]);
	});
});
