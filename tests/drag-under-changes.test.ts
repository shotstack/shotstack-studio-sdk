/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { TransactionHooks } from "@core/transactions";
import { TransformFields } from "@core/ui/composites/TransformFields";
import { sec } from "@core/timing/types";
import { TimingManager } from "@core/timing-manager";
import type { Clip, EditConfig } from "@schemas";
import * as pixi from "pixi.js";

import contextOf from "./helpers/plugin-context";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

type Given = Partial<Omit<Clip, "start" | "length">> & { start?: unknown; length?: unknown };
const clip = (start: unknown, more: Given = {}): Clip =>
	({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 1, ...more }) as Clip;
const image = (more: Given = {}): Clip => clip(0, { asset: { type: "image", src: "https://example.com/a.jpg", prompt: "a hat" }, ...more });
const matte = (start: number, length = 1): Clip => clip(start, { asset: { type: "luma", src: "https://example.com/m.jpg" }, length });
const config = (...tracks: Clip[][]): EditConfig =>
	({ timeline: { tracks: tracks.map(clips => ({ clips })) }, output: { size: { width: 1280, height: 720 }, format: "mp4" } }) as EditConfig;

let edit: Edit;

const load = async (...tracks: Clip[][]): Promise<void> => {
	edit = new Edit(config(...tracks));
	jest.spyOn(edit.assetLoader, "load").mockResolvedValue(null);
	await edit.load();
};
const id = (index: number, track = 0): string => edit.getClipId(track, index)!;
const clips = (track = 0): Clip[] => edit.getEdit().timeline.tracks[track]!.clips;
const watch = (hooks: TransactionHooks): void => {
	edit.use({ name: "lock", setup: context => context.unstable_onTransaction(hooks) });
};
const settled = (): Promise<void> =>
	new Promise(resolve => {
		setTimeout(resolve);
	});
/** Steps while it can, and gives the clips after each step */
const walk = async (can: () => boolean, step: () => unknown, seen: Clip[][] = []): Promise<Clip[][]> => {
	if (!can()) return seen;
	await step();
	return walk(can, step, [...seen, clips()]);
};
const undoAll = (): Promise<Clip[][]> =>
	walk(
		() => edit.canUndo,
		() => edit.undo()
	);
const redoAll = (): Promise<Clip[][]> =>
	walk(
		() => edit.canRedo,
		() => edit.redo()
	);
/** Where each clip plays, and how long the edit is */
const timing = (of: Edit = edit) => [of.getTracks().map(track => track.map(player => [player.getStart(), player.getLength()])), of.totalDuration];
/** The same for the edit's JSON, loaded again */
const reloaded = async () => {
	const again = new Edit(edit.getEdit());
	jest.spyOn(again.assetLoader, "load").mockResolvedValue(null);
	await again.load();
	const seen = timing(again);
	again.dispose();
	return seen;
};
const dragged = (updates: Given, index = 0): ReturnType<Edit["beginTransaction"]> => {
	const gesture = edit.beginTransaction();
	gesture.update(id(index), updates as never);
	return gesture;
};
/** Holds the next "auto" length until the returned call */
const slowMedia = (): (() => Promise<void>) => {
	let measured = (): void => {};
	jest.spyOn(TimingManager.prototype, "measureAutoLength").mockReturnValueOnce(
		new Promise(resolve => {
			measured = () => resolve(sec(3));
		})
	);
	return async () => {
		measured();
		await settled();
	};
};

beforeEach(() => {
	jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
});

