import { Edit } from "@core/edit-session";
import { getNestedValue } from "@core/shared/utils";
import { type Clip, EditSchema, type ResolvedClip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const image = { type: "image", src: "https://example.com/bo.jpg" };
let edit: Edit;

/** An edit with these fields and tracks. Gives the first clip's id. */
const open = async (fields: Record<string, string>, ...tracks: object[][]): Promise<string> => {
	edit = new Edit({
		timeline: { tracks: tracks.map(clips => ({ clips: clips.map(clip => ({ asset: image, start: 1, length: 3, ...clip }) as Clip) })) },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" },
		merge: Object.entries(fields).map(([find, replace]) => ({ find, replace }))
	});
	await edit.load();
	return edit.getClipId(0, 0)!;
};
/** What the export and the canvas hold at a path of a clip, counted through every track */
const both = (path: string, clipIndex = 0) =>
	[edit.getEdit(), edit.getResolvedEdit()].map(({ timeline }) =>
		getNestedValue(timeline.tracks.flatMap(({ clips }) => clips as Clip[])[clipIndex], path)
	);
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});
/** Starts a clip with the one named "main" */
const point = (trackIndex: number, clipIndex: number) => edit.updateClip(trackIndex, clipIndex, { start: "alias://main" } as object);
const nudge = async (clipId: string) => {
	await edit.actions.run("clip.move", { clipId, x: 5, y: 0 });
	await settle();
};

afterEach(() => edit.dispose());

describe.each([
	["a keyframe", { opacity: [{ from: "{{ FIELD }}", to: 1, start: 0, length: 1 }] }, "opacity.0.from", ["0.5", "0.2"], [0.5, 0.2]],
	[
		"a list",
		{ asset: { ...image, prompt: "Hi", options: { imageUrls: ["https://example.com/al.jpg", "{{ FIELD }}"] } } },
		"asset.options.imageUrls.1",
		["https://example.com/cy.jpg", "https://example.com/di.jpg"],
		["https://example.com/cy.jpg", "https://example.com/di.jpg"]
	]
])("a merge field in %s", (_, clip, path, [value, next], [shows, showsNext]) => {
	const set = (replace: string) => edit.actions.run("merge.set", { find: "FIELD", replace });
	let clipId: string;
	beforeEach(async () => {
		clipId = await open({ FIELD: value }, [clip]);
	});

	it("shows its value, and a new one, with an undo and a redo", async () => {
		const seen = [both(path)];
		await set(next);
		seen.push(both(path));
		await edit.undo();
		seen.push(both(path));
		await edit.redo();
		seen.push(both(path));

		expect(seen).toEqual([shows, showsNext, shows, showsNext].map(now => ["{{ FIELD }}", now]));
		expect(() => EditSchema.parse(edit.getEdit())).not.toThrow();
	});

	it("stays through a nudge, and follows its field after it", async () => {
		await nudge(clipId);
		const nudged = both(path);
		await set(next);

		expect([nudged, both(path)]).toEqual([
			["{{ FIELD }}", shows],
			["{{ FIELD }}", showsNext]
		]);
	});

	it("leaves the value it shows when it's removed, and comes back on undo", async () => {
		await edit.actions.run("merge.remove", { find: "FIELD" });
		const removed = both(path);
		await edit.undo();

		expect([removed, both(path)]).toEqual([
			[shows, shows],
			["{{ FIELD }}", shows]
		]);
	});
});

