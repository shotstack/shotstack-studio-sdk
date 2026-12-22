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