describe("a change made under a drag", () => {
	const START = image({ opacity: 0.5, offset: { x: 0.1, y: 0.1 } });
	const generated = { type: "image", src: "https://example.com/new.jpg", prompt: "a hat" } as Clip["asset"];

	it.each<[string, () => unknown, Given]>([
		[
			"a nudge",
			() => edit.actions.run("clip.move", { clipId: id(0), x: 64, y: 0 }),
			{ offset: { x: expect.closeTo(0.15), y: expect.closeTo(0.1) } as never }
		],
		["an update of another property", () => edit.updateClip(0, 0, { scale: 2 }), { scale: 2 }],
		["an update of the property that is dragged", () => edit.updateClip(0, 0, { opacity: 0.2 }), { opacity: 0.2 }],
		["a new source", () => edit.updateClip(0, 0, { asset: generated }), { asset: generated }],
		["an end trim", () => edit.trimClipToPlayhead(0, 0, "end", 0.5), { length: 0.5 }],
		["a start trim", () => edit.trimClipToPlayhead(0, 0, "start", 0.5), { start: 0.5, length: 0.5 }]
	])("keeps the preview apart from %s, in each undo step too", async (_, act, change) => {
		await load([START, clip(5)]);
		const changed = { ...START, ...change } as Clip;
		const drag = edit.beginTransaction();
		drag.update(id(0), { opacity: 0.7 });
		await act();
		expect(clips()[0]).toEqual({ ...changed, opacity: 0.7 });

		drag.update(id(0), { opacity: 0.9 });
		await drag.commit();
		const moved = { ...changed, opacity: 0.9 };
		expect(clips()[0]).toEqual(moved);
		expect((await undoAll()).map(([first]) => first)).toEqual([changed, START]);
		expect((await redoAll()).map(([first]) => first)).toEqual([changed, moved]);
	});

	it.each<[string, () => unknown]>([
		["a start trim", () => edit.trimClipToPlayhead(0, 0, "start", 1)],
		["an end trim", () => edit.trimClipToPlayhead(0, 0, "end", 1)],
		["a move to another track and time", () => edit.moveClipWithMatte(0, 0, { kind: "place", start: 12, trackIndex: 1 })]
	])("does the same to a clip and its matte with their timing dragged as without: %s", async (_, act) => {
		const run = async (dragging: boolean): Promise<EditConfig[]> => {
			await load([clip(0, { length: 4 }), matte(0, 4)], [clip(9)]);
			const drag = edit.beginTransaction();
			if (dragging) [id(0), id(1)].forEach(clipId => drag.update(clipId, { start: sec(2), length: sec(7) }));
			await act();
			await edit.undo();
			await edit.redo();
			drag.cancel();
			const redone = edit.getEdit();
			await edit.undo();
			const undone = edit.getEdit();
			edit.dispose();
			return [redone, undone];
		};

		const [redone, undone] = await run(true);
		expect(undone).toEqual(config([clip(0, { length: 4 }), matte(0, 4)], [clip(9)]));
		expect(redone).not.toEqual(undone);
		expect([redone, undone]).toEqual(await run(false));
	});

	it("takes a clip away as it was, with its matte", async () => {
		await load([image({ opacity: 0.5 }), matte(0), clip(1)]);
		const drag = edit.beginTransaction();
		drag.update(id(0), { opacity: 0.7 });
		await edit.deleteClipById(id(0));
		expect(clips()).toEqual([clip(1)]);
		await drag.commit();
		await edit.undo();

		expect(clips()).toEqual([image({ opacity: 0.5 }), matte(0), clip(1)]);
	});

	it.each(["undo", "redo"] as const)("keeps the preview apart from what %s writes", async step => {
		await load([clip(0, { opacity: 0.3 })]);
		await edit.updateClip(0, 0, { opacity: 0.5, scale: 2 });
		if (step === "redo") await edit.undo();
		const drag = edit.beginTransaction();
		drag.update(id(0), { opacity: 0.7 });
		await edit[step]();
		const after = step === "undo" ? clip(0, { opacity: 0.3 }) : clip(0, { opacity: 0.5, scale: 2 });
		expect(clips()).toEqual([{ ...after, opacity: 0.7 }]);
		drag.cancel();

		expect(clips()).toEqual([after]);
	});

	it("keeps the preview through the undo of a change to its clip and another", async () => {
		const start = [clip(0, { opacity: 0.5 }), clip(1)];
		await load(start);
		const both = edit.beginTransaction();
		[id(0), id(1)].forEach(clipId => both.update(clipId, { opacity: 0.2 }));
		await both.commit();
		const drag = edit.beginTransaction();
		drag.update(id(0), { scale: 2 });
		await edit.undo();
		expect(clips()).toEqual([{ ...start[0], scale: 2 }, start[1]]);
		drag.cancel();

		expect(clips()).toEqual(start);
	});

	it.each([
		["as it was when the drag began", 0.1],
		["as the field shows it", 0.3]
	])("keeps a field that is bound under the drag, as the drag writes the rest of its group with the value %s", async (_, x) => {
		await load([clip(0, { offset: { x: 0.1, y: 0.1 } })]);
		const drag = edit.beginTransaction();
		drag.update(id(0), { offset: { x: 0.1, y: 0.4 } });
		await edit.actions.run("merge.bind", { clipId: id(0), path: "offset.x", find: "F", replace: "0.3" });
		drag.update(id(0), { offset: { x, y: 0.5 } });
		expect(clips()[0]!.offset).toEqual({ x: "{{ F }}", y: 0.5 });
		await drag.commit();

		expect(clips()).toEqual([clip(0, { offset: { x: "{{ F }}" as never, y: 0.5 } })]);
	});

	it("commits a released drag over what was asked for before it, and a drag opened since stays on top", async () => {
		const start = clip(0, { opacity: 0.5 });
		await load([start]);
		const release = slowMedia();
		edit.updateClip(0, 0, { length: "auto" } as never);
		edit.updateClip(0, 0, { fit: "contain", opacity: 0.2 });
		const released = edit.beginTransaction();
		released.update(id(0), { opacity: 0.9 });
		released.commit();
		const open = edit.beginTransaction();
		open.update(id(0), { scale: 2 });
		await release();

		const auto = { ...start, length: "auto" } as Clip;
		const updated = { ...auto, fit: "contain", opacity: 0.2 };
		expect(clips()).toEqual([{ ...updated, opacity: 0.9, scale: 2 }]);
		await open.commit();
		expect(await undoAll()).toEqual([[{ ...updated, opacity: 0.9 }], [updated], [auto], [start]]);
	});
});