describe("a keyframe on a merge field, once a gesture has written over it", () => {
	const RAMP = { from: 0, to: 1, start: 0, length: 1 };
	const set = (find: string) => edit.actions.run("merge.set", { find, replace: "0.2" });
	const remove = (find: string) => edit.actions.run("merge.remove", { find });
	const write = async (opacity: unknown): Promise<void> => {
		const clipId = await open({ F: "0.5", G: "0.4" }, [{ opacity: [RAMP, { ...RAMP, from: "{{ F }}", start: 1 }], scale: "{{ G }}" }]);
		const gesture = edit.beginTransaction();
		gesture.update(clipId, { opacity } as Partial<ResolvedClip>);
		await gesture.commit();
	};

	it.each<[string, unknown, typeof set]>([
		["a new value, with its keyframe gone", [RAMP], set],
		["a new value, with every keyframe gone", 0.4, set],
		["its removal, with its keyframe gone", [RAMP], remove],
		["its removal, with every keyframe gone", 0.4, remove]
	])("stays as written through %s, and an undo", async (_name, opacity, act) => {
		await write(opacity);
		await act("F");
		const acted = both("opacity");
		await edit.undo();

		expect([acted, both("opacity")]).toEqual([
			[opacity, opacity],
			[opacity, opacity]
		]);
	});

	it("comes back on undo to follow its field", async () => {
		await write(0.4);
		await edit.undo();
		await set("F");

		expect(both("opacity.1.from")).toEqual(["{{ F }}", 0.2]);
	});

	it("refuses no value for a field, its own or another", async () => {
		await write(0.4);
		await Promise.all([set("F"), set("G")]);

		expect([edit.actions.can("merge.set", { find: "F", replace: "wide" }), edit.actions.can("merge.set", { find: "G", replace: "wide" })]).toEqual([
			undefined,
			expect.any(String)
		]);
		expect(both("scale")).toEqual(["{{ G }}", 0.2]);
	});
});

describe.each([
	["loaded with the edit", "{{ AL }}", async () => {}],
	[
		"set later and refreshed",
		"other",
		async (clipId: string) => {
			await edit.actions.run("clip.set", { clipId, path: "alias", value: "{{ AL }}" });
			edit.refreshMergeFields();
		}
	]
])("an alias held by a merge field, %s", (_, alias, hold) => {
	let clipId: string;
	const live = (value: string) => edit.updateMergeFieldValueLive("AL", value);
	const refuse = () => edit.use({ name: "acme-lock", setup: context => context.unstable_onTransaction({ veto: () => "Locked" }) });
	const drag = (updates: object) => {
		const transaction = edit.beginTransaction();
		transaction.update(clipId, updates);
		return transaction;
	};
	/** The clip's alias, the start that points at it, and whether the edit still takes a change */
	const state = async () => {
		const start = both("start", 2);
		await edit.updateClip(0, 0, { start: 7 });
		const followed = both("start", 2);
		await edit.undo();
		return [both("alias"), start, followed, both("start", 2)];
	};
	const follows = [
		["{{ AL }}", "main"],
		["alias://main", 1],
		["alias://main", 7],
		["alias://main", 1]
	];
	beforeEach(async () => {
		clipId = await open({ AL: "main" }, [{ alias }, { start: 9 }], [{ start: 5 }]);
		await hold(clipId);
		// Which leaves the clip holding the name
		await nudge(clipId);
		await point(1, 0);
	});

	it.each<[string, () => unknown]>([
		["the change that points at it", () => {}],
		["a nudge", () => nudge(clipId)],
		["an undo of a nudge", async () => [await nudge(clipId), await edit.undo()]],
		["a redo of a nudge", async () => [await nudge(clipId), await edit.undo(), await edit.redo()]],
		["an undo of a drag", async () => [await drag({ opacity: 0.4 }).commit(), await edit.undo()]],
		["a cancelled drag", () => drag({ opacity: 0.4 }).cancel()],
		["a drag that writes the name too", () => drag({ alias: "main", opacity: 0.4 }).commit()],
		["a refused change", async () => [refuse(), await edit.updateClip(0, 0, { opacity: 0.4 }), edit.plugins.dispose()]],
		["an undo of a delete", async () => [await edit.deleteClip(0, 0), await edit.undo()]],
		["an undo of its track's delete", async () => [await edit.deleteTrack(0), await edit.undo()]],
		// A clip another points at can't be split
		["an undo of a split", async () => [await edit.undo(), await edit.splitClip(0, 0, 2), await edit.undo(), await point(1, 0)]],
		["its field set to the value it has", () => edit.actions.run("merge.set", { find: "AL", replace: "main" })],
		[
			"its field typed away and back",
			() => {
				const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
				live("mai");
				live("main");
				expect(warn.mock.calls).toEqual([[expect.stringContaining("Kept the previous merge value"), expect.any(Error)]]);
				warn.mockRestore();
			}
		],
		["an undo of taking it off its field", async () => [await edit.actions.run("merge.unbind", { clipId, path: "alias" }), await edit.undo()]],
		["an undo of the field's removal", async () => [await edit.actions.run("merge.remove", { find: "AL" }), await edit.undo()]]
	])("is found by its name after %s", async (__, act) => {
		await act();

		expect(await state()).toEqual(follows);
	});

	it("is what plugins read of the clip, before and after a nudge", async () => {
		const seen: unknown[] = [];
		edit.use({
			name: "acme-reader",
			setup: ({ unstable_onTransaction, unstable_getTemplateClip }) =>
				unstable_onTransaction({
					veto: ({ clips }) => {
						seen.push(
							clips.map(({ before, after }) => [before?.clip.alias, after?.clip.alias]),
							unstable_getTemplateClip(clipId)?.alias
						);
					}
				})
		});
		await nudge(clipId);

		expect(seen).toEqual([[["{{ AL }}", "{{ AL }}"]], "{{ AL }}"]);
	});
});

