/**
 * @jest-environment jsdom
 */
import { AddClipCommand } from "@core/commands/add-clip-command";
import { AttachLumaCommand } from "@core/commands/attach-luma-command";
import { CompositeCommand } from "@core/commands/composite-command";
import { CreateTrackAndMoveClipCommand } from "@core/commands/create-track-and-move-clip-command";
import { DeleteClipCommand } from "@core/commands/delete-clip-command";
import { DetachLumaCommand } from "@core/commands/detach-luma-command";
import { MoveClipCommand } from "@core/commands/move-clip-command";
import { MoveClipWithMatteCommand } from "@core/commands/move-clip-with-matte-command";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import * as resolver from "@core/timing/resolver";
import { sec } from "@core/timing/types";
import { TimingManager } from "@core/timing-manager";
import type { Asset, Clip, EditConfig, ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

import lumaOf from "./helpers/luma-of";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

const clip = (start: unknown, length: unknown = 1, alias?: string): ResolvedClip =>
	({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length, ...(alias && { alias }) }) as ResolvedClip;
const edits = (clips: unknown[], size = { width: 1280, height: 720 }): EditConfig =>
	({ timeline: { tracks: [{ clips }] }, output: { size, format: "mp4" } }) as EditConfig;
const NOPE = clip("alias://nope");
/** `one` plays as long as `last`, which follows the clip between them */
const TRACK = [clip(0, "alias://last", "one"), clip(1), clip("auto", 1, "last")];

const UNKNOWN = /^Alias reference "alias:\/\/nope" not found/;
const DUPLICATE = /^Duplicate alias "one"/;
const CIRCULAR = /Circular alias reference/;

/** Throws the reason an action gives for refusing up front, which leaves nothing to put back */
const run = async (edit: Edit, action: string, payload: { path?: string; [key: string]: unknown }, index = 1): Promise<unknown> => {
	const given = { clipId: edit.getClipId(0, index)!, ...payload };
	const reason = edit.actions.can(action, given);
	if (typeof reason === "string") throw new Error(reason);
	return edit.actions.run(action, given);
};

/** The last column is what the steps before the refused one tell of. All but the duration waits for the last step. */
const changes: [string, RegExp, (edit: Edit) => Promise<unknown>, string[]?][] = [
	["updateClip, for an unknown start", UNKNOWN, edit => edit.updateClip(0, 1, NOPE)],
	["updateClip, for an unknown length", UNKNOWN, edit => edit.updateClip(0, 1, clip(1, "alias://nope"))],
	["updateClip, for an alias another clip has", DUPLICATE, edit => edit.updateClip(0, 1, clip(1, 1, "one"))],
	[
		"updateClip, for an alias it gives up while in use",
		/^Alias reference "alias:\/\/last" not found/,
		edit => edit.updateClip(0, 2, { alias: "end" })
	],
	["updateClip, for a circle", CIRCULAR, edit => edit.updateClip(0, 2, { start: "alias://one" } as unknown as Partial<ResolvedClip>)],
	["clip.set", UNKNOWN, async edit => edit.actions.run("clip.set", { clipId: edit.getClipId(0, 1)!, path: "start", value: "alias://nope" })],
	[
		"merge.bind",
		/^Internal error: Alias "nope" not resolved/,
		async edit => edit.actions.run("merge.bind", { clipId: edit.getClipId(0, 1)!, path: "start", find: "START", replace: "alias://nope" })
	],
	["updateClipTiming", UNKNOWN, edit => edit.updateClipTiming(0, 1, { start: "alias://nope" } as never)],
	["clip.timing", /^start can.t be alias:/, edit => run(edit, "clip.timing", { start: "alias://nope" })],
	["clip.timing, for a circle", CIRCULAR, edit => run(edit, "clip.timing", { start: "auto" })],
	["clip.timing, for a circle with a length to the end", CIRCULAR, edit => run(edit, "clip.timing", { start: "auto", length: "end" })],
	[
		"clip.template, for an unknown start",
		/^Set start with clip.timing/,
		edit => run(edit, "clip.template", { path: "start", template: "alias://nope" })
	],
	[
		"clip.template, for an alias another clip has",
		/^Set alias with clip.set/,
		edit => run(edit, "clip.template", { path: "alias", template: "one" })
	],
	[
		"clip.template, for an alias it gives up while in use",
		/^Set alias with clip.set/,
		edit => run(edit, "clip.template", { path: "alias", template: "end" }, 2)
	],
	["addClip", UNKNOWN, edit => edit.addClip(0, NOPE)],
	["addClip, two tracks on", UNKNOWN, edit => edit.addClip(2, NOPE)],
	["addTrack", UNKNOWN, edit => edit.addTrack(0, { clips: [NOPE as Clip] })],
	[
		"addTracksFromJson",
		UNKNOWN,
		edit => edit.addTracksFromJson([{ clips: [clip(0, "alias://nope") as Clip] }, { clips: [clip(0, 50) as Clip] }]),
		["duration:changed", "duration:changed"]
	],
	// Without the clip between them, `last` follows `one`, whose length it sets
	["a drag to a new track, for a circle", CIRCULAR, edit => edit.executeEditCommand(new CreateTrackAndMoveClipCommand(1, 0, 1, sec(1)))]
];

describe.each([
	["with no plugins", () => {}],
	["while a plugin watches transactions", (edit: Edit) => edit.use({ name: "watcher", setup: context => context.unstable_onTransaction({}) })]
])("an alias the edit refuses, %s", (_, install) => {
	it.each(changes)("leaves the edit as it was: %s", async (_name, reason, change, told = []) => {
		const edit = new Edit(edits(TRACK));
		await edit.load();
		install(edit);
		const before = edit.getEdit({ includeIds: true });
		const resolved = structuredClone(edit.getResolvedEdit());
		const players = edit.getTracks().flat();
		const heard: string[] = [];
		Object.values(EditEvent).forEach(name => edit.events.on(name, () => heard.push(name)));

		await expect(change(edit)).rejects.toThrow(reason);

		expect(edit.getEdit({ includeIds: true })).toStrictEqual(before);
		expect(edit.getResolvedEdit()).toStrictEqual(resolved);
		expect(
			edit
				.getTracks()
				.flat()
				.map(player => players.indexOf(player))
		).toEqual([0, 1, 2]);
		expect([edit.canUndo, heard]).toEqual([false, told]);

		await edit.updateClip(0, 1, { opacity: 0.4 });
		const next = [edit.getEdit().timeline.tracks[0]!.clips[1]!.opacity, edit.canUndo, heard];
		await edit.undo();

		expect(next).toEqual([0.4, true, expect.arrayContaining([EditEvent.ClipUpdated, EditEvent.EditChanged])]);
		expect(edit.getEdit({ includeIds: true })).toStrictEqual(before);
		edit.dispose();
	});
});

it.each(["auto", "end"])("takes a length of %s between clips an alias links", async length => {
	const edit = new Edit(edits(TRACK));
	await edit.load();
	const before = edit.getEdit();

	await run(edit, "clip.timing", { length });
	await edit.updateClip(0, 1, { opacity: 0.4 });

	expect(edit.getEdit().timeline.tracks[0]!.clips[1]).toMatchObject({ start: 1, length, opacity: 0.4 });
	await edit.undo();
	await edit.undo();
	expect(edit.getEdit()).toStrictEqual(before);
	edit.dispose();
});

describe.each([
	["", () => {}],
	[" while a plugin watches", (edit: Edit) => edit.use({ name: "watcher", setup: context => context.unstable_onTransaction({}) })]
])("a preview the edit refuses%s", (_, install) => {
	it.each(["auto", "alias://nope"])("snaps back from a start of %s, and the gesture goes on", async start => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const edit = new Edit(edits(TRACK));
		await edit.load();
		install(edit);
		const gesture = edit.beginTransaction();
		const clipId = edit.getClipId(0, 1)!;
		const shown = [{ opacity: 0.4 }, { start }, { scale: 0.5 }].map(updates => gesture.update(clipId, updates as unknown as Partial<ResolvedClip>));
		const { status } = await gesture.commit();
		await edit.updateClip(0, 0, { opacity: 0.6 });

		expect([shown, status]).toEqual([[true, false, true], "success"]);
		expect(edit.getEdit().timeline.tracks[0]!.clips[1]).toEqual({ ...clip(1), opacity: 0.4, scale: 0.5 });
		edit.dispose();
		warn.mockRestore();
	});
});

