/**
 * @jest-environment jsdom
 */
import { MoveClipCommand } from "@core/commands/move-clip-command";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { sec } from "@core/timing/types";
import type { Clip, EditConfig } from "@schemas";
import * as pixi from "pixi.js";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

const clip = (start: unknown, more = {}): Clip =>
	({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 1, ...more }) as Clip;

let edit: Edit;
/** The clips of the first track */
let ids: string[];
let heard: unknown[];

const load = async (clips: Clip[]): Promise<void> => {
	edit = new Edit({
		timeline: { tracks: [{ clips }, { clips: [clip(0)] }] },
		output: { size: { width: 1280, height: 720 }, format: "mp4" }
	} as EditConfig);
	await edit.load();
	ids = [0, 1, 2].map(index => edit.getClipId(0, index)!);
	edit.selectClip(0, 1);
	edit.editorState.set({ heldTool: "acme:tool" });
	heard = [];
	edit.events.on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => heard.push([trackIndex, clipIndex]));
	edit.events.on(EditEvent.SelectionCleared, () => heard.push("cleared"));
	edit.events.on(EditEvent.EditChanged, () => heard.push("changed"));
};

beforeEach(() => load([clip(0), clip(1), clip(2)]));
afterEach(() => edit.dispose());

const selected = () => {
	const info = edit.getSelectedClipInfo();
	const at = info && edit.getClipPositionById(info.player.clipId!);
	const drawn = at && edit.getPlayerClip(at.trackIndex, at.clipIndex) === info.player;
	return { ids: edit.editorState.get().selection, at: at && [at.trackIndex, at.clipIndex], drawn };
};
const written = () => edit.getEdit({ includeIds: true });

it.each<[string, () => Promise<unknown>, [number, number]]>([
	["an earlier clip is deleted", () => edit.deleteClip(0, 0), [0, 0]],
	["an earlier clip is split", () => edit.splitClip(0, 0, 0.5), [0, 2]],
	["a track is added ahead of its own", () => edit.addTrack(0, { clips: [clip(0)] }), [1, 1]],
	[
		"a load takes out an earlier clip and gives every other a new player",
		() => {
			const next = written();
			next.timeline.tracks[0]!.clips.shift();
			return edit.loadEdit(next);
		},
		[0, 0]
	]
])("tells of the selected clip's new place as %s, and on undo", async (name, act, place) => {
	await act();
	const moved = [selected(), heard.splice(0)];
	if (!name.includes("load")) {
		await edit.undo();
		expect([selected(), heard]).toEqual([{ ids: [ids[1]], at: [0, 1], drawn: true }, [[0, 1], "changed"]]);
	}

	expect(moved).toEqual([{ ids: [ids[1]], at: place, drawn: true }, [place, "changed"]]);
	// It is the same clip, so a tool held for it stays
	expect(edit.editorState.get().heldTool).toBe("acme:tool");
});

it("keeps the selected clip where a load gives it a new player in the same place, with nothing to tell", async () => {
	const player = edit.getPlayerByClipId(ids[1]!);
	const next = written();
	next.timeline.tracks[0]!.clips.pop();
	await edit.loadEdit(next);

	expect(edit.getPlayerByClipId(ids[1]!)).not.toBe(player);
	expect([selected(), heard]).toEqual([{ ids: [ids[1]], at: [0, 1], drawn: true }, ["changed"]]);
});

it("says nothing of a selected clip that stays where it is", async () => {
	await edit.deleteClip(0, 2);
	await edit.updateClip(0, 1, { opacity: 0.5 });
	await edit.undo();

	expect([selected().at, heard]).toEqual([
		[0, 1],
		["changed", "changed", "changed"]
	]);
});

it.each<[string, () => unknown, number, number, unknown[], string | null]>([
	["to a new place", () => {}, 1, 2, [[0, 2], "changed"], "acme:tool"],
	["within its place", () => {}, 1, 1, ["changed"], "acme:tool"],
	["within its place, out of a selection it leads", () => edit.selectClips([ids[0]!, ids[1]!]), 1, 1, [[0, 1], "changed"], "acme:tool"],
	["that wasn't selected", () => {}, 2, 2, [[0, 2], "changed"], null]
])("selects a clip that is moved itself %s, and tells of it where that is news", async (_, select, index, to, told, tool) => {
	select();
	edit.editorState.set({ heldTool: "acme:tool" });
	heard = [];
	await edit.executeEditCommand(new MoveClipCommand(0, index, 0, sec(to === index ? index + 0.5 : 5)));

	expect([selected(), heard, edit.editorState.get().heldTool]).toEqual([{ ids: [ids[index]], at: [0, to], drawn: true }, told, tool]);
});