describe("two drags open on one clip, with a change under both", () => {
	const START = clip(0, { opacity: 0.5, offset: { x: 0.1, y: 0.1 } });
	const drags: [string, Given, Given][] = [
		["in one group", { offset: { x: 0.4, y: 0.1 } }, { offset: { x: 0.4, y: 0.8 } }],
		[
			"in one group the clip has only from the first",
			{ transform: { rotate: { angle: 5 } } },
			{ transform: { rotate: { angle: 5 }, skew: { x: 1 } } }
		],
		["in different groups", { offset: { x: 0.4, y: 0.1 } }, { opacity: 0.9 }]
	];
	/** The second drag's own part, without what it shows of the first */
	const own: Record<string, Given> = {
		"in one group": { offset: { x: 0.1, y: 0.8 } },
		"in one group the clip has only from the first": { transform: { skew: { x: 1 } } },
		"in different groups": { opacity: 0.9 }
	};
	const open = async (first: Given, second: Given): Promise<ReturnType<Edit["beginTransaction"]>[]> => {
		await load([START]);
		return [first, second].map(updates => {
			const drag = edit.beginTransaction();
			drag.update(id(0), updates as never);
			return drag;
		});
	};

	const inEitherOrder = drags.flatMap(([name, first, second]) => [true, false].map(older => ({ name, first, second, older })));

	it.each(inEitherOrder)("$name: each is cancelled on its own, the older first: $older", async ({ name, first, second, older }) => {
		const [one, two] = await open(first, second);
		await edit.updateClip(0, 0, { scale: 2 });
		const scaled = { ...START, scale: 2 };
		expect(clips()).toEqual([{ ...scaled, ...first, ...second }]);
		(older ? one! : two!).cancel();
		expect(clips()).toEqual([{ ...scaled, ...(older ? own[name] : first) }]);
		(older ? two! : one!).cancel();
		expect(clips()).toEqual([scaled]);
		expect(await undoAll()).toEqual([[START]]);
	});

	it.each(inEitherOrder)("$name: each commits what it wrote, the older first: $older", async ({ name, first, second, older }) => {
		const [one, two] = await open(first, second);
		await edit.updateClip(0, 0, { scale: 2 });
		const scaled = { ...START, scale: 2 };
		const all = { ...scaled, ...first, ...second };
		await (older ? one! : two!).commit();
		expect(clips()).toEqual([all]);
		await (older ? two! : one!).commit();
		expect(clips()).toEqual([all]);
		expect(await undoAll()).toEqual([[{ ...scaled, ...(older ? first : own[name]) }], [scaled], [START]]);
	});
});

