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
			return new Promise<void>(resolve => {
				setTimeout(resolve);
			});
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
		// Each video is its player's own, and pictures are shared
		if (type === "video") expect(late.destroyed).toBe(true);
		else expect(edit.assetLoader.decrementRef).toHaveBeenCalledWith(expect.stringContaining("example.com/c"));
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
		frames(canvas, 1);
		expect(mask()?.width).toBe(100);

		land(picture());
		await changed;
		await new Promise(resolve => {
			setTimeout(resolve);
		});
		frames(canvas, 1);
		expect(mask()?.width).toBe(SIZE.width);
	});
});
