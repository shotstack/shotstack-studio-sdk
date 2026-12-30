import { Edit } from "@core/edit-session";
import { PICTURE } from "@core/editing/picture";
import type { Studio, StudioPlugin } from "@core/plugins";
import type { Clip, MergeField, ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

import installGenerator from "./helpers/install-generator";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// Pixi reports the plain text that stands in for rich text as deprecated
pixi.deprecation.quiet = true;

const image = (more: object = {}) => ({ asset: { type: "image", src: "https://example.com/a.jpg", ...more }, start: 0, length: 2 }) as Clip;

describe("clip changes", () => {
	let edit: Edit;
	let studio: Studio;
	let clipId: string;
	const saved = () => edit.getEdit().timeline.tracks[0].clips[0];
	const watching = (name: string, setup: (given: Studio) => void): StudioPlugin => ({ name, setup });

	async function open(clip: Clip, merge: MergeField[] = []): Promise<void> {
		edit = new Edit({ timeline: { tracks: [{ clips: [clip] }] }, output: { size: { width: 1920, height: 1080 }, format: "mp4" }, merge });
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
		edit.use(
			watching("acme-slider", given => {
				studio = given;
			})
		);
	}

	afterEach(() => {
		edit?.dispose();
		jest.restoreAllMocks();
	});

	it("edits words around a merge field, which nothing else writes over", async () => {
		await open({ asset: { type: "rich-text", text: "Hi {{ NAME }}", font: { color: "{{ BRAND }}" } }, start: 0, length: 4 } as Clip, [
			{ find: "NAME", replace: "Bo" },
			{ find: "BRAND", replace: "#ff0000" }
		]);
		const typing = studio.actions.live("clip.change");
		typing.show({ clipId, change: { asset: { text: "Hi {{ NAME }}, welcome" } } });
		typing.show({ clipId, change: { asset: { font: { color: "#ffffff" } } } });
		await typing.commit();

		expect(saved().asset).toEqual({ type: "rich-text", text: "Hi {{ NAME }}, welcome", font: { color: "{{ BRAND }}" } });
	});

	it("flips a picture over and back, and takes off a crop that cuts nothing", () => {
		const { "clip.flip": flip, "clip.crop": crop } = PICTURE;
		const flipped = (clip: Clip) => flip.change(clip as ResolvedClip, { clipId: "a", axis: "vertical" }, { kept: clip });
		const cut = (clip: Clip, left: number | undefined, others: object = { right: 0, top: 0, bottom: 0 }) =>
			crop.change(clip as ResolvedClip, { clipId: "a", crop: { left, ...others } }, { kept: clip });

		expect(flipped(image())).toEqual({ transform: { flip: { vertical: true } } });
		expect(flipped({ ...image(), transform: { flip: { vertical: true } } })).toStrictEqual({ transform: { flip: { vertical: undefined } } });
		expect(cut(image(), 0.123456)).toEqual({ asset: { crop: { left: 0.1235, right: 0, top: 0, bottom: 0 } } });
		expect(cut(image(), 0)).toStrictEqual({ asset: { crop: undefined } });
		expect(cut(image({ crop: { left: 0.2, right: 0.1 } }), 0, {})).toEqual({ asset: { crop: { left: 0, right: 0.1 } } });
		expect(cut(image({ crop: { left: 0.2 } }), undefined, {})).toEqual({ asset: { crop: { left: 0.2 } } });
	});

	it("shows a `live` change and settles it as one undo step", async () => {
		await open(image({ crop: { right: 0.1 } }));
		const before = saved();
		const cropping = studio.actions.live("clip.crop");
		[0.1, 0.2, 0.3].forEach(left => cropping.show({ clipId, crop: { left } }));
		const shown = [saved().asset, edit.canUndo];
		const reason = await cropping.commit();
		const settled = [saved().asset, edit.canUndo];
		await edit.undo();

		const { asset } = image({ crop: { left: 0.3, right: 0.1 } });
		expect([shown, reason, settled]).toEqual([[asset, false], undefined, [asset, true]]);
		expect([saved(), edit.canUndo]).toEqual([before, false]);
	});

	it("starts each `live` step from the clip as it was, and keeps the clip's own id", async () => {
		await open(image());
		const changing = studio.actions.live("clip.change");
		[{ opacity: 0.5 }, { scale: 2 }].forEach(change => changing.show({ clipId, change }));
		await changing.commit();
		await studio.actions.run("clip.change", { clipId, change: { id: "another", fit: "contain" } });

		expect([saved(), edit.getClipId(0, 0)]).toEqual([{ ...image(), scale: 2, fit: "contain" }, clipId]);
	});

	it("keeps a file that lands, and an edit that loads, while a `live` change shows", async () => {
		await open({ asset: { type: "image", prompt: "A red hat" }, start: 0, length: 2 });
		installGenerator(edit, async () => ({ url: "https://example.com/hat.jpg" }));
		const cropping = studio.actions.live("clip.crop");
		const crop = (left: number) => cropping.show({ clipId, crop: { left } });
		crop(0.1);
		await edit.generateClip(clipId);
		crop(0.2);
		await cropping.commit();
		const generated = saved().asset;

		crop(0.3);
		await edit.loadEdit({ ...edit.getEdit(), timeline: { tracks: [{ clips: [image({ src: "https://example.com/b.jpg" })] }] } });
		crop(0.4);
		await cropping.commit();

		expect(generated).toEqual({ type: "image", prompt: "A red hat", src: "https://example.com/hat.jpg", crop: { left: 0.2 } });
		expect(saved()).toEqual(image({ src: "https://example.com/b.jpg", crop: { left: 0.4 } }));
	});

	it("gives one reason for what the schema refuses, and keeps none of it", async () => {
		await open(image());
		const { actions } = studio;
		const refusals = async (name: "clip.change" | "clip.crop", payload: object) => {
			const live = actions.live(name);
			live.show({ clipId, change: {}, crop: null, ...payload });
			return [actions.can(name, { clipId, ...payload }), await actions.run(name, { clipId, ...payload }), await live.commit()];
		};
		const given = [
			await refusals("clip.crop", { crop: { left: 1.5 } }),
			await refusals("clip.crop", { crop: { left: NaN } }),
			await refusals("clip.change", { change: { asset: { volume: 0.5 } } }),
			await refusals("clip.change", { change: { opacity: "half" } }),
			await refusals("clip.change", { change: { asset: null } })
		];

		expect(given).toEqual(
			[
				"asset.crop.left can't take this value: 1 at most",
				"asset.crop.left can't take this value",
				"This image clip has no volume",
				"opacity can't take this value: text has to be a merge field, such as {{ NAME }}",
				"asset can't take this value"
			].map(reason => Array(3).fill(reason))
		);
		expect([saved(), edit.canUndo]).toEqual([image(), false]);
		// What isn't chosen yet is no reason to refuse
		expect(["clip.change", "clip.flip", "clip.crop"].map(name => actions.can(name, { clipId }))).toEqual([undefined, undefined, undefined]);
	});

	it("says what a clip refuses without the schema's words, a long list or an id", async () => {
		await open({ ...image(), asset: { type: "rich-text", text: "Hi" } } as Clip);
		await studio.actions.run("merge.bind", { clipId, path: "transition.in", find: "MOVE", replace: "fade" });
		const refused = (change: object, id = clipId) => studio.actions.run("clip.change", { clipId: id, change });

		expect(await refused({ opacity: 0.5 })).toBe("transition.in holds a merge field, which it can't take. Take it off first");
		await studio.actions.run("merge.unbind", { clipId, path: "transition.in" });
		expect([
			await refused({ opacity: 0.5 }),
			await refused({ transition: { in: "wipeUp" } }),
			await refused({ asset: { align: { horizontal: "justify" } } }),
			await refused({ asset: { font: { color: "red" } } }),
			await refused({ asset: { font: { size: 0 } } }),
			await refused({ asset: { text: "a".repeat(5001) } }),
			await refused({ asset: { animation: { duration: 1 } } }),
			await refused({ opacity: 1 }, "9b2f0c1e-0000-4000-8000-000000000000")
		]).toEqual([
			undefined,
			"transition.in can't take this value",
			"asset.align.horizontal can't take this value: choose left, center or right",
			"asset.font.color can't take this value: give a colour such as #ff8800",
			"asset.font.size can't take this value: 1 at least",
			"asset.text can't take this value: 5000 characters at most",
			"asset.animation.preset is missing",
			"This clip isn't in the edit"
		]);
	});

	it("changes those of several clips that can", async () => {
		await open(image());
		await edit.addTrack(1, { clips: [{ asset: { type: "audio", src: "https://example.com/a.mp3" }, start: 0, length: 2 }] });
		await edit.addTrack(2, { clips: [image()] });
		const { actions } = studio;
		const clipIds = [0, 1, 2].map(track => edit.getClipId(track, 0)!);
		const cropping = actions.live("clip.crop");
		const all = { clipId, clipIds, crop: { left: 0.2 } };
		cropping.show(all);
		const reasons = [await cropping.commit(), await actions.run("clip.change", { clipIds, change: { asset: { volume: 0.5 } } })];

		const cropped = image({ crop: { left: 0.2 } }).asset;
		const heard = { type: "audio", src: "https://example.com/a.mp3", volume: 0.5 };
		expect(reasons).toEqual([undefined, undefined]);
		expect(edit.getEdit().timeline.tracks.map(({ clips }) => clips[0].asset)).toEqual([cropped, heard, cropped]);
		expect(await actions.run("clip.crop", { clipIds: [clipIds[1]], crop: null })).toBe("Only a picture or a video can be cropped");
	});

	it("asks a wrapper about only what a change writes, and from the clip without the `live` one", async () => {
		await open({ ...image(), filters: [{ type: "blur", value: 2 }] });
		const asked: unknown[] = [];
		edit.use(
			watching("acme-lock", ({ actions }) =>
				actions.wrap<{ path: string; value?: unknown }>("clip.set", next => ({
					...next,
					can: payload => {
						asked.push([payload.path, payload.value]);
						return next.can?.(payload);
					}
				}))
			)
		);
		await studio.actions.run("clip.change", { clipId, change: { ...saved(), scale: 2 } });
		const flipping = studio.actions.live("clip.flip");
		[1, 2].forEach(() => flipping.show({ clipId, axis: "vertical" }));

		expect([...new Set(asked.map(entry => JSON.stringify(entry)))]).toEqual(['["scale",2]', '["transform.flip.vertical",true]']);
		expect(saved().transform).toEqual({ flip: { vertical: true } });
	});

	it.each([
		["first", [0, 1]],
		["last", [1, 0]]
	])("keeps a `live` volume and a `live` crop of one video, the volume committed %s", async (_when, order) => {
		jest.spyOn(console, "warn").mockImplementation(); // No video loads here
		const video = { ...image(), asset: { type: "video", src: "https://example.com/a.mp4" } } as Clip;
		await open(video);
		const [volume, cropping] = [studio.actions.live("clip.change"), studio.actions.live("clip.crop")];
		[0.4, 0.5].forEach(level => volume.show({ clipId, change: { asset: { volume: level } } }));
		[0.1, 0.2].forEach(left => cropping.show({ clipId, crop: { left } }));
		const shown = saved().asset;
		await Promise.all(order.map(index => [volume, cropping][index].commit()));

		const both = { ...video.asset, volume: 0.5, crop: { left: 0.2 } };
		expect([shown, saved().asset]).toEqual([both, both]);
	});

	it("keeps a plugin's turn of the clip under a `live` flip", async () => {
		await open(image());
		const turning = studio.actions.beginTransaction();
		turning.update(clipId, { transform: { rotate: { angle: 20 } } });
		const flipping = studio.actions.live("clip.flip");
		[1, 2].forEach(() => flipping.show({ clipId, axis: "vertical" }));
		const shown = saved().transform;
		await Promise.all([turning.commit(), flipping.commit()]);

		const both = { rotate: { angle: 20 }, flip: { vertical: true } };
		expect([shown, saved().transform]).toEqual([both, both]);
	});

	it("keeps the merge field that a `live` text shows, as a change by hand spreads the asset over it", async () => {
		await open({ ...image(), asset: { type: "rich-text", text: "Hi" } } as Clip, [{ find: "NAME", replace: "Ann" }]);
		const typing = studio.actions.live("clip.change");
		typing.show({ clipId, change: { asset: { text: "Hi {{ NAME }}" } } });
		const sizing = studio.actions.beginTransaction();
		const { asset } = edit.getResolvedClipById(clipId)!;
		sizing.update(clipId, { asset: { ...asset, font: { size: 40 } } } as Partial<Clip>);
		await Promise.all([typing.commit(), sizing.commit()]);

		expect([(asset as { text: string }).text, saved().asset]).toEqual(["Hi Ann", { type: "rich-text", text: "Hi {{ NAME }}", font: { size: 40 } }]);
	});

	it("refuses to take off one use of a merge field that another keeps", async () => {
		const asset = { type: "rich-text", text: "Hi", font: { color: "{{ BRAND }}" }, stroke: { width: 2, color: "{{ BRAND }}" } };
		await open({ ...image(), asset } as Clip, [{ find: "BRAND", replace: "#ff0000" }]);

		expect(await studio.actions.run("clip.change", { clipId, change: { asset: { stroke: undefined } } })).toBe("Merge field: {{ BRAND }}");
		expect(saved().asset).toEqual(asset);
	});

	it("refuses `live` what a merge field holds, as `run` does", async () => {
		const clip = {
			...image({ crop: { left: "{{ EDGE }}", right: 0.1 } }),
			filters: [{ type: "brightness", value: "{{ GLOW }}" }]
		} as unknown as Clip;
		await open(clip, [
			{ find: "EDGE", replace: "0.2" },
			{ find: "GLOW", replace: "0.5" }
		]);
		const { actions } = studio;
		const [cropping, changing] = [actions.live("clip.crop"), actions.live("clip.change")];
		const filters = (...list: NonNullable<Clip["filters"]>) => ({ clipId, change: { filters: list } });
		cropping.show({ clipId, crop: { left: 0.5 } });
		const overCrop = [await cropping.commit(), await actions.run("clip.crop", { clipId, crop: { left: 0.5 } })];
		cropping.show({ clipId, crop: null });
		const cropOff = [await cropping.commit(), await actions.run("clip.crop", { clipId, crop: null })];
		changing.show(filters());
		const filtersOff = [await changing.commit(), await actions.run("clip.change", filters())];

		expect([overCrop, cropOff, filtersOff]).toEqual(["EDGE", "EDGE", "GLOW"].map(name => Array(2).fill(`Merge field: {{ ${name} }}`)));
		expect([saved(), edit.canUndo]).toEqual([clip, false]);

		await actions.run("clip.crop", { clipId, crop: { right: 0.3 } });
		await actions.run("clip.change", filters({ type: "blur", value: 2 }, clip.filters![0]));
		expect(saved()).toEqual({
			...image({ crop: { left: "{{ EDGE }}", right: 0.3 } }),
			filters: [{ type: "blur", value: 2 }, ...clip.filters!]
		});
	});

	it("refuses `live` what a plugin's wrapper refuses, and keeps the last step it took", async () => {
		await open(image());
		edit.use(
			watching("acme-limit", ({ actions }) =>
				actions.wrap<{ crop: { left: number } }>("clip.crop", next => ({
					...next,
					can: payload => (payload.crop.left > 0.5 ? "Half at most" : next.can?.(payload))
				}))
			)
		);
		const cropping = studio.actions.live("clip.crop");
		cropping.show({ clipId, crop: { left: 0.6 } });
		const refused = [await cropping.commit(), saved()];
		[0.3, 0.6].forEach(left => cropping.show({ clipId, crop: { left } }));
		const taken = [await cropping.commit(), saved()];

		expect([refused, taken]).toEqual([
			["Half at most", image()],
			[undefined, image({ crop: { left: 0.3 } })]
		]);
	});

	it("puts the clip back when a plugin goes with a `live` change open", async () => {
		await open(image());
		const cropping = studio.actions.live("clip.crop");
		cropping.show({ clipId, crop: { left: 0.3 } });
		edit.removePlugin("acme-slider");
		const gone = saved();
		cropping.show({ clipId, crop: { left: 0.4 } });

		expect([gone, saved(), edit.canUndo]).toEqual([image(), image(), false]);
	});
});