it.each<[string, () => Promise<unknown>]>([
	["its track is deleted", () => edit.deleteTrack(0)],
	[
		"its track is deleted with a clip on another selected before it",
		() => {
			edit.selectClips([edit.getClipId(1, 0)!, ids[1]!]);
			heard = [];
			return edit.deleteTrack(0);
		}
	],
	[
		"a load leaves it out",
		() => {
			const next = written();
			next.timeline.tracks[0]!.clips.splice(1, 1);
			return edit.loadEdit(next);
		}
	],
	["a load brings clips of its own", () => edit.loadEdit({ ...edit.getEdit(), timeline: { tracks: [{ clips: [clip(0), clip(1)] }] } } as EditConfig)]
])("clears the selection when %s, and undo selects nothing", async (name, act) => {
	await act();
	const cleared = [selected(), heard.splice(0)];
	if (!name.includes("load")) await edit.undo();

	expect(cleared).toEqual([{ ids: [], at: null, drawn: null }, ["cleared", "changed"]]);
	expect(selected().ids).toEqual([]);
});

it("drops a clip that goes from several selected, and keeps the one that leads", async () => {
	edit.selectClips([ids[0]!, ids[1]!]);
	heard = [];
	await edit.deleteClip(0, 0);

	expect([selected(), heard]).toEqual([{ ids: [ids[1]], at: [0, 0], drawn: true }, [[0, 0], "changed"]]);
});

describe("a refused change leaves the selection as it was", () => {
	const veto = () => edit.use({ name: "acme", setup: context => context.unstable_onTransaction({ veto: () => "Kept by Acme" }) });
	const remove = () => edit.actions.run("clip.delete", { clipId: ids[1] });
	const error = { error: "It has no picture", assetType: "shape" };
	const attempt = async (change: () => Promise<unknown>): Promise<void> => {
		// No clip that loads in jsdom records an error of its own
		(edit as unknown as { clipErrors: Map<string, unknown> }).clipErrors.set("0-1", error);
		await change().catch(() => {});
	};
	const same = () => ({ selected: { ids: [ids[1]], at: [0, 1], drawn: true }, error, heldTool: "acme:tool", undo: false });
	const now = () => ({
		selected: selected(),
		error: edit.getClipError(0, 1),
		heldTool: edit.editorState.get().heldTool,
		undo: edit.canUndo
	});

	it.each<[string, () => unknown]>([
		["", () => {}],
		[" while a plugin watches", () => edit.use({ name: "acme", setup: context => context.unstable_onTransaction({}) })]
	])("when its going would close an alias circle%s", async (_, install) => {
		edit.dispose();
		// `one` plays as long as `last`, which would follow it
		await load([clip(0, { alias: "one", length: "alias://last" }), clip(1), clip("auto", { alias: "last" })]);
		install();
		const states: unknown[] = [];
		edit.editorState.on(({ selection }) => states.push(selection));
		await expect(edit.deleteClipById(ids[1]!)).rejects.toThrow("Circular alias");
		await attempt(remove);

		expect([now(), heard, states]).toEqual([same(), [], []]);
	});

	it("when a refused move of another clip selects that one on its way back", async () => {
		edit.dispose();
		await load([clip(0, { alias: "one", length: "alias://last" }), clip(1), clip("auto", { alias: "last" })]);
		edit.selectClips([ids[1]!, ids[0]!]);
		edit.editorState.set({ heldTool: "acme:tool" });
		await expect(edit.actions.run("clip.place", { clipId: ids[1], start: 8 })).rejects.toThrow("Circular alias");
		const both = { ...selected(), heldTool: edit.editorState.get().heldTool };
		heard = [];
		edit.clearSelection();
		await expect(edit.actions.run("clip.place", { clipId: ids[1], start: 8 })).rejects.toThrow("Circular alias");

		expect(both).toEqual({ ids: [ids[1], ids[0]], at: [0, 0], drawn: true, heldTool: "acme:tool" });
		expect([selected().ids, heard[heard.length - 1]]).toEqual([[], "cleared"]);
	});

	it.each<[string, () => unknown, () => Promise<unknown>]>([
		["a plugin refuses its delete", veto, remove],
		["a plugin refuses its track's delete", veto, () => edit.deleteTrack(0)],
		["a plugin refuses its move", veto, () => edit.moveClipById(ids[1]!, 0, sec(8))],
		["a plugin refuses another clip's move", veto, () => edit.moveClipById(ids[0]!, 0, sec(8))],
		[
			"an action that stands in for ours refuses its delete",
			() =>
				edit.use({
					name: "acme",
					setup: ({ unstable_actions: actions }) => actions.wrap("clip.delete", action => ({ ...action, can: () => "Kept by Acme" }))
				}),
			remove
		]
	])("when %s", async (_, install, change) => {
		install();
		const states: unknown[] = [];
		edit.editorState.on(({ selection, heldTool }) => states.push([selection, heldTool]));
		await attempt(change);

		expect([now(), heard, states]).toEqual([same(), [], []]);
	});

	it("and a tool picked while it ran as it is", async () => {
		edit.use({ name: "acme", setup: context => context.unstable_onTransaction({}) });
		const refused = edit.updateClip(0, 0, { start: "alias://nope" } as object);
		edit.editorState.set({ heldTool: "acme:other" });

		await expect(refused).rejects.toThrow("not found");
		expect([selected().ids, edit.editorState.get().heldTool]).toEqual([[ids[1]], "acme:other"]);
	});
});
