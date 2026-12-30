import { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
// Captions wait for their fonts for good, as drawing them needs a browser
jest.mock("@shotstack/shotstack-canvas", () => ({
	...jest.requireActual("./helpers/idle-text-engine"),
	FontRegistry: { getSharedInstance: () => new Promise(() => {}) }
}));

// Pixi reports the plain text that stands in for captions as deprecated
pixi.deprecation.quiet = true;

const speech = (more: object = {}) => ({ asset: { type: "audio", src: "https://example.com/a.mp3" }, start: 1, length: 4, ...more }) as Clip;
const image = { asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 10 } as Clip;

const template = (clips: Clip[]) => ({
	timeline: { tracks: clips.map(clip => ({ clips: [clip] })) },
	output: { size: { width: 1920, height: 1080 }, format: "mp4" as const }
});

let edit: Edit;

async function open(...clips: Clip[]): Promise<string[]> {
	edit = new Edit(template(clips));
	await edit.load();
	return clips.map((_, track) => edit.getClipId(track, 0)!);
}

beforeEach(() => {});
afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
});

const tracks = () => edit.getEdit().timeline.tracks.map(({ clips }) => clips);
const srcs = () => tracks().map(([clip]) => (clip.asset as { src: string }).src);
const times = () => tracks().map((_, track) => [edit.getResolvedClip(track, 0)!.start, edit.getResolvedClip(track, 0)!.length]);

describe("caption.add", () => {
	it("captions start, last and undo with their clip", async () => {
		const [id] = await open(speech({ alias: "said" }));
		const look = { font: { family: "Work Sans", color: "#ffd84d" }, animation: { style: "pop" as const } };

		expect(await edit.actions.run("caption.add", { clipId: id, look })).toBeUndefined();

		expect(tracks()[0]).toEqual([
			{
				asset: {
					type: "rich-caption",
					src: "alias://said",
					font: { family: "Work Sans", color: "#ffd84d", size: 68 },
					animation: { style: "pop" },
					align: { horizontal: "center", vertical: "middle" }
				},
				start: "alias://said",
				length: "alias://said",
				width: 1536,
				height: 259,
				position: "bottom",
				offset: { x: 0, y: 0.05 }
			}
		]);
		await edit.actions.run("clip.timing", { clipId: id, start: 2, length: 3 });
		expect(times()).toEqual([
			[2, 3],
			[2, 3]
		]);

		await edit.undo();
		await edit.undo();
		expect(tracks()).toEqual([[speech({ alias: "said" })]]);
	});

	it("a clip without an alias gets one in the same step", async () => {
		const [id] = await open(speech());

		await edit.actions.run("caption.add", { clipId: id });
		const { alias } = tracks()[1][0] as Clip & { alias: string };
		expect(srcs()[0]).toBe(`alias://${alias}`);
		await edit.undo();
		expect(tracks()).toEqual([[speech()]]);
		await edit.redo();

		// A second lot is allowed, by the same name
		await edit.actions.run("caption.add", { clipId: id });
		expect(srcs()).toEqual([`alias://${alias}`, `alias://${alias}`, "https://example.com/a.mp3"]);
	});

	it("says why it can't", async () => {
		const [sound, picture] = await open(speech(), image);

		expect(edit.actions.can("caption.add", { clipId: sound })).toBeUndefined();
		expect(edit.actions.can("caption.add", { clipId: picture })).toBe("Only what has sound can have captions");
		expect(await edit.actions.run("caption.add", { clipId: "gone" })).toBe("This clip isn't in the edit");
		expect(await edit.actions.run("caption.add", { clipId: sound, look: { font: { color: "red" } } })).toContain("asset.font.color");
		expect(tracks()).toEqual([[speech()], [image]]);
	});
});
