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

	it("writes what it was given, though the caller changes its object since", async () => {
		await load([clip(0)]);
		const release = hold();
		const tween = { from: 0, to: 1, start: 0, length: 1 };
		const updates = { offset: { x: 0.1 }, opacity: [{ ...tween }] };
		edit.updateClip(0, 0, updates as Partial<Clip>);
		edit.actions.run("clip.set", { clipId: id(0), path: "scale", value: updates.opacity });
		updates.offset.x = 0.9;
		updates.opacity[0]!.to = 0.5;
		await release();

		expect(clips()).toEqual([clip(0, { offset: { x: 0.1 }, opacity: [tween], scale: [tween] })]);
	});

	it("moves a clip as far as every nudge asked", async () => {
		await load([clip(0)]);
		const release = hold();
		edit.actions.run("clip.move", { clipId: id(0), x: 64, y: 0 });
		edit.actions.run("clip.move", { clipId: id(0), x: 64, y: 36 });
		await release();

		expect(clips()[0]!.offset).toEqual({ x: expect.closeTo(0.1), y: expect.closeTo(-0.05) });
	});
	const key = (action: string, time: number, more: object = {}) =>
		edit.actions.run(`keyframe.${action}`, { clipId: id(0), path: "opacity", time, ...more });

	it("leaves an animation that keyframes can't show, put there ahead of it", async () => {
		const cut = [
			{ from: 0, to: 0, start: 0, length: 1, interpolation: "constant" },
			{ from: 1, to: 1, start: 1, length: 1, interpolation: "constant" }
		] as Clip["opacity"];
		await load([clip(0, { length: 4 })]);
		const release = hold();
		edit.updateClip(0, 0, { opacity: cut });
		key("add", 1, { value: 0.5 });
		await release();

		expect(clips()[0]!.opacity).toEqual(cut);
	});

	it.each<[string, () => unknown, number[]]>([
		["two, by an action", () => [0, 1].map(id).forEach(clipId => edit.actions.run("clip.delete", { clipId })), [2, 3]],
		["the selected one, asked twice", () => [0, 1].forEach(() => edit.actions.run("selection.delete", undefined)), [1, 2, 3]]
	])("deletes no neighbour of the clip it was given: %s", async (_, act, left) => {
		await load([0, 1, 2, 3].map(start => clip(start)));
		edit.selectClip(0, 0);
		const release = hold();
		act();
		await release();

		expect(starts()).toEqual(left);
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

describe("a change for an edit that has gone by its turn", () => {
	it("leaves a clip alone that a load hasn't drawn yet, as it is nudged", async () => {
		const next = config([clip(5), clip(6)]);
		const withIds = config([{ ...clip(5), id: "five" } as Clip, clip(6)]);
		await load([clip(0)]);
		const loading = edit.loadEdit(withIds);
		edit.actions.run("clip.move", { clipId: "five", x: 64, y: 0 });
		await loading;

		expect(edit.getEdit()).toEqual(next);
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

describe("a change made by place, once a clip has moved past another and kept its time", () => {
	const [FIRST, SECOND] = [clip(2, { length: 2 }), clip(2, { length: 3, opacity: 0.5 })];

	it.each<[string, () => unknown, Clip[]]>([
		["updateClipTiming", () => edit.updateClipTiming(0, 0, { length: sec(4) }), [{ ...SECOND, length: 4 }, FIRST]],
		["trimClipToPlayhead", () => edit.trimClipToPlayhead(0, 0, "end", 3), [{ ...SECOND, length: 1 }, FIRST]],
		["an action on the clip selected there", () => [edit.selectClip(0, 0), edit.actions.run("selection.delete", undefined)], [FIRST]]
	])("reaches the clip that the document has there: %s", async (_, act, expected) => {
		await load([FIRST, SECOND]);
		await edit.moveClipById(id(0), 0, sec(2));
		expect(clips()).toEqual([SECOND, FIRST]);
		await act();
		await settled();

		expect(clips()).toEqual(expected);
		expect(edit.getTracks()[0]!.map(player => player.getLength())).toEqual(expected.map(({ length }) => length));
	});
});