describe("a change that waits for media under a drag", () => {
	const START = clip(0, { opacity: 0.5 });
	const CHANGED = clip(0, { opacity: 0.5, length: "auto", scale: 2 });
	const change = () => edit.updateClip(0, 0, { length: "auto", scale: 2 } as never);

	it.each<[string, (drag: ReturnType<Edit["beginTransaction"]>) => unknown, Clip[]]>([
		["cancelled", drag => drag.cancel(), [CHANGED]],
		["committed", drag => drag.commit(), [{ ...CHANGED, opacity: 0.9 }, CHANGED]]
	])("lands as it was asked for, with the drag %s during the wait", async (_, end, states) => {
		await load([START]);
		const release = slowMedia();
		const drag = edit.beginTransaction();
		drag.update(id(0), { opacity: 0.7 });
		const changed = change();
		drag.update(id(0), { opacity: 0.9 });
		expect(clips()).toEqual([{ ...CHANGED, opacity: 0.9 }]);
		const ended = end(drag);
		await release();
		await Promise.all([changed, ended]);

		expect(edit.getTracks()[0]![0]!.getLength()).toBe(3);
		expect([clips(), ...(await undoAll())]).toEqual([...states, START].map(state => [state]));
	});
});

describe("a change that is refused under a drag", () => {
	const START = clip(0, { opacity: 0.5 });

	it.each<[string, TransactionHooks | null, Given]>([
		["by the edit", null, { start: "alias://nope", scale: 3 }],
		["by a plugin", { veto: ({ clips: changed }) => (changed.some(({ after }) => after?.clip.scale === 3) ? "No" : undefined) }, { scale: 3 }],
		[
			"by a plugin that guards the property that is dragged",
			{ veto: ({ phase, clips: changed }) => (phase === "commit" && changed.some(({ after }) => after?.clip.opacity === 0.2) ? "No" : undefined) },
			{ opacity: 0.2 }
		],
		[
			"by a plugin that throws",
			{
				append: ({ clips: changed }) => {
					if (changed.some(({ after }) => after?.clip.scale === 3)) throw new Error("No");
				}
			},
			{ scale: 3 }
		]
	])("leaves the preview, and the drag ends as one undo step: %s", async (_, hooks, updates) => {
		await load([START, clip(1)]);
		if (hooks) watch(hooks);
		const drag = edit.beginTransaction();
		drag.update(id(0), { opacity: 0.7 });
		const status = await edit.updateClip(0, 0, updates as never).then(
			result => result.status,
			() => "threw"
		);
		expect(status).not.toBe("success");
		expect(clips()).toEqual([{ ...START, opacity: 0.7 }, clip(1)]);

		drag.update(id(0), { opacity: 0.9 });
		await drag.commit();
		expect(clips()).toEqual([{ ...START, opacity: 0.9 }, clip(1)]);
		expect(await undoAll()).toEqual([[START, clip(1)]]);
	});

	it("keeps the preview out of what a plugin adds to a change", async () => {
		await load([START, clip(1)]);
		const first = id(0);
		watch({
			append: ({ clips: changed }) => (changed.some(({ after }) => after?.clip.fit === "contain") ? [{ id: first, updates: { scale: 2 } }] : [])
		});
		const drag = edit.beginTransaction();
		// No clip can keep this, but only the drag's own commit answers for it
		drag.update(first, { fit: "sideways" as never });
		expect((await edit.updateClip(0, 1, { fit: "contain" })).status).toBe("success");
		drag.cancel();

		expect(clips()).toEqual([{ ...START, scale: 2 }, clip(1, { fit: "contain" })]);
		await edit.undo();
		expect(clips()).toEqual([START, clip(1)]);
	});
});