it.each(["merge.unbind", "merge.remove"])("keeps a name and a text that read as numbers after %s", async action => {
	const text = { type: "text", text: "{{ N }}", font: { family: "Unhosted" } };
	const clipId = await open({ N: "5" }, [{ asset: text, alias: "{{ N }}" }], [{ start: "alias://5" }]);
	await edit.actions.run(action, { clipId, path: "alias", find: "N" });
	if (action === "merge.unbind") await edit.actions.run(action, { clipId, path: "asset.text" });

	expect([both("alias"), both("asset.text"), both("start", 1)]).toEqual([
		["5", "5"],
		["5", "5"],
		["alias://5", 1]
	]);
});

it.each<[string, (clipId: string) => unknown]>([
	["a nudge", nudge],
	["a delete", () => edit.deleteClip(0, 0)],
	["its track's delete", () => edit.deleteTrack(0)],
	["a split", () => edit.splitClip(0, 0, 2)]
])("takes the name its field was given after %s, once that is undone", async (_, act) => {
	const clipId = await open({ AL: "main" }, [{ alias: "{{ AL }}" }], [{ start: 5 }]);
	await act(clipId);
	edit.updateMergeFieldValueLive("AL", "other");
	await edit.undo();
	const undone = both("alias");
	await nudge(clipId);

	expect([undone, both("alias")]).toEqual([
		["{{ AL }}", "other"],
		["{{ AL }}", "other"]
	]);
});

it("takes the name its field was given before a split is done again", async () => {
	await open({ AL: "main" }, [{ alias: "{{ AL }}" }], [{ start: 5 }]);
	await edit.splitClip(0, 0, 2);
	await edit.undo();
	edit.updateMergeFieldValueLive("AL", "other");
	await edit.redo();

	expect([both("alias"), both("alias", 1)]).toEqual([
		["{{ AL }}", "other"],
		[undefined, undefined]
	]);
});

it("starts a clip with one whose alias a merge field holds: loaded, added with a track, and put on another field", async () => {
	await open({ AL: "main", BL: "other" }, [{ alias: "{{ AL }}" }], [{ start: "alias://main" }, { start: 9 }]);
	const loaded = both("start", 1);
	await edit.updateClip(1, 0, { start: 9 });
	await edit.updateClip(0, 0, { alias: "{{ BL }}" } as Partial<Clip>);
	await edit.addTrack(2, { clips: [{ asset: image, alias: "{{ AL }}", start: 4, length: 1 } as Clip] });
	await point(1, 1);

	expect([loaded, both("alias"), both("alias", 3), both("start", 2)]).toEqual([
		["alias://main", 1],
		["{{ BL }}", "other"],
		["{{ AL }}", "main"],
		["alias://main", 4]
	]);
});
