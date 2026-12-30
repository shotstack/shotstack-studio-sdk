/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { frames, mountStudio } from "./helpers/studio-canvas";

// earcut is ESM-only, which jest cannot require
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));
jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const SIZE = { width: 640, height: 360 };
const picture = () => new pixi.Texture({ source: new pixi.ImageSource({ resource: { ...SIZE } as unknown as ImageBitmap, ...SIZE }) });

const video = (readyState = 4) => {
	const element = document.createElement("video");
	Object.defineProperties(element, { readyState: { value: readyState }, videoWidth: { value: SIZE.width }, videoHeight: { value: SIZE.height } });
	element.pause = () => {};
	element.play = () => new Promise(() => {});
	// A browser reports the empty file of a video that is let go
	element.load = () => setTimeout(() => element.dispatchEvent(new Event("error")));
	return new pixi.Texture({ source: new pixi.VideoSource({ resource: element, autoLoad: false, autoPlay: false, ...SIZE }) });
};

const sprite = (edit: Edit) => (edit.getPlayerClip(0, 0) as unknown as { sprite: pixi.Sprite }).sprite;
const settled = () =>
	new Promise<void>(resolve => {
		setTimeout(resolve);
	});

describe.each(["image", "video"] as const)("changing the crop or the file of a clip: %s", type => {
	let edit: Edit;
	let load: jest.Mock;
	const asset = (crop?: object, more?: object) => ({ type, src: "https://example.com/a", ...(crop && { crop }), ...more });
	const change = (next: object) => edit.updateClip(0, 0, { asset: next } as Partial<Clip>);

	async function open(clip: object): Promise<void> {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ start: 0, length: 2, ...clip } as Clip] }] },
			output: { format: "mp4", size: { width: 1280, height: 720 } }
		});
		load = (type === "image" ? edit.assetLoader.load : (edit.assetLoader.loadVideoUnique = jest.fn())) as jest.Mock;
		load.mockImplementation(async () => (type === "image" ? picture() : video()));
		await edit.load();
	}

	afterEach(() => edit.dispose());

	it("draws the new crop from the picture already loaded", async () => {
		await open({ asset: asset() });
		const { source } = sprite(edit).texture;

		await change(asset({ left: 0.5 }));
		const first = sprite(edit).texture;
		expect(first.frame).toMatchObject({ x: 320, y: 0, width: 320, height: 360 });
		expect(edit.getPlayerClip(0, 0)!.getSize()).toEqual({ width: 320, height: 360 });

		await change(asset({ left: 0, top: 0.5 }));
		expect(sprite(edit).texture.frame).toMatchObject({ x: 0, y: 180, width: 640, height: 180 });
		expect(sprite(edit).texture.source).toBe(source);
		expect(first.destroyed).toBe(true);
		expect(source.destroyed).toBe(false);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("shows the whole picture once the crop is taken off", async () => {
		await open({ asset: asset({ left: 0.5 }) });

		await change(asset(undefined, { crop: undefined }));

		expect(sprite(edit).texture.frame).toMatchObject({ x: 0, y: 0, ...SIZE });
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("does not cut again for a change of volume or the like", async () => {
		await open({ asset: asset({ left: 0.5 }) });
		const cut = sprite(edit).texture;

		await change(asset({ left: 0.5 }, type === "video" ? { volume: 0.5 } : { prompt: "a dog" }));

		expect(sprite(edit).texture).toBe(cut);
	});

	it("shows the latest file, whatever lands after it", async () => {
		await open({ asset: asset() });
		const landings: Array<(texture: pixi.Texture | null) => void> = [];
		load.mockImplementation(
			() =>
				new Promise(resolve => {
					landings.push(resolve);
				})
		);
		const next = (name: string) => change({ type, src: `https://example.com/${name}` });
		const land = (index: number, texture: pixi.Texture | null) => {
			landings[index](texture);
			return settled();
		};
		const [late, latest] = [0, 1].map(() => (type === "image" ? picture() : video()));

		await next("b");
		await next("c");
		await next("d");
		await land(2, type === "image" ? picture() : video(1));
		await next("e");
		await land(3, latest);
		await land(1, late);
		await land(0, null);

		const player = edit.getPlayerClip(0, 0)!;
		const drawn = player.getContentContainer().children.map(child => child === sprite(edit) && sprite(edit).texture.source === latest.source);
		expect([drawn, player.loadError]).toEqual([[true], null]);
		// Each video is its player's own, and the asset loader keeps the pictures
		expect(late.destroyed).toBe(type === "video");
	});

	it("loads a file once while previews go off and on, and is waited for", async () => {
		await open({ asset: asset() });
		const { clipId } = edit.getPlayerClip(0, 0)!;
		let land!: (texture: pixi.Texture) => void;
		load.mockImplementationOnce(
			() =>
				new Promise(resolve => {
					land = resolve;
				})
		);
		const [file, other] = [edit.beginTransaction(), edit.beginTransaction()];
		const ready = jest.fn();

		file.update(clipId!, { asset: { type, src: "https://example.com/b" } } as Partial<Clip>);
		expect(edit.getLoadingClipIds()).toContain(clipId);
		edit.whenSettled().then(ready);
		await settled();
		other.update(clipId!, { opacity: 0.5 });
		await edit.updateClip(0, 0, { scale: 2 });
		await settled();
		expect([load.mock.calls.length, ready.mock.calls.length]).toEqual([2, 0]);

		const next = type === "image" ? picture() : video();
		land(next);
		await edit.whenSettled();
		expect([sprite(edit).texture.source === next.source, load.mock.calls.length]).toEqual([true, 2]);
	});

	it("isn't marked as failed by a file it only passed through", async () => {
		await open({ asset: asset() });
		const { clipId } = edit.getPlayerClip(0, 0)!;
		const failed = jest.fn();
		edit.events.on("clip:loadFailed", failed);

		const transaction = edit.beginTransaction();
		transaction.update(clipId!, { asset: { type, src: "https://example.com/bad.mov" } } as Partial<Clip>);
		transaction.update(clipId!, { asset: { type, src: "https://example.com/b" } } as Partial<Clip>);
		await edit.whenSettled();

		expect([edit.getClipError(0, 0), failed.mock.calls]).toEqual([null, []]);
	});

	it.each(["saved", "previewed"])("lets go of its files when the clip is deleted as a %s one loads", async how => {
		await open({ asset: asset() });
		const { clipId } = edit.getPlayerClip(0, 0)!;
		await edit.addClip(0, { asset: { type: "image", src: "https://example.com/z" }, start: 5, length: 1 } as Clip);
		let land!: (texture: pixi.Texture) => void;
		load.mockImplementationOnce(
			() =>
				new Promise(resolve => {
					land = resolve;
				})
		);
		const next = { asset: { type, src: "https://example.com/b" } } as Partial<Clip>;
		if (how === "saved") await edit.updateClip(0, 0, next);
		else edit.beginTransaction().update(clipId!, next);
		await settled();

		await edit.deleteClip(0, 0);
		const late = type === "image" ? picture() : video();
		land(late);
		await settled();

		if (type === "video") expect(late.destroyed).toBe(true);
		else expect(edit.assetLoader.unload).toHaveBeenCalledTimes(2);
	});

	it("fills a fixed frame as a fresh load does", async () => {
		const framed = { width: 400, height: 400, fit: "contain" };
		await open({ asset: asset({ left: 0.5 }), ...framed });
		edit.getPlayerClip(0, 0)!.applyPlayheadState();
		const fresh = { x: sprite(edit).scale.x, y: sprite(edit).scale.y };
		edit.dispose();

		await open({ asset: asset(), ...framed });
		await change(asset({ left: 0.5 }));
		edit.getPlayerClip(0, 0)!.applyPlayheadState();

		expect({ x: sprite(edit).scale.x, y: sprite(edit).scale.y }).toEqual(fresh);
	});
});

it("lets go of a video that pixi is still setting up", async () => {
	const { AssetLoader } = jest.requireActual("@loaders/asset-loader");
	const elements: HTMLVideoElement[] = [];
	const create = document.createElement.bind(document);
	jest.spyOn(document, "createElement").mockImplementation((tag: string) => {
		const element = create(tag);
		if (tag === "video") elements.push(Object.assign(element as HTMLVideoElement, { load: () => {}, pause: () => {} }));
		return element;
	});
	// Pixi then learns how the browser treats alpha from a video of its own, which loads in its own time
	jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);

	const loading = new AssetLoader().loadVideoUnique("a", { src: "https://example.com/a.mp4" });
	elements[0].dispatchEvent(new Event("loadedmetadata"));
	(await loading).destroy(true);
	elements[1].dispatchEvent(new Event("error"));
	await settled();

	expect(elements).toHaveLength(2);
	jest.restoreAllMocks();
});

describe("a luma mask over a picture that changes", () => {
	const clip = (type: string) => ({ asset: { type, src: `https://example.com/${type}` }, start: 0, length: 2 }) as Clip;
	const cropped = { asset: { ...clip("image").asset, crop: { left: 0.5 } } } as Partial<Clip>;
	let edit: Edit;
	let canvas: Awaited<ReturnType<typeof mountStudio>>["canvas"];

	const content = () => edit.getPlayerClip(0, 1)!;
	const mask = () => content().getLumaWrapper().mask as pixi.Sprite | null;

	beforeEach(async () => {
		({ edit, canvas } = await mountStudio());
		await edit.loadEdit({
			timeline: { tracks: [{ clips: [clip("luma"), clip("image")] }] },
			output: { format: "mp4", size: { width: 1280, height: 720 } }
		});
		frames(canvas, 1);
		expect(mask()?.width).toBe(100);
	});

	afterEach(() => {
		canvas.dispose();
		edit.dispose();
	});

	it("takes the new size of a cropped picture", async () => {
		await edit.updateClip(0, 1, cropped);
		frames(canvas, 1);

		expect(mask()?.width).toBe(50);
	});

	it("follows a crop through a transaction, as it previews and once committed", async () => {
		const transaction = edit.beginTransaction();
		transaction.update(content().clipId!, cropped);
		frames(canvas, 1);
		expect(mask()?.width).toBe(50);

		await transaction.commit();
		frames(canvas, 1);
		expect(mask()?.width).toBe(50);
	});

	it("stays on while a new file loads, then takes its size", async () => {
		let land!: (texture: pixi.Texture) => void;
		(edit.assetLoader.load as jest.Mock).mockImplementationOnce(
			() =>
				new Promise<pixi.Texture>(resolve => {
					land = resolve;
				})
		);

		const changed = edit.updateClip(0, 1, { asset: { type: "image", src: "https://example.com/next" } } as Partial<Clip>);
		await settled();
		frames(canvas, 1);
		expect(mask()?.width).toBe(100);

		land(picture());
		await changed;
		await settled();
		frames(canvas, 1);
		expect(mask()?.width).toBe(SIZE.width);
	});

	it("is drawn from its new file, and from the old one once that is undone", async () => {
		const drawn = () => {
			frames(canvas, 1);
			return [mask()?.width, (sprite(edit).texture.source.resource as unknown as { name: string }).name];
		};
		const load = edit.assetLoader.load as jest.Mock;
		load.mockImplementation(async (name: string) => {
			const resource = { ...SIZE, name } as unknown as ImageBitmap;
			return new pixi.Texture({ source: new pixi.ImageSource({ resource, ...SIZE }) });
		});
		const [before, photo] = [mask(), content()];
		await edit.actions.run("clip.change", { clipId: edit.getClipId(0, 0), change: { asset: { src: "https://example.com/next" } } });
		await edit.whenSettled();
		const next = [drawn(), mask() === before, content() === photo];
		await edit.undo();
		await edit.whenSettled();

		expect([next, drawn()]).toEqual([
			[[100, "https://example.com/next"], false, true],
			[100, "https://example.com/luma"]
		]);
	});
});