describe("a drag that ends", () => {
	const drag = (): ReturnType<Edit["beginTransaction"]> => {
		const gesture = edit.beginTransaction();
		gesture.update(id(0), { opacity: 0.7 });
		return gesture;
	};
	it("writes its clip no more than it was dragged, with no other open", async () => {
		await load([clip(0), clip(1)]);
		const gesture = drag();
		const written = jest.spyOn(edit.getDocument()!, "replaceClipProperties");
		expect((await gesture.commit()).status).toBe("success");

		expect(written).not.toHaveBeenCalled();
	});

	it.each<[string, () => unknown]>([
		["cancelled", () => drag().cancel()],
		["committed", () => drag().commit()],
		[
			"refused",
			async () => [watch({ veto: ({ phase }) => (phase === "commit" ? "No" : undefined) }), await drag().commit(), edit.removePlugin("lock")]
		],
		[
			"overtaken by a load that fails, which brings its edit back",
			async () => {
				const release = slowMedia();
				edit.updateClip(0, 1, { length: "auto" } as never);
				const committed = drag().commit();
				let fail = (): void => {};
				jest.spyOn(edit as unknown as { initializeFromDocument: () => Promise<void> }, "initializeFromDocument").mockReturnValueOnce(
					new Promise((_, reject) => {
						fail = () => reject(new Error("fails"));
					})
				);
				const loaded = edit.loadEdit(config([clip(0)]));
				await release();
				expect((await committed).status).toBe("noop");
				fail();
				await expect(loaded).rejects.toThrow("fails");
			}
		]
	])("costs the changes after it nothing: %s", async (_, end) => {
		await load([clip(0), clip(1)]);
		await end();
		const written = jest.spyOn(edit.getDocument()!, "replaceClipProperties");
		const resolved = jest.spyOn(edit, "resolve");
		await edit.updateClip(0, 0, { scale: 2 });
		const calls = [written, resolved].map(({ mock }) => mock.calls.length);
		edit.dispose();

		await load([clip(0), clip(1)]);
		const none = [jest.spyOn(edit.getDocument()!, "replaceClipProperties"), jest.spyOn(edit, "resolve")];
		await edit.updateClip(0, 0, { scale: 2 });
		expect(calls).toEqual(none.map(({ mock }) => mock.calls.length));
	});
});