it("moves a clip linked across tracks as a gesture sets a start of auto, and back as it's cancelled", async () => {
	const config = edits([clip(1), clip("auto", 1, "x")]);
	config.timeline.tracks.push({ clips: [clip("alias://x") as unknown as Clip] });
	const edit = new Edit(config);
	await edit.load();
	const starts = () => edit.getTracks().map(track => track.map(player => player.getStart()));
	const gesture = edit.beginTransaction();
	const seen = [starts()];
	gesture.update(edit.getClipId(0, 0)!, { start: "auto" } as unknown as Partial<ResolvedClip>);
	seen.push(starts());
	gesture.cancel();

	expect([...seen, starts()]).toEqual([
		[[1, 2], [2]],
		[[0, 1], [1]],
		[[1, 2], [2]]
	]);
	edit.dispose();
});

it("moves a clip linked across tracks with each undo and redo of a start of auto", async () => {
	const config = edits([clip(1), clip("auto", 1, "x")]);
	config.timeline.tracks.push({ clips: [clip("alias://x") as unknown as Clip] });
	const edit = new Edit(config);
	await edit.load();
	const starts = () => [
		edit.getTracks().map(track => track.map(player => player.getStart())),
		edit.getResolvedEdit().timeline.tracks.map(track => track.clips.map(({ start }) => start))
	];
	const seen = [starts()];
	await edit.updateClipTiming(0, 0, { start: "auto" });
	seen.push(starts());
	await edit.undo();
	seen.push(starts());
	await edit.redo();
	seen.push(starts());
	edit.dispose();

	const [before, after] = [
		[[1, 2], [2]],
		[[0, 1], [1]]
	].map(at => [at, at]);
	expect(seen).toEqual([before, after, before, after]);
});

