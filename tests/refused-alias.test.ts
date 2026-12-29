/**
 * @jest-environment jsdom
 */
import { AddClipCommand } from "@core/commands/add-clip-command";
import { AttachLumaCommand } from "@core/commands/attach-luma-command";
import { CompositeCommand } from "@core/commands/composite-command";
import { DetachLumaCommand } from "@core/commands/detach-luma-command";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { Clip, EditConfig, ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

import lumaOf from "./helpers/luma-of";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

const clip = (start: unknown, length: unknown = 1, alias?: string): ResolvedClip =>
	({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length, ...(alias && { alias }) }) as ResolvedClip;
const edits = (clips: unknown[], size = { width: 1280, height: 720 }): EditConfig =>
	({ timeline: { tracks: [{ clips }] }, output: { size, format: "mp4" } }) as EditConfig;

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

describe("an edit loaded while a command waits on media", () => {
	const FOUR = [0, 1, 2, 3].map(start => clip(start));
	const next = (clips: unknown[]): EditConfig => ({
		...edits(clips, { width: 720, height: 1280 }),
		merge: [{ find: "NEXT", replace: "1" }]
	});
	const nudge = (edit: Edit) => edit.updateClip(0, 0, { opacity: 0.4 });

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
});