describe("what a host hears", () => {
	const changes: [string, () => Promise<unknown>][] = [
		["updateClip", () => edit.updateClip(0, 0, { scale: 2 })],
		["clip.timing", async () => edit.actions.run("clip.timing", { clipId: id(0), length: 2 })],
		["addClip", () => edit.addClip(0, clip(5))],
		["deleteClip", () => edit.deleteClip(0, 1)],
		["a start trim", () => edit.trimClipToPlayhead(0, 0, "start", 0.5)],
		["undo", () => edit.undo()]
	];
	it.each(changes)("is the same with a drag open as with none: %s", async (_, act) => {
		const heard = async (dragging: boolean): Promise<string[]> => {
			await load([clip(0), clip(1), clip(2)]);
			await edit.updateClip(0, 0, { opacity: 0.4 });
			const drag = edit.beginTransaction();
			if (dragging) drag.update(id(2), { opacity: 0.7 });
			const names: string[] = [];
			[EditEvent.EditChanged, EditEvent.EditUndo, EditEvent.ClipAdded, EditEvent.ClipDeleted, EditEvent.ClipUpdated].forEach(name =>
				edit.events.on(name, () => names.push(name))
			);
			await act();
			if (dragging) edit.dispose();
			return names;
		};
		const during = await heard(true);

		expect(during).not.toEqual([]);
		expect(during).toEqual(await heard(false));
	});

	it.each<[string, (drags: ReturnType<Edit["beginTransaction"]>[]) => unknown, unknown[]]>([
		["the drag itself is committed", ([, last]) => last!.commit(), [5, 7]],
		["the other is cancelled", ([first]) => first!.cancel(), ["alias://b", 7]]
	])("tells of a preview that goes for closing a circle with what another drag previews over, as %s", async (_, end, left) => {
		await load([clip("alias://b", { alias: "a" } as Given), clip(7, { alias: "b" } as Given)]);
		const drags = [dragged({ start: 5 }), dragged({ start: "alias://a" }, 1)];
		const heard: unknown[] = [];
		edit.events.on(EditEvent.EditChanged, ({ source }) => heard.push([source, clips().map(({ start }) => start)]));
		await end(drags);

		expect(heard).toEqual([["rollback:setUpdatedClip", left]]);
	});

	it.each([0.2, 0.7])("is nothing of a drag cancelled once another edit has the same clip, with opacity %s", async opacity => {
		await load([clip(0, { opacity: 0.5 })]);
		const drag = edit.beginTransaction();
		drag.update(id(0), { opacity: 0.7 });
		const next = config([clip(0, { opacity })]);
		await edit.loadEdit(next);
		drag.cancel();

		expect(edit.getEdit()).toEqual(next);
	});
});

describe('an "auto" length measured under a drag of the start', () => {
	const generated = { type: "image", src: "https://example.com/new.jpg", prompt: "a hat" } as Clip["asset"];
	it.each<[string, () => unknown, Given]>([
		["a new source", () => edit.updateClip(0, 0, { asset: generated }), { length: "auto" }],
		["a length set to it", () => edit.updateClipTiming(0, 0, { length: "auto" }), { length: 1 }],
		["the undo of a new source", async () => [await edit.updateClip(0, 0, { asset: generated }), await edit.undo()], { length: "auto" }],
		[
			"a generation that lands",
			() => {
				edit.registerAssetGenerator(async () => ({ url: "https://example.com/hat.jpg" }));
				return edit.generateClip(id(0));
			},
			{ length: "auto" }
		]
	])("plays where a fresh load has it: %s", async (_, act, given) => {
		await load([image(given)]);
		const drag = dragged({ start: 5 });
		await act();
		await settled();
		const during = [timing(), await reloaded()];
		await drag.commit();

		expect(during[0]).toEqual(during[1]);
		expect(timing()).toEqual([[[[5, 3]]], 8]);
		expect(timing()).toEqual(await reloaded());
	});

	it.each(["cancel", "commit"] as const)("is there for a drag of the length to end over: %s", async end => {
		await load([image({ length: "auto" }), clip("auto")]);
		const drag = dragged({ length: 5 });
		await edit.updateClip(0, 0, { asset: generated });
		await settled();
		expect(timing()).toEqual(await reloaded());
		await drag[end]();
		await settled();
		expect(timing()).toEqual(await reloaded());
		if (end === "commit") await edit.undo();
		await settled();

		expect(timing()).toEqual([
			[
				[
					[0, 3],
					[3, 1]
				]
			],
			4
		]);
	});
});