const fail = (): never => {
	throw new Error("A step failed");
};

it.each(["undo", "redo"] as const)("leaves the edit as it was when the last step of its %s fails", async call => {
	const edit = new Edit(edits([clip(0), clip(1)]));
	await edit.load();
	const [first, second] = [new DeleteClipCommand(0, 1), new AddClipCommand(0, clip(4))];
	await edit.executeEditCommand(new CompositeCommand([first, second]));
	if (call === "redo") await edit.undo();
	if (call === "undo") jest.spyOn(first, "undo").mockImplementationOnce(fail);
	else jest.spyOn(second, "execute").mockImplementationOnce(fail);
	// The clip that the step before takes away
	edit.selectClip(0, 1);
	const shown = () => [
		edit.getEdit({ includeIds: true }),
		edit.getResolvedEdit(),
		edit.getTracks().map(track => track.map(({ clipId, clipConfiguration }) => [clipId, clipConfiguration.start])),
		edit.editorState.get().selection,
		edit.canUndo,
		edit.canRedo
	];
	const before = structuredClone(shown());
	const drawn = jest.fn();
	edit.events.on(EditEvent.TimelineUpdated, drawn);

	await expect(edit[call]()).rejects.toThrow("A step failed");
	expect(shown()).toStrictEqual(before);
	expect(drawn).toHaveBeenLastCalledWith({ current: edit.getEdit() });

	await edit.updateClip(0, 1, { opacity: 0.4 });
	const { opacity } = edit.getEdit().timeline.tracks[0]!.clips[1]!;
	await edit.undo();
	expect([opacity, edit.getEdit({ includeIds: true })]).toStrictEqual([0.4, before[0]]);
	edit.dispose();
});

