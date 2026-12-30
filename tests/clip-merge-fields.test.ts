import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { getNestedValue } from "@core/shared/utils";
import { sec } from "@core/timing/types";
import { type Clip, EditSchema, type MergeField, type ResolvedClip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const image = { type: "image", src: "https://example.com/bo.jpg" };
let edit: Edit;

/** An edit with these fields and tracks. Gives the first clip's id. */
const open = async (fields: Record<string, unknown>, ...tracks: object[][]): Promise<string> => {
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
const gestured = async (clipId: string, updates: object) => {
	const gesture = edit.beginTransaction();
	gesture.update(clipId, updates);
	await gesture.commit();
};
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

it.each([
	["the text it shows", "https://example.com/cy.jpg"],
	["another field of its value", "{{ OTHER }}"]
])("goes from its place in a list for %s, typed over it, and is back on undo", async (_, template) => {
	const cy = "https://example.com/cy.jpg";
	const path = "asset.options.imageUrls.0";
	const clipId = await open({ FIELD: cy, OTHER: cy }, [{ asset: { ...image, prompt: "Hi", options: { imageUrls: ["{{ FIELD }}"] } } }]);
	const seen = [await edit.actions.run("clip.template", { clipId, path, template }), both(path)];
	await edit.undo();
	seen.push(both(path));
	await edit.redo();
	await edit.actions.run("merge.set", { find: "FIELD", replace: "https://example.com/di.jpg" });

	expect([...seen, both(path)]).toEqual([undefined, [template, cy], ["{{ FIELD }}", cy], [template, cy]]);
});

describe("a filter on a merge field", () => {
	const glow = { type: "brightness", value: "{{ GLOW }}" };
	const [bright, contrast] = ["brightness", "contrast"].map(type => ({ type, value: 0.5 }));
	const filters = () => both("filters")[0];
	const run = (name: string) => (clipId: string, list: object[]) =>
		edit.actions.run(name, { clipId, change: { filters: list }, path: "filters", value: list });
	const update = (clipId: string, list: object[]) => edit.updateClipById(clipId, { filters: list } as Partial<Clip>);
	const preview = (clipId: string, list: object[]) => gestured(clipId, { filters: list });

	it.each([
		["an action", contrast, run("clip.change")],
		["an action", bright, run("clip.change")],
		["an update", contrast, update],
		["an update", bright, update],
		["a gesture", contrast, preview],
		["a gesture", bright, preview]
	])("keeps its field to itself as %s puts %o before it, through an undo and a redo", async (_, other, write) => {
		const clipId = await open({ GLOW: "0.5" }, [{ filters: [glow] }]);
		await write(clipId, [other, glow]);
		const seen = [filters()];
		await edit.undo();
		seen.push(filters());
		await edit.redo();

		expect([...seen, filters()]).toEqual([[other, glow], [glow], [other, glow]]);
	});

	it("isn't taken off for one of its value, and a look put before it goes with a cancel", async () => {
		const clipId = await open({ GLOW: "0.5" }, [{ filters: [glow, contrast] }]);
		const refused = [await edit.actions.run("clip.adjust", { clipId, type: "brightness", value: 0 }), await run("clip.change")(clipId, [bright])];
		const looking = edit.liveAction("clip.filter", () => edit.beginTransaction());
		looking.show({ clipId, filters: [contrast] as never });
		const shown = filters();
		looking.cancel();
		await edit.actions.run("merge.set", { find: "GLOW", replace: "0.2" });

		expect(refused).toEqual(["Merge field: {{ GLOW }}", undefined]);
		expect(shown).toEqual([contrast, glow]);
		expect(both("filters")).toEqual([[glow], [{ ...bright, value: 0.2 }]]);
	});

	it.each([
		["clip.set", run("clip.set")],
		["an update", update],
		["a gesture", preview]
	])("keeps its field where %s writes the values that show, and leaves it to no other", async (_, write) => {
		const clipId = await open({ GLOW: "0.5" }, [{ filters: [glow] }]);
		await write(clipId, [bright, contrast]);
		const kept = filters();
		await write(clipId, [contrast]);

		expect([kept, filters()]).toEqual([[glow, contrast], [contrast]]);
	});

	it("is on its own field again after an undo, where the edit has neither", async () => {
		const clipId = await open({}, [{ filters: [glow] }]);
		await update(clipId, [{ ...glow, value: "{{ SHINE }}" }]);
		await edit.undo();

		expect(filters()).toEqual([glow]);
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
	const refuse = () => edit.use({ name: "acme-lock", setup: studio => studio.actions.onTransaction({ veto: () => "Locked" }) });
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
			setup: ({ actions, clips }) =>
				actions.onTransaction({
					veto: ({ clips: changed }) => {
						seen.push(
							changed.map(({ before, after }) => [before?.clip.alias, after?.clip.alias]),
							clips.template(clipId)?.alias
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

describe.each<[string, (clipId: string) => unknown]>([
	["merge.unbind on its last clip", clipId => edit.actions.run("merge.unbind", { clipId, path: "opacity" })],
	["merge.remove", () => edit.actions.run("merge.remove", { find: "F" })]
])("a field taken away by %s", (_, remove) => {
	it.each([0.4, "0.4", true, { from: 1 }])("comes back at its place as it was, and goes again: %j", async value => {
		const clipId = await open({ S: "s", F: value, N: 3 }, [{ opacity: "{{ F }}" }]);
		const before = edit.getEdit();
		await remove(clipId);
		const removed = edit.getEdit();
		expect(removed.merge).toEqual([
			{ find: "S", replace: "s" },
			{ find: "N", replace: 3 }
		]);
		await edit.undo();
		expect(edit.getEdit()).toStrictEqual(before);
		await edit.redo();
		expect(edit.getEdit()).toStrictEqual(removed);
		await edit.undo();

		expect(edit.getEdit()).toStrictEqual(before);
	});

	it("comes back beside the value another has been given since", async () => {
		const clipId = await open({ F: 0.4, N: 3 }, [{ opacity: "{{ F }}", length: "{{ N }}" }]);
		await remove(clipId);
		edit.updateMergeFieldValueLive("N", "5");
		await edit.undo();

		expect([edit.getEdit().merge, both("length")]).toEqual([
			[
				{ find: "F", replace: 0.4 },
				{ find: "N", replace: "5" }
			],
			["{{ N }}", 5]
		]);
	});

	const F = { find: "F", replace: "0.4" };
	const N = { find: "N", replace: "3" };
	const loadWith = (merge: MergeField[]) => edit.loadEdit({ ...edit.getEdit({ includeIds: true }), merge });

	it("comes back with the other field of its name", async () => {
		const clipId = await open({}, [{ opacity: "{{ F }}" }]);
		const twice = [{ ...F, replace: "0.7" }, N, F];
		await loadWith(twice);
		await remove(clipId);
		const removed = edit.getEdit().merge;
		await edit.undo();

		expect([removed, edit.getEdit().merge, both("opacity")]).toEqual([[N], twice, ["{{ F }}", 0.4]]);
	});
});

it("leaves the value a field is given under a change that a plugin refuses", async () => {
	await open({ F: 0.4, N: 3 }, [{ opacity: "{{ F }}" }]);
	edit.use({ name: "lock", setup: studio => studio.actions.onTransaction({ veto: ({ clips }) => (clips.length ? "No" : undefined) }) });
	const refused = edit.updateClip(0, 0, { opacity: 0.9 });
	edit.updateMergeFieldValueLive("N", "5");

	expect([(await refused).status, both("opacity"), edit.getEdit().merge]).toEqual([
		"noop",
		["{{ F }}", 0.4],
		[
			{ find: "F", replace: 0.4 },
			{ find: "N", replace: "5" }
		]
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

describe("a clip with merge fields", () => {
	const FIELDS = { NAME: "Bo", OPACITY: "0.5" };
	const asking = (prompt: string) => ({ ...image, prompt });
	const HI = { asset: asking("Hi {{ NAME }}"), opacity: "{{ OPACITY }}", start: 6, length: 2 } as unknown as Clip;
	const OTHER = { opacity: 0.9 };
	const set = (find: string, replace: string) => edit.actions.run("merge.set", { find, replace });
	/** What the clip that asks for something exports and draws */
	const state = () => {
		const at = edit
			.getResolvedEdit()
			.timeline.tracks.flatMap(({ clips }) => clips)
			.findIndex(({ asset }) => "prompt" in asset);
		return [both("asset.prompt", at), both("opacity", at)];
	};
	const holds = (name: string, opacity: number) => [
		["Hi {{ NAME }}", `Hi ${name}`],
		["{{ OPACITY }}", opacity]
	];

	it.each<[string, () => unknown]>([
		["added", () => edit.addClip(0, HI)],
		["added by an action", () => edit.actions.run("clip.add", { clip: HI, trackIndex: 0, start: 6 })],
		["added with a track", () => edit.addTrack(1, { clips: [HI] })],
		["added with several tracks", () => edit.addTracksFromJson([{ clips: [HI] }])],
		["added again by a redo", async () => [await edit.addClip(0, HI), await edit.undo(), await edit.redo()]],
		["added with a track again by a redo", async () => [await edit.addTrack(1, { clips: [HI] }), await edit.undo(), await edit.redo()]],
		["brought back by an undo", async () => [await edit.addClip(0, HI), await edit.deleteClip(0, 1), await edit.undo()]],
		["brought back with its track", async () => [await edit.addTrack(1, { clips: [HI] }), await edit.deleteTrack(1), await edit.undo()]],
		[
			"given them by a gesture",
			async () => {
				await edit.addClip(0, { ...HI, ...OTHER, asset: asking("Yo") } as Clip);
				const gesture = edit.beginTransaction();
				gesture.update(edit.getClipId(0, 1)!, { asset: HI.asset, opacity: HI.opacity } as object);
				await gesture.commit();
			}
		],
		[
			"given them by an update",
			async () => [await edit.addClip(0, { ...HI, ...OTHER, asset: asking("Yo") } as Clip), await edit.updateClip(0, 1, HI as object)]
		],
		[
			"loaded by a load that only changes clips",
			async () => {
				await edit.addClip(0, HI);
				const next = edit.getEdit();
				Object.assign(next.timeline.tracks[0]!.clips[0]!, OTHER);
				await edit.loadEdit(next);
			}
		]
	])("%s keeps them through a nudge and follows them", async (_, act) => {
		await open(FIELDS, [{}]);
		await act();
		await settle();
		const seen = [state()];
		const { id: clipId } = edit
			.getResolvedEdit()
			.timeline.tracks.flatMap(({ clips }) => clips)
			.find(({ asset }) => "prompt" in asset)!;
		await nudge(clipId);
		seen.push(state());
		await set("NAME", "Cy");
		seen.push(state());
		await edit.undo();
		await edit.undo();
		seen.push(state());
		await edit.redo();
		await edit.redo();
		edit.updateMergeFieldValueLive("OPACITY", "0.2");
		seen.push(state());
		await nudge(clipId);
		seen.push(state());

		expect(seen).toEqual([holds("Bo", 0.5), holds("Bo", 0.5), holds("Cy", 0.5), holds("Bo", 0.5), holds("Cy", 0.2), holds("Cy", 0.2)]);
	});

	it.each<[string, () => unknown]>([
		["its delete", () => edit.deleteClip(0, 1)],
		["a nudge", () => nudge(edit.getClipId(0, 1)!)],
		["an update to another field", () => edit.updateClip(0, 1, { asset: asking("Yo {{ OPACITY }}"), opacity: 0.1 } as object)]
	])("follows a field changed after %s, once that is undone", async (_, act) => {
		await open(FIELDS, [{}, HI]);
		await act();
		edit.updateMergeFieldValueLive("NAME", "Cy");
		edit.updateMergeFieldValueLive("OPACITY", "0.2");
		await edit.undo();
		const undone = state();
		await nudge(edit.getClipId(0, 1)!);

		expect([undone, state()]).toEqual([holds("Cy", 0.2), holds("Cy", 0.2)]);
	});

	it("moves to the field an update gives it, and back on undo", async () => {
		await open({ ...FIELDS, OTHER: "Di" }, [{}, HI]);
		await edit.updateClip(0, 1, { asset: { prompt: "Hi {{ OTHER }}" } } as object);
		await set("NAME", "Cy");
		await set("OTHER", "Ed");
		await nudge(edit.getClipId(0, 1)!);
		const moved = both("asset.prompt", 1);
		await edit.undo();
		await edit.undo();
		await edit.undo();
		await edit.undo();

		expect([moved, both("asset.prompt", 1)]).toEqual([
			["Hi {{ OTHER }}", "Hi Ed"],
			["Hi {{ NAME }}", "Hi Bo"]
		]);
	});

	it.each([
		["with other fields", FIELDS],
		["with no fields", {}]
	])("keeps a placeholder as written in an edit %s, and shows the field once there is one", async (_, fields) => {
		await open(fields, [{}]);
		await edit.addClip(0, { ...HI, asset: asking("Hi {{ NOBODY }}"), opacity: 1 } as Clip);
		await nudge(edit.getClipId(0, 1)!);
		const before = both("asset.prompt", 1);
		await set("NOBODY", "Ed");
		await nudge(edit.getClipId(0, 1)!);

		expect([before, both("asset.prompt", 1)]).toEqual([
			["Hi {{ NOBODY }}", "Hi {{ NOBODY }}"],
			["Hi {{ NOBODY }}", "Hi Ed"]
		]);
	});

	it("gives a duplicate the values it shows", async () => {
		await open(FIELDS, [{}, HI]);
		await edit.actions.run("clip.duplicate", { clipId: edit.getClipId(0, 1) });
		await settle();

		const copies = edit
			.getEdit()
			.timeline.tracks.flatMap(({ clips }) => clips.map(({ asset, opacity }) => [(asset as { prompt?: string }).prompt, opacity]));
		expect(copies).toEqual(
			expect.arrayContaining([
				["Hi {{ NAME }}", "{{ OPACITY }}"],
				["Hi Bo", 0.5]
			])
		);
	});

	it.each<[string, () => unknown]>([
		["a clip", () => edit.deleteClip(0, 1)],
		["a track", () => edit.deleteTrack(0)],
		["an added clip's undo", async () => [await edit.updateClip(0, 1, { opacity: 1 }), await edit.addClip(0, HI), await edit.undo()]]
	])("finds the clip that has a field once %s with it is gone", async (_, act) => {
		await open(FIELDS, [{}, HI], [HI]);
		await act();

		const { trackIndex, clipIndex } = edit.getMergeFieldClipLocation("OPACITY")!;
		expect(edit.getEdit().timeline.tracks[trackIndex]!.clips[clipIndex]!.opacity).toBe("{{ OPACITY }}");
	});

	it.each([
		["is cancelled", {}],
		["snaps back", { start: "alias://nope" }]
	])("isn't bound to a field that a gesture showed once it %s", async (_, refused) => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		await open(FIELDS, [{}, { ...HI, ...OTHER }]);
		const gesture = edit.beginTransaction();
		const shown = gesture.update(edit.getClipId(0, 1)!, { opacity: "{{ OPACITY }}", ...refused } as object);
		if (shown) gesture.cancel();
		else await gesture.commit();
		await edit.updateClip(0, 1, { opacity: 0.5 });

		expect([shown, both("opacity", 1), warn.mock.calls.length]).toEqual("start" in refused ? [false, [0.5, 0.5], 1] : [true, [0.5, 0.5], 0]);
		warn.mockRestore();
	});

	it("is split with each field on the half that keeps it", async () => {
		const clipId = await open(FIELDS, [{ ...HI, transition: { in: "fade", out: "fade" } }]);
		await edit.actions.run("merge.bind", { clipId, path: "transition.out", find: "FADE", replace: "fade" });
		await edit.splitClip(0, 0, 7);
		const split = ["opacity", "transition.in", "transition.out"].map(path => [both(path)[0], both(path, 1)[0]]);
		await edit.updateClip(0, 0, { transition: { in: "fade", out: "fade" } });
		const faded = both("transition.out");
		await edit.undo();
		await edit.undo();

		expect([split, faded, both("transition.out"), both("opacity")]).toEqual([
			[
				["{{ OPACITY }}", "{{ OPACITY }}"],
				["fade", undefined],
				[undefined, "{{ FADE }}"]
			],
			["fade", "fade"],
			["{{ FADE }}", "fade"],
			["{{ OPACITY }}", 0.5]
		]);
	});

	it("keeps a placeholder as an update writes the value it shows, for a field just set", async () => {
		await open({}, [{}, { ...HI, opacity: 1 }]);
		await set("NAME", "Ed");
		edit.refreshMergeFields();
		await edit.updateClip(0, 1, { asset: asking("Hi Ed") } as object);

		expect(both("asset.prompt", 1)).toEqual(["Hi {{ NAME }}", "Hi Ed"]);
	});

	const SHOWN = "Hi Bo from {{ NOBODY }}";
	it.each<[string, (clipId: string) => unknown]>([
		["a nudge", nudge],
		["an update with the text it shows", () => edit.updateClip(0, 0, { asset: asking(SHOWN) } as object)],
		[
			"being typed, and a nudge",
			async clipId => {
				await edit.actions.run("clip.set", { clipId, path: "asset", value: asking("Hi") });
				await edit.actions.run("clip.template", { clipId, path: "asset.prompt", template: "Hi {{ NAME }} from {{ NOBODY }}" });
				await nudge(clipId);
			}
		]
	])("keeps its field beside one the edit doesn't have through %s", async (_, act) => {
		const clipId = await open(FIELDS, [{ ...HI, asset: asking("Hi {{ NAME }} from {{ NOBODY }}") }]);
		await act(clipId);
		await settle();
		const kept = both("asset.prompt");
		await set("NOBODY", "Al");
		await nudge(clipId);

		expect([kept, both("asset.prompt")]).toEqual([
			["Hi {{ NAME }} from {{ NOBODY }}", SHOWN],
			["Hi {{ NAME }} from {{ NOBODY }}", "Hi Bo from Al"]
		]);
	});

	it("keeps its field through a nudge where the field's value reads as another", async () => {
		await nudge(await open({ ...FIELDS, NAME: "{{ X }}" }, [HI]));

		expect(both("asset.prompt")).toEqual(["Hi {{ NAME }}", "Hi {{ X }}"]);
	});

	it.each<[string, (clipId: string) => unknown]>([
		[
			"a cancelled gesture",
			clipId => {
				const gesture = edit.beginTransaction();
				gesture.update(clipId, { start: sec(8) });
				gesture.cancel();
			}
		],
		["an undone gesture", async clipId => [await gestured(clipId, { start: sec(8) }), await edit.undo()]],
		["an undone delete", async () => [await edit.deleteClip(0, 1), await edit.undo()]]
	])("has the field on its start back once a move is undone, after %s", async (_, act) => {
		await open({ START: "2" }, [{ start: 0, length: 1 }, { start: "{{ START }}" }]);
		const clipId = edit.getClipId(0, 1)!;
		await edit.moveClipById(clipId, 0, sec(6));
		await act(clipId);
		await edit.undo();
		await nudge(clipId);

		expect(both("start", 1)).toEqual(["{{ START }}", 2]);
	});

	it("isn't bound to a field a gesture put on it once that is undone", async () => {
		const clipId = await open(FIELDS, [{ opacity: 0.5 }]);
		await gestured(clipId, { opacity: "{{ OPACITY }}" });
		const put = both("opacity");
		await edit.undo();
		const undone = both("opacity");
		await edit.redo();

		expect([put, undone, both("opacity")]).toEqual([
			["{{ OPACITY }}", 0.5],
			[0.5, 0.5],
			["{{ OPACITY }}", 0.5]
		]);
	});

	it("is added again by a redo as the clip a later change was made to", async () => {
		await open(FIELDS, [{}]);
		await edit.addClip(0, { ...HI, opacity: 1 } as Clip);
		await edit.actions.run("merge.bind", { clipId: edit.getClipId(0, 1), path: "opacity", find: "OPACITY" });
		await edit.undo();
		await edit.undo();
		await edit.redo();
		await edit.redo();

		expect(both("opacity", 1)).toEqual(["{{ OPACITY }}", 0.5]);
	});

	it.each<[string, (copy: Clip) => unknown]>([
		["a copy of a clip", copy => edit.addClip(0, copy)],
		["the clip of an added track", copy => edit.addTrack(1, { clips: [copy] })]
	])("gives %s an id of its own", async (_, add) => {
		await open(FIELDS, [HI]);
		const ids = () => edit.getEdit({ includeIds: true }).timeline.tracks.flatMap(({ clips }) => clips.map(({ id }: { id?: string }) => id));
		const [copied] = ids();
		await add(edit.getEdit({ includeIds: true }).timeline.tracks[0]!.clips[0]!);
		const [first, second, ...more] = ids();

		expect([first, typeof second, second === first, more]).toEqual([copied, "string", false, []]);
	});
});

describe("a clip that names a merge field nobody has set", () => {
	const add = (find: string, replace: string) => edit.actions.run("merge.set", { find, replace });
	/** What the export, the resolved edit and the player hold */
	const all = (path: string) => [...both(path), getNestedValue(edit.getClip(0, 0), path)];

	it.each([["{{ HEADLINE }}"], ["{{ GREETING }}, {{ HEADLINE }}"]])(
		"shows the field's value once it is set, with an undo and a redo: %s",
		async text => {
			await open({ GREETING: "Hi" }, [{ asset: { ...image, prompt: text } }]);
			const shown = (headline: string) => [text, ...Array(2).fill(text.replace("{{ GREETING }}", "Hi").replace("{{ HEADLINE }}", headline))];
			const told = jest.fn();
			edit.events.on(EditEvent.TimelineUpdated, told);

			await add("HEADLINE", "Hello");
			const seen = [all("asset.prompt")];
			expect(told).toHaveBeenCalled();
			await edit.undo();
			seen.push(all("asset.prompt"));
			await edit.redo();
			seen.push(all("asset.prompt"));

			expect(seen).toEqual([shown("Hello"), shown("{{ HEADLINE }}"), shown("Hello")]);
			expect(told).toHaveBeenCalledTimes(3);
		}
	);

	it("keeps a value dragged over its placeholder", async () => {
		const clipId = await open({}, [{ opacity: "{{ FADE }}" }]);
		await gestured(clipId, { opacity: 0.4 });
		await add("FADE", "0.9");
		const set = all("opacity");
		await edit.undo();

		expect([set, all("opacity")]).toEqual([
			[0.4, 0.4, 0.4],
			[0.4, 0.4, 0.4]
		]);
	});

	it("refuses a value its property can't take", async () => {
		await open({}, [{ opacity: "{{ FADE }}" }]);

		expect([await add("FADE", "faint"), edit.getEdit().merge]).toEqual([expect.any(String), undefined]);
	});
});