describe("a drag that a listener reaches as a change is made under it", () => {
	const START = clip(0, { opacity: 0.5 });
	const CHANGED = { ...START, scale: 2 };
	const during = async (act: (drag: ReturnType<Edit["beginTransaction"]>) => unknown): Promise<ReturnType<Edit["beginTransaction"]>> => {
		await load([START]);
		const drag = dragged({ opacity: 0.7 });
		const stop = edit.events.on(EditEvent.ClipUpdated, () => {
			stop();
			act(drag);
		});
		await edit.updateClip(0, 0, { scale: 2 });
		await settled();
		return drag;
	};

	it.each<Given>([{ opacity: 0.9 }, { offset: { x: 0.2, y: 0.2 } }])(
		"shows what it's updated with, and leaves none of it once cancelled: %j",
		async updates => {
			const drag = await during(({ update }) => update(id(0), updates as never));
			expect(clips()).toEqual([{ ...CHANGED, opacity: 0.7, ...updates }]);
			drag.cancel();

			expect(clips()).toEqual([CHANGED]);
			expect(await undoAll()).toEqual([[START]]);
		}
	);

	it.each<[string, (drag: ReturnType<Edit["beginTransaction"]>) => unknown, Clip[]]>([
		["committed", ({ commit }) => commit(), [{ ...CHANGED, opacity: 0.7 }, CHANGED, START]],
		["updated and committed", ({ update, commit }) => [update(id(0), { opacity: 0.9 }), commit()], [{ ...CHANGED, opacity: 0.9 }, CHANGED, START]],
		["cancelled", ({ cancel }) => cancel(), [CHANGED, START]],
		["updated and cancelled", ({ update, cancel }) => [update(id(0), { opacity: 0.9 }), cancel()], [CHANGED, START]]
	])("ends there as it does anywhere else: %s", async (_, act, states) => {
		await during(act);

		expect([clips(), ...(await undoAll())]).toEqual(states.map(state => [state]));
	});

	it("can begin there", async () => {
		await load([START]);
		let drag!: ReturnType<Edit["beginTransaction"]>;
		const stop = edit.events.on(EditEvent.ClipUpdated, () => {
			stop();
			drag = dragged({ opacity: 0.9 });
		});
		const other = dragged({ fit: "contain" });
		await edit.updateClip(0, 0, { scale: 2 });
		expect(clips()).toEqual([{ ...CHANGED, fit: "contain", opacity: 0.9 }]);
		drag.cancel();
		other.cancel();

		expect(clips()).toEqual([CHANGED]);
	});

	it("is a slider's, which its field ends as another clip is selected", async () => {
		await load([START, clip(1)], [clip(9)]);
		const host = document.createElement("div");
		const fields = new TransformFields(edit, contextOf(edit));
		fields.mount(host);
		fields.show(id(0));
		edit.events.on(EditEvent.ClipSelected, ({ trackIndex, clipIndex }) => fields.show(id(clipIndex, trackIndex)));
		const slider = host.querySelector<HTMLInputElement>('.ss-value-field:nth-child(3) input[type="range"]')!;
		slider.value = "150";
		slider.dispatchEvent(new Event("input", { bubbles: true }));
		expect(clips()[0]!.scale).toBe(1.5);

		await edit.moveClipById(id(1), 1, sec(3));
		await settled();
		expect(clips()).toEqual([{ ...START, scale: 1.5 }]);
		await edit.undo();
		expect(clips()).toEqual([START]);
		fields.dispose();
	});
});

