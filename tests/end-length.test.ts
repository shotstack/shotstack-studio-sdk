import { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import * as resolver from "@core/timing/resolver";
import type { Seconds } from "@core/timing/types";
import type { Clip, ResolvedClip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const image = { type: "image", src: "https://example.com/a.jpg" };
const sound = (trim?: number) => ({ type: "audio", src: "https://example.com/a.mp3", ...(trim && { trim }) }) as Clip["asset"];
type Timing = [start: number | string, length: number | string, more?: object];
let edit: Edit;

const load = async (config: ConstructorParameters<typeof Edit>[0]): Promise<Edit> => {
	const loaded = new Edit(config);
	await loaded.load();
	return loaded;
};
const open = async (...tracks: Timing[][]) => {
	const clips = (timings: Timing[]) => timings.map(([start, length, more]) => ({ asset: image, start, length, ...more }));
	edit = await load({
		timeline: { tracks: tracks.map(timings => ({ clips: clips(timings) as Clip[] })) },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
};
/** Where each clip plays, as [start, length], and how long the edit is */
const timing = (of: Edit) => ({
	clips: of.getTracks().map(track => track.map(player => [player.getStart(), player.getLength()])),
	total: of.totalDuration
});
/** The same for the edit's JSON, loaded again */
const reloaded = async () => {
	const again = await load(edit.getEdit());
	const seen = timing(again);
	again.dispose();
	return seen;
};
const setLength = (trackIndex: number, clipIndex: number, length: number | "end") =>
	edit.actions.run("clip.timing", { clipId: edit.getClipId(trackIndex, clipIndex)!, length: length as Seconds | "end" });
const drag = (trackIndex: number, clipIndex: number) => {
	const gesture = edit.beginTransaction();
	gesture.update(edit.getClipId(trackIndex, clipIndex)!, { opacity: 0.5 });
	return gesture.commit();
};

afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
});

describe('an "end" clip plays as a fresh load has it', () => {
	const FOLLOWED: Timing[][] = [
		[
			[0, 3],
			["auto", "end"],
			["auto", 2],
			["auto", 2]
		],
		[[0, 5]]
	];
	const LONG = { asset: image, start: 0, length: 14 } as Clip;
	const OVERLAPPED: Timing[][] = [
		[
			[0, 5],
			[2, "end"],
			["auto", 2]
		],
		[[0, 9]]
	];

	it.each<[string, Timing[][], () => unknown]>([
		["a clip before it is shorter", FOLLOWED, () => setLength(0, 0, 1)],
		["a clip before it is longer", FOLLOWED, () => setLength(0, 0, 8)],
		["the last clip is shorter", FOLLOWED, () => setLength(0, 3, 1)],
		["the longest clip is longer", FOLLOWED, () => setLength(1, 0, 20)],
		["a clip after it is dragged", FOLLOWED, () => drag(0, 2)],
		["a clip before it becomes another", FOLLOWED, () => setLength(0, 0, "end")],
		["a clip it overlaps is shorter", OVERLAPPED, () => setLength(0, 0, 4)],
		["a clip after one it overlaps is dragged", OVERLAPPED, () => drag(0, 2)],
		["all the others end before it starts", [[[6, "end"]], [[0, 9]]], () => setLength(1, 0, 5)],
		["it is the only clip", [[[0, 4]]], () => setLength(0, 0, "end")],
		[
			"a track added since is no longer the longest",
			[[[0, "end"]], [[0, 8]]],
			async () => [await edit.addTrack(0, { clips: [LONG] }), await setLength(0, 0, 1)]
		]
	])("once %s, and after undo and redo", async (_, tracks, act) => {
		await open(...tracks);
		const step = async (run: () => unknown) => {
			await run();
			return { seen: timing(edit), fresh: await reloaded() };
		};
		const undo = () => edit.undo();
		const redo = () => edit.redo();
		const steps = [await step(act), await step(undo), await step(redo), await step(undo), await step(redo)];

		expect(steps.map(({ seen }) => seen)).toEqual(steps.map(({ fresh }) => fresh));
	});
});

describe('an "auto" clip starts where the clip before it ends', () => {
	it.each<[string, number[], ...Timing[][]]>([
		[
			"first, with a later one that follows a set start",
			[0, 6, 8],
			[
				["auto", 2],
				[6, 2],
				["auto", 1]
			]
		],
		[
			"first, with a later one that follows an alias",
			[0, 6, 8],
			[
				["auto", 2],
				["alias://intro", 2],
				["auto", 1]
			],
			[[6, 3, { alias: "intro" }]]
		],
		[
			'after an "end" clip, and first',
			[0, 6, 7],
			[
				["auto", 2],
				[6, "end"],
				["auto", 1]
			]
		],
		[
			"after a clip that ends inside another",
			[0, 5, 1, 3],
			[
				[0, 5],
				["auto", 1],
				[1, 2],
				["auto", 2]
			]
		],
		[
			"first, with a set start after it",
			[0, 6],
			[
				["auto", 2],
				[6, 2]
			]
		]
	])("%s", async (_, starts, ...tracks) => {
		await open(...tracks);
		expect(timing(edit).clips[0]!.map(([start]) => start)).toEqual(starts);

		await setLength(0, 0, 3);
		expect(await reloaded()).toEqual(timing(edit));
	});
});

describe('an "end" clip dragged keeps the length a fresh load gives it', () => {
	const LONGER: Timing[][] = [
		[[0, "end"]],
		[
			[0, 5],
			[6, 2]
		]
	];
	const lengthen = (trackIndex: number, clipIndex: number, length: number) => {
		const gesture = edit.beginTransaction();
		gesture.update(edit.getClipId(trackIndex, clipIndex)!, { length: length as Seconds });
		return gesture.commit();
	};

	it.each<[string, Timing[][], () => unknown]>([
		["its delete is undone", LONGER, async () => [await edit.deleteClip(0, 0), await edit.undo()]],
		["the delete of another is undone", LONGER, async () => [await edit.deleteClip(1, 1), await edit.undo()]],
		["another clip is added", LONGER, () => edit.addClip(1, { asset: image, start: 12, length: 3 } as Clip)],
		["another clip is deleted", LONGER, () => edit.deleteClip(1, 0)],
		["the longest clip is deleted", LONGER, () => edit.deleteClip(1, 1)],
		["every other clip is deleted", [[[0, "end"]], [[0, 5]]], () => edit.deleteClip(1, 0)],
		["another is dragged longer", LONGER, () => lengthen(1, 1, 9)],
		["another is updated to be longer", LONGER, () => edit.updateClip(1, 0, { length: 9 as Seconds })],
		[
			"a drag moves the clips after another",
			[
				[[0, "end"]],
				[
					[0, 5],
					["auto", 2]
				]
			],
			() => lengthen(1, 0, 9)
		],
		[
			"it starts with another clip, by its alias",
			[
				[["alias://intro", "end"]],
				[
					[2, 3, { alias: "intro" }],
					[6, 2]
				]
			],
			() => edit.deleteClip(1, 1)
		],
		[
			'the longest is deleted, with another "end" clip on its track',
			[
				[
					[0, "end"],
					[2, "end"]
				],
				[
					[0, 5],
					[6, 2]
				]
			],
			() => edit.deleteClip(1, 1)
		]
	])("once %s", async (_, tracks, act) => {
		await open(...tracks);
		await act();
		await drag(0, 0);

		expect(timing(edit)).toEqual(await reloaded());
	});

	it("once its delete is undone, as a nudge writes it", async () => {
		await open(...LONGER);
		await edit.deleteClip(0, 0);
		await edit.undo();
		await drag(0, 0);
		await edit.actions.run("clip.move", { clipId: edit.getClipId(0, 0)!, x: 5, y: 0 });

		expect(edit.getEdit().timeline.tracks[0]!.clips[0]!.length).toBe(8);
	});

	it("measures where the edit ends for it alone", async () => {
		await open(...LONGER);
		const measure = jest.spyOn(resolver, "calculateTimelineEnd");
		const calls = [
			[1, 0],
			[0, 0]
		].map(([trackIndex, clipIndex]) => {
			measure.mockClear();
			edit.beginTransaction().update(edit.getClipId(trackIndex!, clipIndex!)!, { opacity: 0.5 });
			return measure.mock.calls.length;
		});

		expect(calls).toEqual([0, 1]);
	});

	it("once the duration of a file arrives late", async () => {
		const probe = jest.spyOn(resolver, "probeMediaDuration").mockResolvedValue(null);
		await open([[0, "end"]], [[0, "auto", { asset: sound() }]]);
		const player = edit.getTracks()[1]![0]!;
		jest.spyOn(player, "getSourceDuration").mockReturnValue(12);
		edit.getInternalEvents().emit(InternalEvent.PlayerLoaded, { player, trackIndex: 1, clipIndex: 0 });
		await drag(0, 0);

		probe.mockResolvedValue(12);
		expect(timing(edit).clips[0]).toEqual([[0, 12]]);
		expect(timing(edit)).toEqual(await reloaded());
	});
});

describe("a drag that changes a clip's timing leaves every clip as a fresh load has it", () => {
	const FOLLOWED: Timing[][] = [
		[
			[0, 3],
			["auto", 2],
			["auto", "end"]
		],
		[[0, "end"]],
		[[1, 5]]
	];
	/** Runs each step, and gives how the edit plays after it beside how its JSON does */
	const compared = async (...steps: Array<() => unknown>) => {
		const shown: unknown[] = [];
		const fresh: unknown[] = [];
		await steps.reduce(async (before, step) => {
			await before;
			await step();
			shown.push(timing(edit));
			fresh.push(await reloaded());
		}, Promise.resolve());
		return { shown, fresh };
	};
	const previewed = (clipId: string, previews: object[]) => {
		const gesture = edit.beginTransaction();
		previews.forEach(updates => gesture.update(clipId, updates));
		return gesture;
	};
	beforeEach(() => jest.spyOn(resolver, "probeMediaDuration").mockResolvedValue(10));
	it.each<[string, number, Partial<ResolvedClip>[], Timing[][]?]>([
		["longer", 0, [{ length: 4 as Seconds }, { length: 9 as Seconds }]],
		["shorter", 0, [{ length: 1 as Seconds }]],
		["later", 0, [{ start: 2 as Seconds }, { start: 6 as Seconds }]],
		["later, then fainter", 0, [{ start: 2 as Seconds }, { opacity: 0.5 }]],
		["longer than the rest", 2, [{ length: 20 as Seconds }]],
		["as long as the edit", 2, [{ length: "end" as never }]],
		["shorter by its trim", 0, [{ asset: sound(4) }], [[[0, "auto", { asset: sound() }], ...FOLLOWED[0]!.slice(1)], [[0, "end"]]]],
		["longer, with another following it by alias", 0, [{ length: 5 as Seconds }], [[[1, 3, { alias: "lead" }]], [["alias://lead", "alias://lead"]]]],
		[
			"longer, as it starts with another by alias",
			1,
			[{ length: 5 as Seconds }],
			[
				[[1, 3, { alias: "lead" }]],
				[
					["alias://lead", 2],
					["auto", 2]
				]
			]
		]
	])("%s", async (_, trackIndex, previews, tracks = FOLLOWED) => {
		await open(...tracks);
		const before = timing(edit);
		const clipId = edit.getClipId(trackIndex, 0)!;
		let gesture = previewed(clipId, previews);
		const { shown, fresh } = await compared(
			() => {},
			() => gesture.cancel(),
			() => {
				gesture = previewed(clipId, previews);
				return gesture.commit();
			},
			() => edit.undo(),
			() => edit.redo()
		);

		expect(shown).toEqual(fresh);
		expect(shown[1]).toEqual(before);
	});

	it("as a plugin refuses it", async () => {
		await open(...FOLLOWED);
		const before = timing(edit);
		edit.use({ name: "acme-lock", setup: context => context.unstable_onTransaction({ veto: () => "Locked" }) });
		const gesture = previewed(edit.getClipId(0, 0)!, [{ length: 9 }]);

		expect([timing(edit), await reloaded()]).toEqual([before, before]);
		gesture.cancel();
	});

	it.each(["cancel", "commit"] as const)("shorter by its trim as its file is replaced, then with a %s", async end => {
		await open(
			[
				[0, "auto", { asset: sound() }],
				["auto", 2]
			],
			[[0, "end"]]
		);
		const gesture = previewed(edit.getClipId(0, 0)!, [{ asset: sound(4) }]);
		const { shown, fresh } = await compared(
			() => edit.updateClip(0, 0, { asset: { src: "https://example.com/b.mp3" } } as never),
			() => gesture[end](),
			() => edit.undo()
		);

		expect(shown).toEqual(fresh);
	});

	it.each(["cancel", "commit"] as const)("as two are open, the first to %s", async end => {
		await open(...FOLLOWED);
		const first = previewed(edit.getClipId(0, 0)!, [{ length: 4 }]);
		const second = previewed(edit.getClipId(0, 1)!, [{ length: 6 }]);
		const { shown, fresh } = await compared(
			() => {},
			() => first[end](),
			() => second.commit(),
			() => edit.undo()
		);

		expect(shown).toEqual(fresh);
	});

	describe("as two close a circle between them", () => {
		let ends: Array<ReturnType<Edit["beginTransaction"]>>;
		const third = () => previewed(edit.getClipId(1, 0)!, [{ length: 3 }]);
		let warn: jest.SpyInstance;
		beforeEach(async () => {
			warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			await open(
				[
					["alias://b", 1, { alias: "a" }],
					[7, 2, { alias: "b" }]
				],
				[
					[0, 2],
					["auto", 1]
				]
			);
			ends = [previewed(edit.getClipId(0, 0)!, [{ start: 5 }]), previewed(edit.getClipId(0, 1)!, [{ start: "alias://a" }])];
			ends[0]!.cancel();
		});

		it("puts the preview that is left back to where its clip was, and commits the next", async () => {
			expect(timing(edit)).toEqual(await reloaded());
			await third().commit();
			const committed = await ends[1]!.commit();

			expect([committed.status, warn.mock.calls.length]).toEqual(["noop", 0]);
			expect(timing(edit)).toEqual(await reloaded());
			expect(timing(edit).clips).toEqual([
				[
					[7, 1],
					[7, 2]
				],
				[
					[0, 3],
					[3, 1]
				]
			]);
		});

		it("goes back to where it was once the other is cancelled", async () => {
			ends[1]!.cancel();
			await third().commit();

			expect(timing(edit)).toEqual(await reloaded());
			expect(timing(edit).clips).toEqual([
				[
					[7, 1],
					[7, 2]
				],
				[
					[0, 3],
					[3, 1]
				]
			]);
		});
	});

	it("leaves a load it lands in to wait for its clips", async () => {
		const clips = [{ asset: image, start: 0, length: 3 } as Clip, { asset: image, start: "auto", length: 2 } as Clip];
		edit = new Edit({ timeline: { tracks: [{ clips }] }, output: { size: { width: 1920, height: 1080 }, format: "mp4" } });
		const texture = await edit.assetLoader.load("", {} as never);
		let arrive = () => {};
		const file = new Promise<typeof texture>(resolve => {
			arrive = () => resolve(texture);
		});
		jest.mocked(edit.assetLoader.load).mockReturnValue(file);
		const loaded = jest.fn();
		const loading = edit.load().then(loaded);
		const gesture = previewed(edit.getClipId(0, 0)!, [{ length: 5 }]);
		await new Promise(resolve => {
			setTimeout(resolve);
		});
		const early = loaded.mock.calls.length;
		arrive();
		await loading;
		await gesture.commit();

		expect([early, timing(edit).clips]).toEqual([
			0,
			[
				[
					[0, 5],
					[5, 2]
				]
			]
		]);
	});
});