/** An edit with a clip alone on its first track, and on the second a clip with one of `type` over it */
const openPair = async (type: "image" | "luma"): Promise<Edit> => {
	const config = edits([clip(5)]);
	const over = { asset: { type, src: "https://example.com/a.png" }, start: 0, length: 2 };
	config.timeline.tracks.push({ clips: [clip(0, 2), over] as Clip[] });
	const edit = new Edit(config);
	jest.spyOn(edit.assetLoader, "load").mockResolvedValue(null);
	await edit.load();
	return edit;
};
const moveBoth = (edit: Edit) =>
	edit.executeEditCommand(new MoveClipWithMatteCommand(new MoveClipCommand(1, 0, 0, sec(1)), edit.getClipId(1, 0)!, [edit.getClipId(1, 1)!]));

it.each<[string, "clip:updated" | "clip:restored" | "clip:selected", (edit: Edit) => Promise<unknown>]>([
	["a move that took its track away", EditEvent.ClipUpdated, edit => edit.moveClipById(edit.getClipId(0, 0)!, 1, sec(7))],
	["a delete of a track's only clip", EditEvent.ClipRestored, edit => edit.deleteClip(0, 0)],
	["a move with a matte", EditEvent.ClipUpdated, moveBoth],
	["a move with a matte, stopped as it selects the clip,", EditEvent.ClipSelected, moveBoth]
])("undoes %s when tried again after a listener stopped it", async (_, event, change) => {
	const edit = await openPair("luma");
	const shown = () => edit.getEdit({ includeIds: true });
	const before = shown();
	await change(edit);
	edit.clearSelection();
	const after = shown();
	edit.events.on(event, jest.fn().mockImplementationOnce(fail));

	await expect(edit.undo()).rejects.toThrow("A step failed");
	const seen = [shown()];
	await edit.undo();
	seen.push(shown());
	await edit.redo();
	seen.push(shown());

	expect(seen).toStrictEqual([after, before, after]);
	edit.dispose();
});

it.each(["do", "undo", "redo"] as const)("leaves a matte with its clip when the %s of a change to it fails", async call => {
	const edit = await openPair(call === "undo" ? "image" : "luma");
	const [content, matte] = [edit.getClipId(1, 0)!, edit.getClipId(1, 1)!];
	const [first, last] = [new AddClipCommand(0, clip(7)), new AddClipCommand(0, clip(8))];
	const command = new CompositeCommand([first, call === "undo" ? new AttachLumaCommand(1, 1, 1, 0) : new DetachLumaCommand(1, 1, "image"), last]);
	if (call !== "do") await edit.executeEditCommand(command);
	if (call === "redo") await edit.undo();
	if (call === "undo") jest.spyOn(first, "undo").mockImplementationOnce(fail);
	else jest.spyOn(last, "execute").mockImplementationOnce(fail);

	await expect(call === "do" ? edit.executeEditCommand(command) : edit[call]()).rejects.toThrow("A step failed");
	expect(lumaOf(edit, content)).toBe(matte);

	await edit.deleteClip(1, 0);
	expect(edit.getClipById(matte)).toBeNull();
	edit.dispose();
});

it("leaves the edit as it was when a change a plugin refuses can't be undone", async () => {
	const edit = new Edit(edits([clip(0), clip(1)]));
	await edit.load();
	edit.use({ name: "keeper", setup: context => context.unstable_onTransaction({ veto: () => "Kept" }) });
	const command = new DeleteClipCommand(0, 1);
	jest.spyOn(command, "undo").mockImplementationOnce(fail);
	const before = edit.getEdit({ includeIds: true });

	await expect(edit.executeEditCommand(command)).rejects.toThrow("A step failed");

	expect([edit.getEdit({ includeIds: true }), edit.canUndo]).toStrictEqual([before, false]);
	edit.dispose();
});

