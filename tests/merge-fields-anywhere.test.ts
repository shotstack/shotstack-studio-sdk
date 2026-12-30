import { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import { getNestedValue } from "@core/shared/utils";
import type { Clip, EditConfig, ResolvedClip, Track } from "@schemas";
import * as pixi from "pixi.js";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// Pixi reports the plain text that stands in for rich text as deprecated
pixi.deprecation.quiet = true;

const image = (more: object = {}) => ({ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 2, ...more }) as Clip;
const template = (fields: Record<string, unknown>, clips: Clip[], more: object = {}) =>
	({
		timeline: { tracks: [{ clips }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" },
		merge: Object.entries(fields).map(([find, replace]) => ({ find, replace })),
		...more
	}) as EditConfig;

describe("merge fields on any value", () => {
	let edit: Edit;
	let studio: Studio;
	const open = async (given: EditConfig) => {
		edit = new Edit(given);
		await edit.load();
		edit.use({
			name: "acme-fields",
			setup: with_ => {
				studio = with_;
			}
		});
	};
	const shown = (...paths: string[]) =>
		paths.map(path =>
			getNestedValue(
				edit.getResolvedEdit().timeline.tracks.flatMap(({ clips }) => clips),
				path
			)
		);

	afterEach(() => edit?.dispose());

	it("plays an edit with their values, and saves it with its placeholders", async () => {
		const given = template({ FIT: "contain", MOVE: "fade", OVER: true, UPSIDE: "false", CASE: "uppercase", EASE: "easeIn" }, [
			image({
				fit: "{{ FIT }}",
				transition: { in: "{{ MOVE }}", out: "{{ MOVE }}Slow" },
				transform: { flip: { horizontal: "{{ OVER }}", vertical: "{{ UPSIDE }}" } },
				scale: [{ from: 1, to: 2, start: 0, length: 1, interpolation: "bezier", easing: "{{ EASE }}" }]
			}),
			{ asset: { type: "rich-text", text: "Hi", style: { textTransform: "{{ CASE }}" } }, start: 2, length: 2 } as unknown as Clip
		]);
		await open(given);
		const saved = edit.getEdit();
		await edit.loadEdit(given);

		expect(shown("0.fit", "0.transition", "0.transform.flip", "0.scale.0.easing", "1.asset.style.textTransform")).toEqual([
			"contain",
			{ in: "fade", out: "fadeSlow" },
			{ horizontal: true, vertical: false },
			"easeIn",
			"uppercase"
		]);
		expect([saved, edit.getEdit(), edit.validateEdit(given).valid]).toEqual([given, given, true]);
	});

	it("refuses a value the property can't take, by name", async () => {
		const wrong = template({ FIT: "stretch" }, [image({ fit: "{{ FIT }}" })]);
		expect(() => new Edit(wrong)).toThrow(/expected one of \\"cover\\"/);
		await open(template({ FIT: "stretch" }, [image()]));

		expect(edit.validateEdit(wrong).errors).toEqual([{ path: "timeline.tracks.0.clips.0.fit", message: expect.stringContaining('"cover"') }]);
		expect(await studio.actions.run("clip.change", { clipId: edit.getClipId(0, 0)!, change: { fit: "{{ FIT }}" as "cover" } })).toBe(
			"fit can't take this value: choose cover, contain, crop or none"
		);
		// It has a value, and the action takes none by name
		expect(studio.actions.can("output.set", { format: "{{ FIT }}" })).toBe("format takes a value, not a merge field");
	});

	it("reads the fields once, however many values they fill", async () => {
		await open(template({}, [image()]));
		const reads = (count: number) => {
			let read = 0;
			const field = {
				find: "FIT",
				get replace() {
					read += 1;
					return "contain";
				}
			};
			const clips = Array.from({ length: count }, (_, at) => image({ start: at * 2, fit: "{{ FIT }}" }));
			expect(edit.validateEdit({ ...template({}, clips), merge: [field] }).valid).toBe(true);
			return read;
		};
		expect(reads(5)).toBe(reads(1));
	});

	it("opens an edit whose fields are still blank", async () => {
		const given = template({ PHOTO: "", FADE: "", FIT: "cover" }, [
			image({ asset: { type: "image", src: "{{ PHOTO }}" }, opacity: "{{ FADE }}", scale: "{{ LATER }}", fit: "{{ FIT }}" })
		]);
		Object.assign(given.timeline, { background: "{{ FADE }}", soundtrack: { src: "{{ PHOTO }}" } });
		await open(given);

		expect([edit.getEdit(), ...shown("0.fit")]).toEqual([given, "cover"]);
	});

	it("takes one with every clip and track that is added or changed", async () => {
		await open(template({ FIT: "contain" }, [image()]));
		const clip = (start: number) => image({ start, fit: "{{ FIT }}" });
		const clipId = edit.getClipId(0, 0)!;

		await edit.addClip(0, clip(2));
		await edit.addClipFromJson(JSON.stringify(clip(4)), { trackIndex: 0 });
		await edit.addTrack(1, { clips: [clip(0)] } as Track);
		await edit.addTracksFromJson(JSON.stringify({ clips: [clip(0)] }), { start: 0 as never });
		await studio.actions.run("clip.add", { clip: clip(6), trackIndex: 1 });
		await studio.actions.run("clip.insert", { clips: [clip(0)], at: 0 });
		const transaction = studio.actions.beginTransaction();
		const taken = transaction.update(clipId, { fit: "{{ FIT }}" } as unknown as Partial<Clip>);
		await transaction.commit();

		const fits = [edit.getEdit(), edit.getResolvedEdit()].map(({ timeline }) =>
			timeline.tracks.flatMap(({ clips }) => (clips as Array<Clip | ResolvedClip>).map(({ fit }) => fit))
		);
		expect([taken, ...fits]).toEqual([true, Array(7).fill("{{ FIT }}"), Array(7).fill("contain")]);
	});

	it("still changes a clip that `merge.bind` put one on, and opens what is saved", async () => {
		await open(template({}, [image()]));
		const clipId = edit.getClipId(0, 0)!;
		const { actions } = studio;
		const bound = [
			await actions.run("merge.bind", { clipId, path: "transition.in", find: "MOVE", replace: "fade" }),
			await actions.run("merge.bind", { clipId, path: "transform.flip.horizontal", find: "OVER", replace: "true" })
		];
		const changed = [
			await actions.run("clip.change", { clipId, change: { opacity: 0.5 } }),
			await actions.run("merge.set", { find: "OVER", replace: "false" })
		];
		await edit.updateClip(0, 0, { ...edit.getResolvedClip(0, 0), scale: 2 } as Partial<Clip>);
		const saved = edit.getEdit();

		expect([bound, changed]).toEqual([
			[undefined, undefined],
			[undefined, undefined]
		]);
		expect(saved.timeline.tracks[0].clips).toEqual([
			image({ opacity: 0.5, scale: 2, transition: { in: "{{ MOVE }}" }, transform: { flip: { horizontal: "{{ OVER }}" } } })
		]);
		edit.dispose();
		await open(saved);
		expect(shown("0.transition.in", "0.transform.flip.horizontal")).toEqual(["fade", false]);
	});

	it("shows the output and the background with their values, and saves them with their placeholders", async () => {
		const given = template({ KIND: "mp4", RATE: 30, SHAPE: "9:16", SIZE: "1080", HUSH: "true", BACK: "#112233" }, [image()], {
			output: {
				format: "{{ KIND }}",
				fps: "{{ RATE }}",
				resolution: "{{ SIZE }}",
				aspectRatio: "{{ SHAPE }}",
				mute: "{{ HUSH }}",
				destinations: [{ provider: "s3", options: { region: "us-east-1", bucket: "clips", prefix: "{{ RATE }}" } }]
			}
		});
		Object.assign(given.timeline, { background: "{{ BACK }}", cache: "{{ HUSH }}" });
		await open(given);
		const settings = () => [edit.getOutputSize(), edit.getOutputFps(), edit.getOutputFormat(), edit.getTimelineBackground()];
		const opened = settings();
		await edit.loadEdit(structuredClone(given));
		await edit.setOutputFormat("gif");
		await edit.setTimelineBackground("#ffffff");
		await edit.setOutputFps(25);
		await edit.setOutputDestinations([]);
		await edit.undo();
		await edit.undo();
		await edit.undo();
		await edit.undo();
		await edit.setOutputDestinations(edit.getOutputDestinations());

		expect([opened, settings()]).toEqual(Array(2).fill([{ width: 1080, height: 1920 }, 30, "mp4", "#112233"]));
		expect([edit.getResolvedEdit().output.mute, edit.getEdit()]).toEqual([true, given]);
		expect(() => new Edit({ ...given, merge: given.merge!.map(field => (field.find === "RATE" ? { ...field, replace: 31 } : field)) })).toThrow(
			/fps/
		);
	});

	it("follows a field of the output as its value changes", async () => {
		const given = template({ SIZE: "hd", BACK: "#112233" }, [image({ asset: { type: "rich-text", text: "In {{ SIZE }}" } })], {
			output: { format: "mp4", resolution: "{{ SIZE }}" }
		});
		Object.assign(given.timeline, { background: "{{ BACK }}" });
		await open(given);
		const { actions } = studio;
		const resized = jest.fn();
		edit.events.on("output:resized", resized);
		const sizes = [edit.getOutputSize()];
		await actions.run("merge.set", { find: "SIZE", replace: "1080" });
		sizes.push(edit.getOutputSize());
		await edit.undo();
		sizes.push(edit.getOutputSize());

		expect(sizes.map(({ height }) => height)).toEqual([720, 1080, 720]);
		expect(resized.mock.calls).toEqual([[{ width: 1920, height: 1080 }], [{ width: 1280, height: 720 }]]);
		await actions.run("merge.set", { find: "BACK", replace: "#ffffff" });
		expect(edit.getTimelineBackground()).toBe("#ffffff");
		expect([
			await actions.run("merge.set", { find: "SIZE", replace: "huge" }),
			await actions.run("merge.remove", { find: "SIZE" }),
			await actions.run("merge.remove", { find: "BACK" })
		]).toEqual([
			"output.resolution can't take this value",
			"The output or the timeline still uses SIZE. Change that setting first",
			"The output or the timeline still uses BACK. Change that setting first"
		]);
		await actions.run("merge.unbind", { clipId: edit.getClipId(0, 0)!, path: "asset.text" });
		expect([edit.getEdit().output.resolution, edit.getOutputSize().height]).toEqual(["{{ SIZE }}", 720]);
	});

	it("is 1280 by 720 while a field leaves no size to draw", async () => {
		const text = { asset: { type: "rich-text", text: "Hi" }, start: 0, length: 2 } as unknown as Clip;
		const given = template({ WIDE: "", HIGH: 1080 }, [text], { output: { format: "mp4", size: { width: "{{ WIDE }}", height: "{{ HIGH }}" } } });
		await open(given);
		const sizes = (width: number, height: number) => Array(2).fill({ width, height });
		const sizesAt = async (replace: string) => {
			await studio.actions.run("merge.set", { find: "WIDE", replace });
			return [edit.getOutputSize(), edit.getPlayerClip(0, 0)!.getSize()];
		};

		expect(await sizesAt("")).toEqual(sizes(1280, 720));
		expect(await sizesAt("1920")).toEqual(sizes(1920, 1080));
		expect([await sizesAt(""), await sizesAt("abc"), await sizesAt("0")]).toEqual(Array(3).fill(sizes(1280, 720)));
		expect(await sizesAt("640")).toEqual(sizes(640, 1080));

		await edit.loadEdit(template({}, [text], { output: { format: "mp4", size: { width: 1080, height: 1920 } } }));
		await edit.loadEdit(given);
		expect(edit.getOutputSize()).toEqual({ width: 1280, height: 720 });
	});
});