describe("a drag that outlives a load", () => {
	const next = config([clip(0, { opacity: 0.2 })]);
	const outlived = async (): Promise<ReturnType<Edit["beginTransaction"]>> => {
		await load([clip(0, { opacity: 0.5 })]);
		const drag = dragged({ opacity: 0.7 });
		await edit.loadEdit(next);
		return drag;
	};

	it.each<[string, (drag: ReturnType<Edit["beginTransaction"]>) => unknown]>([
		["cancelled after one more step", drag => [drag.update(id(0), { opacity: 0.9 }), drag.cancel()]],
		["committed with none", drag => drag.commit()]
	])("changes nothing in the new edit: %s", async (_, end) => {
		const drag = await outlived();
		const steps = edit.canUndo;
		await end(drag);

		expect([edit.getEdit(), edit.canUndo]).toEqual([next, steps]);
	});

	it("answers that its edit has gone", async () => {
		expect(await (await outlived()).commit()).toEqual({ status: "noop", message: "Another edit was loaded" });
	});

	it("starts from the new edit with its next step", async () => {
		const drag = await outlived();
		drag.update(id(0), { opacity: 0.9 });
		await drag.commit();
		expect(clips()).toEqual([clip(0, { opacity: 0.9 })]);
		await edit.undo();

		expect(edit.getEdit()).toEqual(next);
	});
});

describe("a preview that the clips under it can't take", () => {
	it("refuses no change that is made beside it", async () => {
		await load([clip(0)]);
		const drag = dragged({ fit: "sideways" as never });
		expect((await edit.updateClip(0, 0, { scale: 2 })).status).toBe("success");
		drag.cancel();

		expect(clips()).toEqual([clip(0, { scale: 2 })]);
	});

	it("lets no field have a value that the clip can't take without it", async () => {
		await load([clip(0)]);
		await edit.actions.run("merge.bind", { clipId: id(0), path: "opacity", find: "F", replace: "0.5" });
		const asked = () => edit.actions.can("merge.set", { find: "F", replace: "solid" });
		const refusal = asked();
		dragged({ opacity: 0.7 });

		expect([refusal, asked()]).toEqual([expect.any(String), refusal]);
	});

	it.each<[string, (drag: ReturnType<Edit["beginTransaction"]>) => unknown]>([
		["cancelled", drag => drag.cancel()],
		["committed", drag => drag.commit()]
	])("goes as the clip it starts with is deleted: %s", async (_, end) => {
		await load([clip(2, { alias: "lead" } as Given), clip(5), clip(9)]);
		const drag = dragged({ start: "alias://lead" }, 1);
		expect(edit.getTracks()[0]![1]!.getStart()).toBe(2);
		await edit.deleteClip(0, 0);
		expect(clips()).toEqual([clip(5), clip(9)]);
		expect(timing()).toEqual(await reloaded());

		expect(drag.update(id(0), { opacity: 0.4 })).toBe(true);
		await end(drag);
		expect((await undoAll()).at(-1)).toEqual([clip(2, { alias: "lead" } as Given), clip(5), clip(9)]);
	});
});

describe("what a listener finds under a drag", () => {
	it.each<[string, () => unknown, number[]]>([
		["one that changes no length", () => edit.updateClip(0, 1, { scale: 2 }), []],
		["one that the drag still outlasts", () => edit.updateClip(0, 1, { length: 3 } as never), []],
		["one that makes the edit longer", () => edit.updateClip(0, 1, { length: 30 } as never), [31]]
	])("hears duration:changed as often as with none: %s", async (_, act, durations) => {
		await load([clip(0), clip(1)]);
		dragged({ length: 20 });
		const heard: number[] = [];
		edit.events.on(EditEvent.DurationChanged, ({ duration }) => heard.push(duration));
		await act();

		expect([heard, edit.totalDuration]).toEqual([durations, durations[0] ?? 20]);
	});

	it.each(["commit", "cancel"] as const)("has the preview of the one that stays open on edit:changed, as another ends: %s", async end => {
		await load([clip(0), clip(1)]);
		dragged({ opacity: 0.7 });
		const other = dragged({ opacity: 0.4 }, 1);
		const seen: unknown[] = [];
		edit.events.on(EditEvent.EditChanged, () => seen.push(clips().map(({ opacity }) => opacity)));
		await other[end]();

		expect(seen).toEqual(end === "commit" ? [[0.7, 0.4]] : []);
	});
});
