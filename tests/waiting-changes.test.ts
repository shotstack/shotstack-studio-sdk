/**
 * @jest-environment jsdom
 */
import type { CommandResult } from "@core/commands/types";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { sec } from "@core/timing/types";
import type { Clip, EditConfig } from "@schemas";
import * as pixi from "pixi.js";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

type Given = Partial<Omit<Clip, "start" | "length">> & { start?: unknown; length?: unknown };
const clip = (start: unknown, more: Given = {}): Clip =>
	({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 1, ...more }) as Clip;
const config = (clips: Clip[], more: Partial<EditConfig> = {}): EditConfig =>
	({ timeline: { tracks: [{ clips }] }, output: { size: { width: 1280, height: 720 }, format: "mp4" }, ...more }) as EditConfig;

let edit: Edit;
let warn: jest.SpyInstance;

const load = async (clips: Clip[], more?: Partial<EditConfig>): Promise<void> => {
	edit = new Edit(config(clips, more));
	jest.spyOn(edit.assetLoader, "load").mockResolvedValue(null);
	await edit.load();
};
const id = (index: number): string => edit.getClipId(0, index)!;
const clips = (): Clip[] => edit.getEdit().timeline.tracks[0]!.clips;
const starts = (): unknown[] => clips().map(({ start }) => start);
const settled = (): Promise<void> =>
	new Promise(resolve => {
		setTimeout(resolve);
	});
/** Holds what is asked for until the returned call, and then waits for all of it */
const hold = (): (() => Promise<void>) => {
	let release = (): void => {};
	edit.executeEditCommand({
		name: "hold",
		execute: () =>
			new Promise<CommandResult>(resolve => {
				release = () => resolve({ status: "noop" });
			})
	});
	return async () => {
		release();
		await settled();
	};
};

beforeEach(() => {
	warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
});

describe("a change that waits", () => {
	it("keeps what the ones ahead of it wrote, each with its own undo", async () => {
		await load([clip(0)]);
		const release = hold();
		edit.updateClip(0, 0, { fit: "contain" });
		edit.updateClipById(id(0), { opacity: 0.4 });
		await release();

		expect(clips()).toEqual([clip(0, { fit: "contain", opacity: 0.4 })]);
		await edit.undo();
		expect(clips()).toEqual([clip(0, { fit: "contain" })]);
		await edit.undo();
		expect(clips()).toEqual([clip(0)]);
	});

	it("deletes the two clips it was given by id, and by place whatever is there by then", async () => {
		await load([0, 1, 2, 3, 4, 5].map(start => clip(start)));
		const release = hold();
		edit.deleteClipById(id(0));
		edit.deleteClipById(id(1));
		edit.deleteClip(0, 0);
		edit.deleteClip(0, 0);
		await release();

		expect(starts()).toEqual([4, 5]);
	});

	it.each<[string, (clipId: string) => Promise<CommandResult>, (clipId: string) => string]>([
		["updateClip", () => edit.updateClip(0, 0, { opacity: 0.4 }), () => "No clip at track 0, index 0"],
		["updateClipById", clipId => edit.updateClipById(clipId, { opacity: 0.4 }), clipId => `No clip with id ${clipId}`],
		["moveClipById", clipId => edit.moveClipById(clipId, 0, sec(8)), clipId => `No clip with id ${clipId}`],
		["deleteClipById", clipId => edit.deleteClipById(clipId), clipId => `No clip with id ${clipId}`]
	])("changes no other clip once its own is deleted: %s", async (_, act, message) => {
		await load([clip(0), clip(1), clip(2)]);
		const release = hold();
		const clipId = id(0);
		edit.deleteClip(0, 0);
		const result = act(clipId);
		await release();

		expect(clips()).toEqual([clip(1), clip(2)]);
		expect(await result).toEqual({ status: "noop", message: message(clipId) });
		expect(warn).toHaveBeenCalledWith(message(clipId));
	});

	it("fails at the call for a value no clip takes, and at its turn for one the clip can't take by then", async () => {
		await load([clip(0), clip(1)]);
		const release = hold();
		expect(() => edit.updateClip(0, 0, { opacity: "no" } as never)).toThrow();
		await expect(edit.moveClipById(id(0), 0, "auto" as never)).rejects.toThrow(/smart-clip start/);

		edit.updateClip(0, 1, { start: "auto" } as never);
		const moved = expect(edit.moveClipById(id(1), 0)).rejects.toThrow(/smart-clip start/);
		await release();
		await moved;
		expect(clips()).toEqual([clip(0), clip("auto")]);
	});

	it.each<[string, () => unknown]>([
		["updateClipById", () => edit.updateClipById(id(0), { opacity: 0.4 })],
		["moveClipById", () => edit.moveClipById(id(0), 0, sec(3))]
	])("throws where it's asked for inside a plugin's veto: %s", async (_, act) => {
		await load([clip(0), clip(1)]);
		const thrown = jest.fn();
		const veto = () => {
			try {
				act();
			} catch (error) {
				thrown((error as Error).message);
			}
			return undefined;
		};
		edit.use({ name: "acme-lock", setup: context => context.unstable_onTransaction({ veto }) });
		await edit.updateClip(0, 1, { opacity: 0.4 });

		expect(thrown.mock.calls).toEqual([[expect.stringContaining("can't change the edit")]]);
	});
});

describe("a load that lands while another applies its changes", () => {
	const faint = (opacities: number[], fps: number): EditConfig =>
		config(
			opacities.map((opacity, index) => clip(index, { opacity })),
			{ output: { size: { width: 1000, height: 720 }, format: "mp4", fps } as EditConfig["output"] }
		);
	const FIRST = faint([0.1, 0.2, 0.3], 12);
	/** What is on the canvas, and what the export holds */
	const state = (of: Edit): unknown => ({
		edit: of.getEdit(),
		players: of.getTracks().map(track => track.map(player => [player.clipConfiguration.opacity, player.getStart()])),
		output: [of.getOutputSize(), of.getOutputFps()]
	});

	it.each<[string, EditConfig]>([
		["the same edit", FIRST],
		["one with other values", faint([0.1, 0.5, 0.3], 24)],
		["the edit before it", config([clip(0), clip(1), clip(2)])],
		["one with other clips", config([5, 6, 7, 8].map(start => clip(start)))]
	])("leaves its own edit: %s", async (_, second) => {
		const fresh = new Edit(second);
		await fresh.load();
		const expected = state(fresh);
		fresh.dispose();

		await load([clip(0), clip(1), clip(2)]);
		const release = hold();
		const heard: string[] = [];
		const first = edit.loadEdit(FIRST);
		await settled();
		edit.events.on(EditEvent.EditChanged, ({ source }) => heard.push(source));
		await edit.loadEdit(second);
		expect(heard).toEqual(["loadEdit"]);

		await release();
		await first;
		expect(state(edit)).toEqual(expected);
	});
});
