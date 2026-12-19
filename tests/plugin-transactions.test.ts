import { Edit, type Transaction } from "@core/edit-session";
import { EditSchema } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

describe("a plugin's transaction", () => {
	let edit: Edit;
	let clipId: string;
	const clipAt = (start: number) => ({ asset: { type: "image" as const, src: `https://example.com/${start}.jpg` }, start, length: 2 });
	const output = { size: { width: 1920, height: 1080 }, format: "mp4" as const, fps: 30 as const };
	const clips = () => edit.getEdit({ includeIds: true }).timeline.tracks[0].clips;
	const opacity = () => edit.getEdit().timeline.tracks[0].clips[0].opacity;
	const begin = () => edit.use<() => Transaction>({ name: "acme-drag", setup: ({ unstable_beginTransaction }) => unstable_beginTransaction })();

	beforeEach(async () => {
		edit = new Edit({ timeline: { tracks: [{ clips: [clipAt(0), clipAt(2)] }] }, output });
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
	});

	afterEach(() => edit.dispose());

	it("previews a drag as it arrives and settles it as one undo step", async () => {
		const drag = begin();
		[0.8, 0.6, 0.4].forEach(value => drag.update(clipId, { opacity: value }));
		const previewed = opacity();
		await drag.commit();
		const settled = opacity();
		await edit.undo();

		expect([previewed, settled, opacity()]).toEqual([0.4, 0.4, undefined]);
	});

	it("puts the clip back when its plugin goes mid-drag", () => {
		const drag = begin();
		drag.update(clipId, { opacity: 0.4 });
		edit.removePlugin("acme-drag");

		expect([opacity(), drag.update(clipId, { opacity: 0.2 }), opacity()]).toEqual([undefined, false, undefined]);
	});

	it("changes nothing once its plugin has gone", () => {
		const later = edit.use<() => Transaction>({ name: "acme-drag", setup: ({ unstable_beginTransaction }) => unstable_beginTransaction });
		edit.removePlugin("acme-drag");

		expect([later().update(clipId, { opacity: 0.4 }), opacity()]).toEqual([false, undefined]);
	});

	it("refuses a step the clip's schema refuses, and shows the step before it", () => {
		const drag = begin();
		drag.update(clipId, { opacity: 0.4 });
		const refused = drag.update(clipId, JSON.parse('{ "length": -5, "fit": "sideways", "bogus": 1 }'));

		expect([refused, EditSchema.safeParse(edit.getEdit()).success, opacity()]).toEqual([false, true, 0.4]);
	});

	it("keeps a clip's own id when a step gives it the whole of another clip", () => {
		const [first, second] = clips();
		const drag = begin();
		const stepped = drag.update(edit.getClipId(0, 1)!, { ...edit.getResolvedClipById(clipId)!, start: 3 });
		const during = clips();
		drag.cancel();

		expect([stepped, during, clips()]).toEqual([true, [first, { ...second, asset: first.asset, start: 3 }], [first, second]]);
	});

	it("takes a step on a clip that holds placeholders", async () => {
		edit.dispose();
		const held = { opacity: "{{ FADE }}", scale: "{{ NOT_IN_MERGE }}" } as object;
		edit = new Edit({ timeline: { tracks: [{ clips: [{ ...clipAt(0), ...held }] }] }, output, merge: [{ find: "FADE", replace: "0.5" }] });
		await edit.load();

		const stepped = begin().update(edit.getClipId(0, 0)!, { fit: "contain" });

		expect([stepped, clips()]).toEqual([true, [expect.objectContaining({ ...held, fit: "contain" })]]);
	});
});
