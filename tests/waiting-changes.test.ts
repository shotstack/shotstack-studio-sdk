/**
 * @jest-environment jsdom
 */
import type { CommandResult } from "@core/commands/types";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { sec } from "@core/timing/types";
import type { Clip, EditConfig } from "@schemas";
import * as pixi from "pixi.js";

import installGenerator from "./helpers/install-generator";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

type Given = Partial<Omit<Clip, "start" | "length">> & { start?: unknown; length?: unknown };
const clip = (start: unknown, more: Given = {}): Clip =>
	({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 1, ...more }) as Clip;
const config = (clips: Clip[], more: Partial<EditConfig> = {}): EditConfig =>
	({ timeline: { tracks: [{ clips }] }, output: { size: { width: 1280, height: 720 }, format: "mp4" }, ...more }) as EditConfig;
const OVERTAKEN = { status: "noop", message: "Another edit was loaded" };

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

	const audio = (src: string) => ({ asset: { type: "audio", src } }) as Given;
	const set = (path: string, value: unknown) => edit.actions.run("clip.set", { clipId: id(0), path, value });
	const setField = () => edit.actions.run("merge.set", { find: "F", replace: "0.6" });
	it.each<[string, Clip, () => unknown, Given]>([
		[
			"a position on x and one on y",
			clip(0, { offset: { x: 0, y: 0 } }),
			() => [edit.actions.run("clip.move", { clipId: id(0), x: 64, y: 0 }), set("offset.y", 0.2)],
			{ offset: { x: expect.closeTo(0.05), y: 0.2 } }
		],
		[
			"two values of one group",
			clip(0, { offset: { x: 0, y: 0 } }),
			() => [set("offset.x", 0.1), set("offset.y", 0.2)],
			{ offset: { x: 0.1, y: 0.2 } }
		],
		[
			"another file and its volume",
			clip(0, audio("https://example.com/a.mp3")),
			() => [edit.updateClip(0, 0, audio("https://example.com/b.mp3") as Partial<Clip>), set("asset.volume", 0.5)],
			{ asset: { type: "audio", src: "https://example.com/b.mp3", volume: 0.5 } }
		],
		[
			"a field's value and its place on a clip",
			clip(0),
			() => [setField(), edit.actions.run("merge.bind", { clipId: id(0), path: "opacity", find: "F" })],
			{ opacity: "{{ F }}" as never }
		],
		[
			"a field's value and its leaving a clip",
			clip(0, { opacity: "{{ F }}" as never }),
			() => [setField(), edit.actions.run("merge.unbind", { clipId: id(0), path: "opacity" })],
			{ opacity: 0.6 }
		],
		[
			"a value and a keyframe of one group",
			clip(0, { offset: { x: [{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" }], y: 0 } }),
			() => [set("offset.y", 0.2), edit.actions.run("keyframe.remove", { clipId: id(0), path: "offset.x", time: 1 })],
			{ offset: { x: 0, y: 0.2 } }
		]
	])("lands with the one ahead of it: %s", async (_, given, act, changed) => {
		await load([given], { merge: [{ find: "F", replace: "0.3" }] });
		const release = hold();
		act();
		await release();

		expect(clips()).toEqual([{ ...given, ...changed }]);
		if (changed.opacity) expect(edit.getResolvedClip(0, 0)!.opacity).toBe(0.6);
	});

	const keyframes = () => edit.keyframes.get(id(0), "opacity")!.map(({ time, value, easing }) => [time, value, ...(easing ? [easing] : [])]);
	const key = (action: string, time: number, more: object = {}) =>
		edit.actions.run(`keyframe.${action}`, { clipId: id(0), path: "opacity", time, ...more });
	it.each<[string, () => unknown, unknown[]]>([
		[
			"two added",
			() => [key("add", 1, { value: 0.2 }), key("add", 3, { value: 0.4 })],
			[
				[0, 0],
				[1, 0.2],
				[3, 0.4],
				[4, 1]
			]
		],
		[
			"one added and one taken away",
			() => [key("add", 1, { value: 0.2 }), key("remove", 4)],
			[
				[0, 0],
				[1, 0.2]
			]
		],
		[
			"one moved and another eased",
			() => [key("move", 4, { to: 3 }), key("ease", 0, { easing: "easeIn" })],
			[
				[0, 0, "easeIn"],
				[3, 1]
			]
		],
		[
			"one moved to where another was added",
			() => [key("add", 3, { value: 0.4 }), key("move", 4, { to: 3 })],
			[
				[0, 0],
				[3, 0.4],
				[4, 1]
			]
		],
		["both taken away", () => [key("remove", 0), key("remove", 4)], []]
	])("keeps the keyframes the ones ahead of it wrote: %s", async (_, act, left) => {
		await load([clip(0, { length: 4, opacity: [{ from: 0, to: 1, start: 0, length: 4, interpolation: "linear" }] })]);
		const release = hold();
		act();
		await release();

		expect([keyframes(), clips()[0]!.opacity]).toEqual([left, left.length ? expect.any(Array) : 1]);
	});

	it("keeps three keyframes added to a property that had none", async () => {
		await load([clip(0, { length: 4 })]);
		const release = hold();
		key("add", 0);
		key("add", 1, { value: 0.5 });
		key("add", 2, { value: 0.2 });
		await release();

		expect(keyframes()).toEqual([
			[0, 1],
			[1, 0.5],
			[2, 0.2]
		]);
	});

	it("gives two keyframes the value a change ahead of them set", async () => {
		await load([clip(0, { length: 4 })]);
		const release = hold();
		set("opacity", 0.3);
		key("add", 0);
		key("add", 2);
		await release();

		expect(keyframes()).toEqual([
			[0, 0.3],
			[2, 0.3]
		]);
	});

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

	const bind = () => edit.actions.run("merge.bind", { clipId: id(0), path: "opacity", find: "F" });
	const unbind = () => edit.actions.run("merge.unbind", { clipId: id(0), path: "opacity" });
	const fade = [{ from: 0, to: 1, start: 0, length: 1 }] as Clip["opacity"];
	it.each<[string, boolean, () => unknown, Clip["opacity"], [unknown, boolean]]>([
		["a field taken off once an undo has", true, () => [edit.undo(), unbind()], undefined, [undefined, false]],
		["a field taken off once keyframes have", true, () => [edit.updateClip(0, 0, { opacity: fade }), unbind()], fade, ["{{ F }}", true]],
		["a field taken off twice", true, () => [unbind(), unbind()], 0.3, ["{{ F }}", true]],
		["a field whose value no longer fits", false, () => [edit.changeMergeValue("F", "wide"), bind()], undefined, [undefined, false]],
		[
			"a value that doesn't fit the property bound by then",
			false,
			() => [bind(), edit.changeMergeValue("F", "wide")],
			"{{ F }}" as never,
			[undefined, false]
		],
		["a field on a property that has keyframes by then", false, () => [edit.updateClip(0, 0, { opacity: fade }), bind()], fade, [undefined, false]]
	])("does nothing where it would be refused by then: %s", async (_, bound, act, opacity, before) => {
		await load([clip(0)], { merge: [{ find: "F", replace: "0.3" }] });
		if (bound) await bind();
		const release = hold();
		act();
		await release();

		expect(clips()[0]!.opacity).toEqual(opacity);
		// Only the change ahead is there to undo
		await edit.undo();
		expect([clips()[0]!.opacity, edit.canUndo]).toEqual(before);
	});

	it("binds typed text to the value its field has by then", async () => {
		await load([clip(0)], { merge: [{ find: "F", replace: "0.3" }] });
		const release = hold();
		edit.changeMergeValue("F", "0.6");
		edit.updateClipTemplate(0, 0, "opacity", "{{ F }}");
		await release();

		expect([clips()[0]!.opacity, Number(edit.getResolvedClip(0, 0)!.opacity)]).toEqual(["{{ F }}", 0.6]);
	});

	const byId: [string, (clipId: string) => unknown, Clip | null][] = [
		["updateClip", () => edit.updateClip(0, 1, { opacity: 0.4 }), clip(1, { opacity: 0.4 })],
		["updateClipById", clipId => edit.updateClipById(clipId, { opacity: 0.4 }), clip(1, { opacity: 0.4 })],
		["moveClipById", clipId => edit.moveClipById(clipId, 0, sec(3)), clip(3)],
		["clip.set", clipId => edit.actions.run("clip.set", { clipId, path: "opacity", value: 0.4 }), clip(1, { opacity: 0.4 })],
		["clip.timing", clipId => edit.actions.run("clip.timing", { clipId, length: 3 }), clip(1, { length: 3 })],
		["clip.delete", clipId => edit.actions.run("clip.delete", { clipId }), null],
		["clip.template", clipId => edit.actions.run("clip.template", { clipId, path: "fit", template: "contain" }), clip(1, { fit: "contain" })]
	];
	it.each(byId)("reaches its own clip after one before it is deleted: %s", async (_, act, changed) => {
		await load([clip(0), clip(1), clip(5)]);
		const release = hold();
		const clipId = id(1);
		edit.deleteClipById(id(0));
		act(clipId);
		await release();

		expect(clips()).toEqual([...(changed ? [changed] : []), clip(5)]);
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
		await expect(edit.updateClip(0, 0, { opacity: "no" } as never)).rejects.toThrow();
		await expect(edit.moveClipById(id(0), 0, "auto" as never)).rejects.toThrow(/smart-clip start/);

		edit.updateClip(0, 1, { start: "auto" } as never);
		const moved = expect(edit.moveClipById(id(1), 0)).rejects.toThrow(/smart-clip start/);
		await release();
		await moved;
		expect(clips()).toEqual([clip(0), clip("auto")]);
	});

	it.each<[string, () => unknown]>([
		["updateClipById", () => edit.updateClipById(id(0), { opacity: 0.4 })],
		["moveClipById", () => edit.moveClipById(id(0), 0, sec(3))],
		["setOutputFps", () => edit.setOutputFps(12)],
		["setTimelineBackground", () => edit.setTimelineBackground("#123456")],
		["deleteTrack", () => edit.deleteTrack(0)]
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
		edit.use({ name: "acme-lock", setup: studio => studio.actions.onTransaction({ veto }) });
		await edit.updateClip(0, 1, { opacity: 0.4 });

		expect(thrown.mock.calls).toEqual([[expect.stringContaining("can't change the edit")]]);
	});
});

describe("a change for an edit that has gone by its turn", () => {
	const loads: [string, () => EditConfig][] = [
		["as many clips", () => config([clip(5), clip(6), clip(7)])],
		["other clips", () => config([clip(5), clip(6), clip(7), clip(8)])]
	];
	const calls: [string, () => Promise<unknown>][] = [
		["updateClip", () => edit.updateClip(0, 0, { opacity: 0.4 })],
		["updateClipById", () => edit.updateClipById(id(0), { opacity: 0.4 })],
		["updateClipTiming", () => edit.updateClipTiming(0, 0, { length: sec(3) })],
		["moveClipById", () => edit.moveClipById(id(0), 0, sec(9))],
		["deleteClip", () => edit.deleteClip(0, 0)],
		["deleteClipById", () => edit.deleteClipById(id(0))],
		["splitClip", () => edit.splitClip(0, 0, 0.5)],
		["addClip", () => edit.addClip(0, clip(9))],
		["addTrack", () => edit.addTrack(0, { clips: [clip(9)] })],
		["deleteTrack", () => edit.deleteTrack(0)],
		["setOutputFps", () => edit.setOutputFps(12)],
		["setTimelineBackground", () => edit.setTimelineBackground("#123456")],
		["changeMergeValue", () => edit.changeMergeValue("X", "1")],
		["undo", () => edit.undo()]
	];
	it.each(loads.flatMap(([shape, next]) => calls.map(([name, act]) => ({ name, shape, next, act }))))(
		"changes nothing in one with $shape: $name",
		async ({ next, act }) => {
			await load([clip(0), clip(1), clip(2)]);
			await edit.updateClip(0, 1, { opacity: 0.9 });
			const release = hold();
			const result = act();
			const loading = edit.loadEdit(next());
			await release();
			await loading;

			expect(await result).toEqual(OVERTAKEN);
			expect(edit.getEdit()).toEqual(next());
		}
	);

	const image = clip(0, { asset: { type: "image", src: "https://example.com/a.jpg" } });
	const captions = clip(0, { asset: { type: "rich-caption", src: "alias://speech" } });
	const speech = clip(6, { asset: { type: "audio", src: "https://example.com/a.mp3" } });
	it.each<[string, () => Promise<unknown>]>([
		["addClip", () => edit.addClip(0, image)],
		["addTrack", () => edit.addTrack(0, { clips: [image] })],
		["addTrack, with captions to link", () => edit.addTrack(0, { clips: [captions] })],
		["addFont", () => edit.addFont("https://example.com/a.ttf")],
		["setFonts", () => edit.setFonts([{ src: "https://example.com/a.ttf" }])],
		["setOutput, between two of its parts", () => edit.setOutput({ size: { width: 640, height: 360 }, fps: 12 })]
	])("changes nothing when it goes while a URL is checked: %s", async (_, act) => {
		await load([clip(0)]);
		const added = act();
		await edit.loadEdit(config([clip(5), speech]));
		await added;
		await settled();

		expect(edit.getEdit()).toEqual(config([clip(5), speech]));
	});

	it.each<[string, () => Promise<unknown>]>([
		["several settings", () => edit.setOutput({ size: { width: 640, height: 360 }, fps: 12 })],
		[
			"a group",
			() =>
				edit.runGroup([
					{ action: "output.set", payload: { size: { width: 640, height: 360 } } },
					{ action: "output.set", payload: { fps: 12 } }
				])
		]
	])("an undo of %s writes nothing into the edit that is loaded between two of them", async (_, change) => {
		const next = config([clip(5), clip(6)], { output: { size: { width: 100, height: 100 }, format: "gif", fps: 30 } });
		await load([clip(0)]);
		await change();
		const undone = edit.undo();
		await edit.loadEdit(next);

		expect(await undone).toEqual(OVERTAKEN);
		expect([edit.getEdit(), edit.getOutputSize()]).toEqual([next, { width: 100, height: 100 }]);
	});

	it("leaves a clip alone that a load hasn't drawn yet, as it is nudged", async () => {
		const next = config([clip(5), clip(6)]);
		const withIds = config([{ ...clip(5), id: "five" } as Clip, clip(6)]);
		await load([clip(0)]);
		const loading = edit.loadEdit(withIds);
		edit.actions.run("clip.move", { clipId: "five", x: 64, y: 0 });
		await loading;

		expect(edit.getEdit()).toEqual(next);
	});

	it("keeps what was generated for a clip that the next edit has too", async () => {
		const prompted = (opacity: number): EditConfig => config([clip(0, { asset: { type: "image", prompt: "a hat" }, opacity })]);
		await load(prompted(1).timeline.tracks[0]!.clips);
		installGenerator(edit, async () => ({ url: "https://example.com/hat.jpg" }));
		const release = hold();
		const generated = edit.generateClip(id(0));
		await settled();
		const loading = edit.loadEdit(prompted(0.5));
		await release();
		await Promise.all([generated, loading]);

		expect(clips()).toEqual([clip(0, { asset: { type: "image", prompt: "a hat", src: "https://example.com/hat.jpg" }, opacity: 0.5 })]);
		expect(edit.getClipGenerationState(id(0))).toBeUndefined();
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
