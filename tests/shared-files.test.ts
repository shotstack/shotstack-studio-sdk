/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { Clip, ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

/** Every picture loaded, by name */
const loaded: Array<[name: string, texture: pixi.Texture]> = [];
/** Files that fail the next time they're asked for */
const broken = new Set<string>();
const nameOf = (url: string) => url.replace(/.*\/|\.jpg.*/g, "");
const alive = () => loaded.filter(([, texture]) => !texture.destroyed).map(([name]) => name);
const wait = (time = 0) =>
	new Promise<void>(resolve => {
		setTimeout(resolve, time);
	});

// Pixi's own cache, over pictures that jsdom can't load
beforeAll(async () => {
	pixi.extensions.add({
		extension: { type: pixi.ExtensionType.LoadParser, priority: pixi.LoaderParserPriority.High + 1 },
		id: "test-pictures",
		name: "test-pictures",
		test: (url: string) => url.includes(".jpg"),
		load: async (url: string) => {
			await wait(url.includes("slow") ? 40 : 0);
			if (broken.delete(nameOf(url))) throw new Error("Not there yet");
			const resource = { width: 100, height: 100 } as unknown as ImageBitmap;
			const texture = new pixi.Texture({ source: new pixi.ImageSource({ resource, width: 100, height: 100 }) });
			loaded.push([nameOf(url), texture]);
			return texture;
		},
		unload: (texture: pixi.Texture) => texture.destroy(true)
	});
	await pixi.Assets.init({ skipDetections: true });
});

describe("a file that several clips can show", () => {
	const edits: Edit[] = [];
	let warned: jest.SpyInstance;
	const picture = (name: string, type = "image") => ({ asset: { type, src: `https://example.com/${name}.jpg` }, start: 0, length: 2 }) as Clip;

	async function open(...clips: Clip[]): Promise<Edit> {
		const edit = new Edit({ timeline: { tracks: [{ clips }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
		edits.push(edit);
		await edit.load();
		return edit;
	}

	beforeEach(() => {
		loaded.length = 0;
		warned = jest.spyOn(console, "warn").mockImplementation();
	});

	afterEach(() => {
		edits.splice(0).forEach(edit => edit.dispose());
		jest.restoreAllMocks();
	});

	it.each<[string, (edit: Edit) => unknown, string[]]>([
		["changes its file", edit => edit.updateClip(0, 0, { asset: picture("b").asset }), ["own", "b"]],
		["loses its clip", edit => edit.deleteClip(0, 0), ["own"]],
		["closes", edit => edit.dispose(), []]
	])("stays while another editor on the page shows it, as one %s", async (_, change, left) => {
		const [one, other] = [await open(picture("a"), { ...picture("own"), start: 3 }), await open(picture("a"))];

		await change(one);
		await wait(20);
		expect(alive()).toEqual(["a", ...left]);

		other.dispose();
		await wait(20);
		expect(alive()).toEqual(left);
	});

	it("stays while one clip shows it, as another that failed to load it is deleted", async () => {
		broken.add("a");
		const edit = await open(picture("a"));
		await edit.addClip(0, { ...picture("a"), start: 3 });
		await edit.whenSettled();
		expect(alive()).toEqual(["a"]);

		await edit.deleteClip(0, 0);
		await wait(20);
		expect(alive()).toEqual(["a"]);
	});

	it("goes when it lands for a clip that has changed since, or gone", async () => {
		const edit = await open(picture("a"), { ...picture("z"), start: 3 });
		await edit.updateClip(0, 0, { asset: picture("slow-b").asset });
		await edit.updateClip(0, 0, { asset: picture("slow-c").asset });
		await edit.deleteClip(0, 0);
		await wait(80);

		expect(loaded.map(([name]) => name)).toEqual(["a", "z", "slow-b", "slow-c"]);
		expect(alive()).toEqual(["z"]);
	});

	it("goes when its clip was shown for no longer than a preview took to end", async () => {
		const edit = await open(picture("a"));
		const previewing = edit.beginTransaction();
		previewing.update(edit.getClipId(0, 0)!, { asset: picture("brief", "luma").asset } as Partial<ResolvedClip>);
		previewing.cancel();
		await wait(20);

		expect(loaded.map(([name]) => name)).toContain("brief");
		expect(alive()).toEqual(["a"]);
	});

	it.each(["image", "luma"])("reports no failure of a clip that went as its %s loaded", async type => {
		const edit = await open(picture("z"));
		const failed = jest.fn();
		edit.events.on(EditEvent.ClipLoadFailed, failed);
		await edit.addClip(0, { ...picture("slow-g", type), start: 3 });
		await edit.deleteClip(0, 1);
		await wait(80);

		expect(loaded.map(([name]) => name)).toEqual(["z", "slow-g"]);
		expect([failed.mock.calls, warned.mock.calls, alive()]).toEqual([[], [], ["z"]]);
	});

	it("stays under a luma, which goes on showing it when given another", async () => {
		const edit = await open(picture("a", "luma"), picture("b"));
		await edit.updateClip(0, 0, { asset: picture("c", "luma").asset });
		await wait(20);

		expect(alive()).toEqual(["a", "b"]);
	});
});