it.each<[string, (edit: Edit) => Promise<unknown>]>([
	["a command", edit => edit.updateClip(0, 1, { opacity: 0.5 })],
	[
		"a gesture",
		async edit => {
			const gesture = edit.beginTransaction();
			gesture.update(edit.getClipId(0, 1)!, { opacity: 0.5 });
			const { message } = await gesture.commit();
			throw new Error(message);
		}
	]
])("leaves the edit as it was when a plugin adds the alias, on another clip, to %s", async (_, change) => {
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	const edit = new Edit(edits([clip(0), clip(1)]));
	await edit.load();
	let updates: Partial<ResolvedClip> | null = { start: "alias://nope" } as unknown as Partial<ResolvedClip>;
	edit.use({
		name: "adder",
		setup: context => context.unstable_onTransaction({ append: () => (updates ? [{ id: edit.getClipId(0, 0)!, updates }] : []) })
	});
	const before = edit.getEdit({ includeIds: true });

	await expect(change(edit)).rejects.toThrow(UNKNOWN);
	expect([edit.getEdit({ includeIds: true }), edit.canUndo]).toStrictEqual([before, false]);

	updates = null;
	await edit.updateClip(0, 1, { opacity: 0.4 });
	expect(edit.getEdit().timeline.tracks[0]!.clips[1]!.opacity).toBe(0.4);
	edit.dispose();
	warn.mockRestore();
});

it("tells of a drag a plugin refuses, committed behind a change the edit refuses", async () => {
	const edit = new Edit(edits([clip(0), clip(1)]));
	await edit.load();
	edit.use({ name: "watcher", setup: context => context.unstable_onTransaction({ veto: ({ phase }) => (phase === "commit" ? "no" : undefined) }) });
	const sources: string[] = [];
	edit.events.on(EditEvent.EditChanged, ({ source }) => sources.push(source));

	const refused = edit.updateClip(0, 1, NOPE);
	const drag = edit.beginTransaction();
	drag.update(edit.getClipId(0, 0)!, { opacity: 0.4 });
	const committed = drag.commit();

	await expect(refused).rejects.toThrow(UNKNOWN);
	expect([(await committed).status, sources, edit.getEdit()]).toEqual(["noop", ["rollback:setUpdatedClip"], edits([clip(0), clip(1)])]);
	edit.dispose();
});

it("keeps a clip's merge fields when a plugin adds an update to it that can't be copied", async () => {
	const edit = new Edit({
		...edits([{ ...clip(0), opacity: "{{ OPACITY }}" }, clip(1)]),
		merge: [{ find: "OPACITY", replace: "0.5" }]
	});
	await edit.load();
	const updates = { scale: [new Proxy({ from: 1, to: 2 }, {})] } as unknown as Partial<ResolvedClip>;
	edit.use({
		name: "adder",
		setup: context => context.unstable_onTransaction({ append: () => [{ id: edit.getClipId(0, 0)!, updates }] })
	});

	await expect(edit.updateClip(0, 1, { opacity: 0.4 })).rejects.toThrow("could not be cloned");
	edit.removePlugin("adder");
	await edit.actions.run("merge.remove", { find: "OPACITY" });

	expect(edit.getEdit().timeline.tracks[0]!.clips.map(({ opacity }) => opacity)).toEqual([0.5, undefined]);
	edit.dispose();
});

