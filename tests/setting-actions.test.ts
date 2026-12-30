/** @jest-environment jsdom */
import { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import type { Clip, EditConfig } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const FONT = "https://example.com/brand.ttf";
const LATER = "https://example.com/later.ttf";
const GOOGLE = "https://fonts.gstatic.com/s/roboto/v1/unused.ttf";
const track = (start = 0) => ({ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start, length: 1 } as Clip] });
const config = (output: object = { size: { width: 1920, height: 1080 } }, background?: string): EditConfig =>
	({ timeline: { tracks: [track(), track()], ...(background && { background }) }, output: { format: "mp4", ...output } }) as EditConfig;

describe("the actions for the output, the fonts and the tracks", () => {
	let edit: Edit;
	let studio: Studio;
	const heard = jest.fn();
	const state = () => structuredClone([edit.getEdit(), edit.getResolvedEdit().output, edit.getOutputSize(), edit.getTimelineBackground()]);
	const refuse = (name: string) => studio.actions.wrap<unknown>(name, action => ({ ...action, can: () => "The brand is locked" }));

	beforeEach(async () => {
		edit = new Edit(config());
		await edit.load();
		studio = edit.use<Studio>({ name: "acme", setup: given => given });
		heard.mockClear();
		edit.events.on("edit:changed", ({ source }) => heard(source));
	});
	afterEach(() => edit.dispose());

	it("a wrapped output.set that refuses stops edit.setOutputSize", async () => {
		const before = state();
		refuse("output.set");

		expect(await edit.setOutputSize(640, 360)).toEqual({ status: "noop", message: "The brand is locked" });
		expect([state(), edit.canUndo, heard.mock.calls]).toEqual([before, false, []]);
	});

	it.each<[string, string, unknown, () => Promise<unknown>]>([
		["setOutput", "output.set", { size: { width: 640, height: 360 }, fps: 30 }, () => edit.setOutput({ size: { width: 640, height: 360 }, fps: 30 })],
		["setOutputSize", "output.set", { size: { width: 640, height: 360 } }, () => edit.setOutputSize(640, 360)],
		["setOutputResolution", "output.set", { resolution: "sd" }, () => edit.setOutputResolution("sd")],
		["setOutputAspectRatio", "output.set", { aspectRatio: "1:1" }, () => edit.setOutputAspectRatio("1:1")],
		["setOutputFormat", "output.set", { format: "gif" }, () => edit.setOutputFormat("gif")],
		["setOutputFps", "output.set", { fps: 30 }, () => edit.setOutputFps(30)],
		[
			"setOutputDestinations",
			"output.set",
			{ destinations: [{ provider: "shotstack" }] },
			() => edit.setOutputDestinations([{ provider: "shotstack" }])
		],
		["setTimelineBackground", "timeline.background", { color: "#112233" }, () => edit.setTimelineBackground("#112233")],
		["addFont", "font.add", { src: FONT }, () => edit.addFont(FONT)],
		["addTrack", "track.add", { track: track(2), trackIndex: 1 }, () => edit.addTrack(1, track(2))],
		["deleteTrack", "track.delete", { trackIndex: 1 }, () => edit.deleteTrack(1)]
	])("%s runs %s", async (_, name, payload, call) => {
		const run = jest.fn();
		const before = state();
		studio.actions.wrap(name, action => ({ ...action, run: given => [run(given), action.run(given)][1] }));

		await call();
		expect(run.mock.calls).toEqual([[payload]]);
		expect(state()).not.toEqual(before);

		const changed = state();
		refuse(name);
		await call();
		expect([run.mock.calls.length, state()]).toEqual([1, changed]);
	});

	it("a value the format can't take still throws from the edit, and the action says why", async () => {
		const [before, both] = [state(), { size: { width: 640, height: 360 }, resolution: "hd" }];
		await expect(edit.setOutput(both)).rejects.toThrow("Give a size or a resolution, not both");
		await expect(edit.setOutputFps(7)).rejects.toThrow();
		await expect(edit.setOutputFps(undefined as never)).rejects.toThrow();
		await expect(edit.setTimelineBackground("red")).rejects.toThrow();
		await expect(edit.addTrack(0, { clips: [] })).rejects.toThrow();

		const { actions } = studio;
		expect(actions.can("output.set", both)).toBe("Give a size or a resolution, not both");
		expect(actions.can("output.set", { size: { width: 640 } })).toBe("size.height is missing");
		expect(actions.can("output.set", { fps: 7 })).toBe("fps can't take this value");
		expect(actions.can("output.set", { quality: "high" })).toBe("The output has no quality");
		expect(actions.can("output.set", {})).toBe("Give an output setting to change");
		expect(actions.can("font.add", { src: 5 })).toBe("src can't take this value");
		expect(actions.can("timeline.background", { color: "red" })).toBe('Give color as hex, such as "#ff8800"');
		expect(actions.can("track.add", { track: { clips: [] } })).toBe("clips can't take this value: 1 at least");
		expect(await actions.run("track.delete", { trackIndex: 5 })).toBe("No track at index 5");
		expect([state(), edit.canUndo]).toEqual([before, false]);
	});

	it("setOutput takes a size with more in it, and nothing at all, and hands on what is given", async () => {
		const run = jest.fn();
		studio.actions.wrap("output.set", action => ({ ...action, run: given => [run(given), action.run(given)][1] }));
		const square = { name: "Square", width: 1080, height: 1080 };

		await edit.setOutput({ size: square, fps: undefined });
		await edit.setOutput({});
		expect(run.mock.calls).toStrictEqual([[{ size: { width: 1080, height: 1080 } }]]);
		expect(edit.getOutputSize()).toEqual({ width: 1080, height: 1080 });
	});

	it("output.set makes its changes as one undo step, which puts back what was missing", async () => {
		const before = state();
		expect(await studio.actions.run("output.set", { resolution: "sd", aspectRatio: "9:16", fps: 30, format: "gif" })).toBeUndefined();
		const after = state();
		expect(after[0]).toMatchObject({ output: { resolution: "sd", aspectRatio: "9:16", fps: 30, format: "gif" } });
		expect([edit.getOutputSize(), heard.mock.calls]).toEqual([{ width: 576, height: 1024 }, [["setOutput"]]]);

		await edit.undo();
		expect(state()).toStrictEqual(before);
		expect(edit.canUndo).toBe(false);
		await edit.redo();
		expect(state()).toStrictEqual(after);
	});

	it.each([
		["past the last one", 9, 2, 2],
		["before the first one", -1, 2, 0],
		["past none", 1, 0, 0]
	])("a track added %s lands beside it, and is taken back", async (_, trackIndex, tracks, lands) => {
		edit.dispose();
		edit = new Edit({ ...config(), timeline: { tracks: [track(0), track(1)].slice(0, tracks) } }, { allowEmpty: true });
		await edit.load();
		studio = edit.use<Studio>({ name: "acme", setup: given => given });
		const added = jest.fn();
		edit.events.on("track:added", ({ trackIndex: at }) => added(at));
		const before = state();
		const adding = { action: "track.add", payload: { track: track(5), trackIndex } };

		expect(await studio.actions.group([adding, { action: "acme.none" }])).toMatch(/Unknown action/);
		expect(state()).toEqual(before);

		expect(await studio.actions.group([adding])).toBeUndefined();
		const after = state();
		expect([edit.getEdit().timeline.tracks[lands], edit.getEdit().timeline.tracks.length]).toEqual([track(5), tracks + 1]);
		expect(added.mock.calls).toEqual([[lands]]);
		await edit.undo();
		expect(state()).toEqual(before);
		await edit.redo();
		expect(state()).toEqual(after);
	});

	it("the destinations are in the edit, past a change to a clip, and an undo puts back what was there", async () => {
		const [first, second] = [[{ provider: "shotstack" as const }], [{ provider: "shotstack" as const, exclude: true }]];
		const told = jest.fn();
		edit.events.on("output:destinationsChanged", ({ destinations }) => told(destinations));
		const before = state();

		await edit.setOutputDestinations(first);
		const once = state();
		await studio.actions.run("output.set", { destinations: second });
		await edit.updateClip(0, 0, { opacity: 0.5 });
		expect([edit.getEdit().output, edit.getOutputDestinations()]).toEqual([{ ...config().output, destinations: second }, second]);

		await edit.undo();
		await edit.undo();
		expect(state()).toStrictEqual(once);
		await edit.undo();
		expect(state()).toStrictEqual(before);
		expect(told.mock.calls).toEqual([[first], [second], [first], [[]]]);
	});

	it("a load isn't a person's change, so what refuses one lets the load through", async () => {
		refuse("output.set");
		refuse("timeline.background");
		const next = config({ size: { width: 640, height: 360 }, fps: 30 }, "#112233");
		await edit.loadEdit(next);
		expect([edit.getEdit(), edit.getOutputSize(), edit.getTimelineBackground()]).toEqual([next, { width: 640, height: 360 }, "#112233"]);
	});

	it("are steps of a group, which one undo takes back and a refusal does too", async () => {
		const before = state();
		const steps = [
			{ action: "font.add", payload: { src: FONT } },
			{ action: "track.add", payload: { track: track(2) } },
			{ action: "output.set", payload: { size: { width: 640, height: 360 }, fps: 30 } },
			{ action: "timeline.background", payload: { color: "#112233" } }
		];
		expect(await studio.actions.group([...steps, { action: "track.delete", payload: { trackIndex: 9 } }])).toBe("track.delete: No track at index 9");
		expect([state(), edit.canUndo]).toEqual([before, false]);

		expect(await studio.actions.group([...steps, { action: "track.delete", payload: { trackIndex: 1 } }])).toBeUndefined();
		expect(edit.getEdit().timeline).toEqual({ tracks: [track(2), track()], fonts: [{ src: FONT }], background: "#112233" });
		await edit.undo();
		expect([state(), edit.canUndo]).toEqual([before, false]);
	});

	it.each<[string, string[], string[]]>([
		["the undo of a group", ["group", "later", "undo"], [LATER]],
		["the redo of a group", ["group", "undo", "later", "redo"], [FONT, LATER]],
		["the redo of a group and a step after it", ["group", "later", "fade", "undo", "undo", "redo", "redo"], [FONT, LATER]],
		["the undo of a group that adds it too", ["group", "undo", "same", "redo", "undo"], [FONT]],
		["the undo of a group that took one out", ["google", "prune", "later", "undo"], [GOOGLE, LATER]]
	])("a font added since stays through %s", async (_, calls, fonts) => {
		const fade = { action: "clip.set", payload: { clipId: edit.getClipId(0, 0), path: "opacity", value: 0.5 } };
		const does: Record<string, () => Promise<unknown>> = {
			group: () => studio.actions.group([{ action: "font.add", payload: { src: FONT } }, fade]),
			prune: () => studio.actions.group([{ action: "font.prune" }, fade]),
			fade: () => edit.updateClip(0, 0, { opacity: 0.2 }),
			google: () => edit.addFont(GOOGLE),
			later: () => edit.addFont(LATER),
			same: () => edit.addFont(FONT),
			undo: () => edit.undo(),
			redo: () => edit.redo()
		};
		await calls.reduce((before, call) => before.then(does[call]), Promise.resolve<unknown>(null));
		expect(edit.getEdit().timeline.fonts?.map(({ src }) => src)).toEqual(fonts);
	});
});