describe("an edit loaded while a command waits on media", () => {
	const image = { asset: { type: "image", src: "https://example.com/a.png" }, start: 2, length: "auto" };
	const swap = { asset: { type: "image", src: "https://example.com/b.png" } } as Partial<ResolvedClip>;
	const veto = () => ({ veto: () => "no" });
	const add = (edit: Edit) => ({ append: () => [{ id: edit.getClipId(0, 0)!, updates: { opacity: 0.3 } }] });
	const addAndWait = (edit: Edit) => {
		const id = edit.getClipId(0, 2)!;
		return { append: () => [{ id, updates: swap }] };
	};
	const addTwo = (edit: Edit) => {
		const id = edit.getClipId(0, 1)!;
		return { append: () => [...addAndWait(edit).append(), { id, updates: { opacity: 0.3 } }] };
	};
	const FOUR = [0, 1, 2, 3].map(start => clip(start));
	const next = (clips: unknown[]): EditConfig => ({
		...edits(clips, { width: 720, height: 1280 }),
		merge: [{ find: "NEXT", replace: "1" }]
	});
	const change = (edit: Edit) => edit.updateClip(0, 2, swap);
	const nudge = (edit: Edit) => edit.updateClip(0, 0, { opacity: 0.4 });
	const drag = (edit: Edit) => {
		const gesture = edit.beginTransaction();
		gesture.update(edit.getClipId(0, 0)!, { opacity: 0.4 });
		return gesture.commit();
	};
	const undo = async (edit: Edit) => [await change(edit), await edit.undo()][1];
	const redo = async (edit: Edit) => [await change(edit), await edit.undo(), await edit.redo()][2];

	/** The last column is which of the lengths it measures is the one that waits */
	it.each<[string, (edit: Edit) => Promise<unknown>, ((edit: Edit) => object) | undefined, unknown[], number?]>([
		["it has no clip where the command's was", change, undefined, [clip(0)]],
		["it has one there", change, undefined, FOUR],
		["a plugin refuses each change", change, veto, FOUR],
		["a plugin adds to each change", change, add, FOUR],
		["a plugin's own update is what waits", nudge, addAndWait, FOUR],
		["the first of a plugin's own updates is what waits", nudge, addTwo, FOUR],
		["the undo of a change a plugin refuses is what waits", change, veto, FOUR, 2],
		["an undo is what waits", undo, undefined, FOUR, 2],
		["a redo is what waits", redo, undefined, FOUR, 3],
		["a plugin's own update to a drag is what waits", drag, addAndWait, FOUR]
	])("stays as it was loaded when %s", async (_, act, hooks, clips, waits = 1) => {
		// jsdom loads no images
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const edit = new Edit({ ...edits([clip(0), clip(1), image]), merge: [{ find: "OLD", replace: "1" }] });
		jest.spyOn(edit.assetLoader, "load").mockResolvedValue(null);
		await edit.load();
		if (hooks) edit.use({ name: "watcher", setup: context => context.unstable_onTransaction(hooks(edit)) });
		let measured = (): void => {};
		const measure = jest.spyOn(TimingManager.prototype, "measureAutoLength");
		for (let call = 1; call < waits; call += 1) measure.mockResolvedValueOnce(sec(3));
		measure.mockReturnValueOnce(
			new Promise(resolve => {
				measured = () => resolve(sec(3));
			})
		);
		const command = act(edit);
		await new Promise(resolve => {
			setTimeout(resolve);
		});
		await edit.loadEdit(next(clips));
		const state = () => [edit.getEdit({ includeIds: true }), edit.getTracks().flat(), edit.canUndo, edit.canRedo];
		const loaded = state();
		const heard: string[] = [];
		Object.values(EditEvent).forEach(name => edit.events.on(name, () => heard.push(name)));
		measured();

		expect(await command).toEqual({ status: "noop", message: "Another edit was loaded" });
		expect(state()).toStrictEqual(loaded);
		expect([heard, edit.getEdit().output.size]).toEqual([[], { width: 720, height: 1280 }]);
		edit.dispose();
		measure.mockRestore();
		warn.mockRestore();
	});

	it("hears nothing of a length measured for the edit before it", async () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const edit = new Edit(edits([clip(0), clip(1), { ...image, length: 1 }]));
		jest.spyOn(edit.assetLoader, "load").mockResolvedValue(null);
		await edit.load();
		let measured = (): void => {};
		const measure = jest.spyOn(TimingManager.prototype, "measureAutoLength").mockReturnValueOnce(
			new Promise(resolve => {
				measured = () => resolve(sec(3));
			})
		);
		await edit.updateClipTiming(0, 2, { length: "auto" });
		await edit.loadEdit(next(FOUR));
		const heard: string[] = [];
		Object.values(EditEvent).forEach(name => edit.events.on(name, () => heard.push(name)));
		measured();
		await new Promise(resolve => {
			setTimeout(resolve);
		});

		expect([heard, edit.getEdit()]).toEqual([[], next(FOUR)]);
		edit.dispose();
		measure.mockRestore();
		warn.mockRestore();
	});

	const sized = (src: string, length: unknown) => ({ asset: { type: "audio", src }, start: 2, length });
	const [A, B] = ["https://example.com/a.mp3", "https://example.com/b.mp3"] as const;
	const trimmed = { asset: { type: "audio", src: A, trim: 4 } as Asset };

	it.each<[string, (edit: Edit) => Promise<unknown>, unknown, number, number?]>([
		["the length a load gives it", edit => edit.loadEdit(edits([clip(0), clip(1), sized(A, 1)])), 1, 1],
		["the length it is given in the same edit", edit => edit.updateClipTiming(0, 2, { length: sec(1) }), 1, 1],
		["the length of the file it is given meanwhile", edit => edit.updateClip(0, 2, { asset: sized(B, 1).asset as Asset }), "auto", 5],
		[
			"the length that was measured, through a load that keeps it",
			edit => edit.loadEdit(edits([clip(0), clip(1, 0.5), sized(A, "auto")])),
			"auto",
			7
		],
		["the start it is given meanwhile", edit => edit.updateClipTiming(0, 2, { start: sec(4) }), "auto", 7, 4],
		["the rest of its file, when a load trims it", edit => edit.loadEdit(edits([clip(0), clip(1), { ...sized(A, "auto"), ...trimmed }])), "auto", 3],
		["the rest of its file, when it is trimmed", edit => edit.updateClip(0, 2, trimmed), "auto", 3],
		[
			"the rest of its file, when a gesture trims it",
			edit => {
				const gesture = edit.beginTransaction();
				gesture.update(edit.getClipId(0, 2)!, trimmed);
				return gesture.commit();
			},
			"auto",
			3
		]
	])("leaves a clip with %s, once its own length is measured", async (_, act, length, plays, start = 2) => {
		// jsdom loads no sounds
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const edit = new Edit(edits([clip(0), clip(1), sized(A, 1)]));
		jest.spyOn(edit.assetLoader, "load").mockResolvedValue(null);
		await edit.load();
		let measured = (): void => {};
		const probe = jest.spyOn(resolver, "probeMediaDuration").mockImplementation(src =>
			src === B
				? Promise.resolve(5)
				: new Promise(resolve => {
						measured = () => resolve(7);
					})
		);
		await edit.updateClipTiming(0, 2, { length: "auto" });
		await act(edit);
		measured();
		await new Promise(resolve => {
			setTimeout(resolve);
		});

		const player = edit.getPlayerClip(0, 2)!;
		expect(edit.getEdit().timeline.tracks[0]!.clips[2]).toMatchObject({ start, length });
		expect([player.getStart(), player.getLength(), edit.totalDuration]).toEqual([start, plays, start + plays]);
		edit.dispose();
		probe.mockRestore();
		warn.mockRestore();
	});

	it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])("stays as it was loaded %s microtasks after a change that a plugin refuses", async ticks => {
		const withFont = (config: EditConfig, src: string): EditConfig => ({ ...config, timeline: { ...config.timeline, fonts: [{ src }] } });
		const old = { ...edits([clip(0), clip(1)]), merge: [{ find: "OLD", replace: "1" }] };
		const loaded = withFont(next(FOUR), "https://example.com/next.ttf");
		const edit = new Edit(withFont(old, "https://example.com/old.ttf"));
		jest.spyOn(edit.assetLoader, "load").mockResolvedValue(null);
		await edit.load();
		edit.use({ name: "watcher", setup: context => context.unstable_onTransaction(veto()) });

		const refused = nudge(edit);
		await Array.from({ length: ticks }).reduce<Promise<void>>(waited => waited.then(() => {}), Promise.resolve());
		await edit.loadEdit(loaded);

		expect([(await refused).status, edit.getEdit(), edit.canUndo]).toEqual(["noop", loaded, false]);
		edit.dispose();
	});

	it.each(["undo", "redo"].flatMap(call => Array.from({ length: 12 }, (_, ticks) => ({ call: call as "undo" | "redo", ticks }))))(
		"takes $call as done or as overtaken, $ticks microtasks after it",
		async ({ call, ticks }) => {
			const edit = new Edit(edits(FOUR));
			await edit.load();
			await nudge(edit);
			if (call === "redo") await edit.undo();
			const heard: string[] = [];
			edit.events.on(EditEvent.EditUndo, () => heard.push("undo"));
			edit.events.on(EditEvent.EditRedo, () => heard.push("redo"));

			const called = edit[call]();
			await Array.from({ length: ticks }).reduce<Promise<void>>(waited => waited.then(() => {}), Promise.resolve());
			heard.push("load");
			await edit.loadEdit(next(FOUR));

			const done = (await called).status === "success";
			expect([heard, edit.canUndo, edit.canRedo, edit.getEdit()]).toEqual([done ? [call, "load"] : ["load"], false, false, next(FOUR)]);
			edit.dispose();
		}
	);

	it.each(["undo", "redo"] as const)("says nothing of the %s an edit is disposed under", async call => {
		const edit = new Edit(edits(FOUR));
		await edit.load();
		await nudge(edit);
		if (call === "redo") await edit.undo();
		const heard: string[] = [];
		[EditEvent.EditUndo, EditEvent.EditRedo, EditEvent.EditChanged].forEach(name => edit.events.on(name, () => heard.push(name)));

		const called = edit[call]();
		edit.dispose();

		expect([(await called).status, heard, edit.canUndo, edit.canRedo]).toEqual(["noop", [], false, false]);
	});

	const loads: [string, unknown[]][] = [
		["the same clips", FOUR],
		["other clips", [...FOUR, clip(4)]]
	];

	it.each(loads.flatMap(([name, clips]) => [1, 2].map(steps => ({ name, clips, steps }))))(
		"has all of its clips, with $name, when loaded just after a command of $steps",
		async ({ clips, steps }) => {
			const edit = new Edit(edits(FOUR));
			await edit.load();
			edit.use({ name: "adder", setup: context => context.unstable_onTransaction(add(edit)) });
			const remove = new DeleteClipCommand(0, 0);
			const deleted = edit.executeEditCommand(
				new CompositeCommand([remove, ...Array.from({ length: steps - 1 }, () => new DeleteClipCommand(0, 0))])
			);
			await edit.loadEdit(edits(clips));

			expect(await deleted).toEqual({ status: "noop", message: "Another edit was loaded" });
			expect([edit.getEdit(), edit.getTracks()[0]!.length, edit.canUndo]).toEqual([edits(clips), clips.length, false]);
			edit.dispose();
		}
	);

	it.each(loads)("takes no update of a plugin's for the edit before it, with %s", async (_, clips) => {
		const edit = new Edit(edits(FOUR));
		await edit.load();
		const ids = [0, 1].map(index => edit.getClipId(0, index)!);
		let loading: Promise<void> | undefined;
		edit.use({
			name: "adder",
			setup: context =>
				context.unstable_onTransaction({
					append: () => {
						// The load's own changes come here too
						if (loading) return [];
						queueMicrotask(() => {
							loading = edit.loadEdit(edits(clips));
						});
						return ids.map(id => ({ id, updates: { opacity: 0.3 } }));
					}
				})
		});

		expect(await edit.updateClip(0, 2, { opacity: 0.4 })).toEqual({ status: "noop", message: "Another edit was loaded" });
		await loading;
		expect(edit.getEdit()).toEqual(edits(clips));
		edit.dispose();
	});
});
