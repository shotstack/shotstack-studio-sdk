import { Edit } from "@core/edit-session";
import type { ClipRules } from "@core/editing/clip-changes";
import type { Filter, TextStyle } from "@core/editing/look";
import type { Studio } from "@core/plugins";
import { type Clip, ClipSchema, FilterSchema, type MergeField } from "@schemas";
import * as pixi from "pixi.js";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// Pixi reports the plain text that stands in for rich text as deprecated
pixi.deprecation.quiet = true;

const image = (more: object = {}) => ({ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 5, ...more }) as Clip;
const words = (more: object = {}) => image({ asset: { type: "rich-text", text: "Hi", ...more } });
const captions = (more: object = {}) => image({ asset: { type: "rich-caption", src: "alias://said", ...more } });
const drawing = (src: string) => image({ asset: { type: "svg", src } });
const square = (fill: string, stroke: string) => `<svg><rect fill="${fill}" style="stroke: ${stroke}; stroke-width: 2"/></svg>`;

const NAMED: Filter = { type: "grade", exposure: 0.3 };
const contrast = (value: number): Filter => ({ type: "contrast", value });
/** A list that starts with this grade starts with a named look of two. */
const named = (filters: readonly Filter[]) => (JSON.stringify(filters[0]) === JSON.stringify(NAMED) ? 2 : 0);

const gradient = {
	type: "linear" as const,
	angle: 180,
	stops: [
		{ offset: 0, color: "#ffd76a" },
		{ offset: 1, color: "#ff3d77" }
	]
};
const line = (width: number, color: string) => ({ width, color, opacity: 1 });
const CAPTIONS: TextStyle[] = [
	{
		font: { family: "Open Sans", weight: 600, color: "#ffffff", opacity: 1 },
		background: { color: "#000000", opacity: 0.7, borderRadius: 16 },
		padding: 16,
		animation: { style: "none" }
	},
	{
		font: { family: "Work Sans", weight: 700, color: "#ffffff", opacity: 1 },
		active: { font: { color: "#0f1015", background: "#e4ff3c" }, stroke: "none" },
		stroke: line(3, "#0f1015"),
		animation: { style: "highlight" }
	},
	{
		font: { family: "Montserrat", weight: 900, color: "#ffffff", opacity: 1 },
		style: { textTransform: "uppercase" },
		active: { font: { color: "#ffd84d" } },
		animation: { style: "pop" }
	},
	{
		font: { family: "Open Sans", weight: 700, color: "#ffffff", opacity: 1 },
		shadow: { offsetX: 0, offsetY: 4, blur: 12, color: "#000000", opacity: 0.6 },
		animation: { style: "fade" }
	}
];
const WORDS: TextStyle[] = [
	{ font: { color: "#ffffff", opacity: 0 }, stroke: line(1, "#ffffff") },
	{ font: { color: "#ffd400", opacity: 1 }, shadow: { offsetX: 2, offsetY: 2, blur: 1, color: "#d9203c", opacity: 1 } },
	{ font: { color: "#111418", opacity: 1 }, background: { color: "#e4ff3c", opacity: 1, borderRadius: 1, wrap: true }, padding: 6 },
	{ font: { color: "#ffd76a", opacity: 1 }, style: { gradient } },
	{ font: { opacity: 0 } }
];

describe("clip looks", () => {
	let edit: Edit;
	let studio: Studio;
	/** The first clip of each track */
	let ids: string[];

	async function open(clips: Clip[], merge: MergeField[] = []): Promise<void> {
		edit?.dispose();
		edit = new Edit({
			timeline: { tracks: clips.map(clip => ({ clips: [clip] })) },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" },
			merge
		});
		await edit.load();
		ids = clips.map((_, track) => edit.getClipId(track, 0)!);
		studio = edit.use<Studio>({ name: "acme-looks", setup: given => given });
	}
	/** As it is saved */
	const saved = (track = 0): Clip => JSON.parse(JSON.stringify(edit.getEdit().timeline.tracks[track].clips[0]));
	/** Runs an action on the first clip */
	const run = (name: string, payload: object = {}) => studio.actions.run(name, { clipId: ids[0], ...payload });
	const copy = (from: string | Clip, to: number, only?: string) => studio.actions.run("clip.copyLook", { clipIds: [ids[to]], from, only });
	const setRules = (name: string, rules: ClipRules) => edit.use({ name, setup: ({ clips }) => clips.setRules(rules) });

	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("puts a named look on and takes it off around the clip's own filters, and an adjustment leaves it alone", async () => {
		await open([image({ filter: "boost", filters: [NAMED, contrast(1.2), contrast(0.8)] })]);
		setRules("acme-names", { named });

		await run("clip.adjust", { type: "contrast", value: 0.5 });
		expect(saved().filters).toEqual([NAMED, contrast(1.2), contrast(0.5)]);
		await run("clip.adjust", { type: "contrast", value: 1 });
		expect(saved().filters).toEqual([NAMED, contrast(1.2)]);
		await run("clip.adjust", { type: "blur", value: 3 });
		await run("clip.filter", { filters: null });
		expect(saved()).toEqual(image({ filters: [{ type: "blur", value: 3 }] }));

		const choosing = studio.actions.live("clip.filter");
		[0.5, 1.2].forEach(value => choosing.show({ clipId: ids[0], filters: [NAMED, contrast(value)] }));
		await choosing.commit();
		expect(saved().filters).toEqual([NAMED, contrast(1.2), { type: "blur", value: 3 }]);
	});

	it("takes a filter away with its last value, unless it stays for a keyframe", async () => {
		const shadows = [{ from: 0, to: 0.4, start: 0, length: 5 }];
		const sharpen = { type: "sharpen", value: 5, radius: 2 };
		await open([image({ filters: [{ type: "grade", tint: 0.2, shadows }, sharpen] })]);

		await run("clip.adjust", { type: "sharpen", value: 0 });
		await run("clip.adjust", { type: "grade", key: "tint", value: 0 });
		expect(saved().filters).toEqual([{ type: "grade", shadows }]);
		await run("clip.adjust", { type: "hue", value: 0, stays: true });
		expect(saved().filters).toEqual([
			{ type: "grade", shadows },
			{ type: "hue", value: 0 }
		]);
		const reset = [{ type: "grade", key: "tint" }, { type: "grade", key: "shadows" }, { type: "hue" }, { type: "contrast" }];
		expect(await run("clip.adjust", { reset })).toBeUndefined();
		expect(saved()).toEqual(image());
	});

	it("puts one look of words in place of another, and shows a color on words with a gradient or only an outline", async () => {
		const font = { family: "Open Sans", size: 40, color: "#ffffff", opacity: 0 };
		const worn = words({ font, stroke: line(2, "#000000"), style: { gradient, textTransform: "uppercase" } });
		await open([worn]);

		await run("clip.color", { color: "#00ff00" });
		const green = { ...font, color: "#00ff00" };
		expect(saved()).toEqual(words({ font: green, stroke: line(2, "#00ff00"), style: { textTransform: "uppercase" } }));
		await edit.undo();
		await run("clip.style", { style: { shadow: { blur: 4 }, font: { color: "#ff0000" } } });
		expect(saved()).toEqual(words({ font: { ...font, color: "#ff0000", opacity: 1 }, shadow: { blur: 4 }, style: { textTransform: "uppercase" } }));
		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).not.toHaveProperty("stroke.width");
	});

	it("changes nothing where two clips look the same, however each is written", async () => {
		const font = { family: "Open Sans", size: 40, color: "#ffffff" };
		await open([words({ font, shadow: { blur: 4, color: "#000000" } }), words({ shadow: { color: "#000000", blur: 4 }, font })]);
		expect([await copy(ids[0], 1), edit.canUndo]).toEqual(["Nothing changed", false]);
	});

	it("keeps words and captions as the format has them in every look", async () => {
		jest.spyOn(console, "error").mockImplementation(); // No captions load here
		await open([...WORDS.map(words), ...CAPTIONS.map(captions)]);
		const styling = studio.actions.live("clip.style");
		const wear = (looks: TextStyle[], first: number) =>
			looks.forEach((_from, index) =>
				looks.forEach(style => {
					styling.show({ clipId: ids[first + index], style });
					const { asset } = saved(first + index);
					const others = ["stroke", "shadow", "background", "padding", "active"].filter(part => !(part in style));
					expect(ClipSchema.safeParse(saved(first + index)).error).toBeUndefined();
					expect(asset).toMatchObject(style);
					expect(others.filter(part => part in asset)).toEqual([]);
				})
			);
		wear(WORDS, 0);
		wear(CAPTIONS, WORDS.length);

		// Hollow words show no gradient
		styling.show({ clipId: ids[3], style: WORDS[4] });
		expect(saved(3)).toEqual(words({ font: { color: "#ffd76a", opacity: 0 } }));
		styling.cancel();
	});

	it("copies a look whole or in part, between clips of one family", async () => {
		jest.spyOn(console, "warn").mockImplementation(); // No video loads here
		const own = [{ type: "negative" }, contrast(2)];
		const still = image({ asset: { type: "video", src: "https://example.com/a.mp4" }, filters: own });
		const film = { ...still, effect: "zoomIn" as const };
		const look = { filters: [NAMED, contrast(1.2), contrast(0.8)], opacity: 0.5, blendMode: "multiply", transition: { in: "fade" } };
		const sound = image({ asset: { type: "audio", src: "https://example.com/a.mp3" } });
		await open([image(look), film, words({ font: { size: 40 } }), words({ font: { size: 20, weight: 700 }, padding: 4 }), sound]);
		setRules("acme-names", { named });
		const after = async (only?: string, from: string | Clip = ids[0]) => {
			await copy(from, 1, only);
			const now = saved(1);
			await edit.undo();
			return now;
		};

		expect(await after("adjustments")).toEqual({ ...film, filters: [{ type: "negative" }, contrast(0.8)] });
		expect(await after("motion")).toEqual({ ...still, transition: { in: "fade" } });
		const once = saved();
		await run("clip.change", { change: { opacity: 1 } });
		expect(await after(undefined, once)).toEqual({ ...still, ...look });
		await copy(ids[2], 3);
		expect(saved(3)).toEqual(words({ font: { size: 40 } }));
		expect([await copy(ids[0], 2), await copy(ids[0], 4), await copy("gone", 1)]).toEqual([
			"These clips can't share a look",
			"These clips can't share a look",
			"Choose a clip to copy the look of"
		]);
	});

	it("offers every filter of the format, each ready-made look by its name", async () => {
		await open([image()]);
		const { input } = studio.actions.list().find(({ name }) => name === "clip.filter")!;
		const names = FilterSchema.options.flatMap(({ shape }) => shape.type.options);
		expect(names).toContain("noir");
		names.forEach(name => expect(JSON.stringify(input)).toContain(`"${name}"`));
	});

	it("counts every filter as the clip's own without the rule", async () => {
		const logged = jest.spyOn(console, "error").mockImplementation();
		await open([image({ filters: [NAMED, contrast(1.2), contrast(0.8)] })]);
		const all = saved().filters;
		/** What stays as a named look goes */
		const left = () => {
			const clearing = studio.actions.live("clip.filter");
			clearing.show({ clipId: ids[0], filters: null });
			const { filters } = saved();
			clearing.cancel();
			return filters;
		};

		expect(left()).toEqual(all);
		setRules("acme-names", { named });
		expect(left()).toEqual([contrast(0.8)]);
		setRules("acme-other", {});
		expect(left()).toEqual(all);
		edit.removePlugin("acme-other");
		expect(left()).toEqual([contrast(0.8)]);
		edit.removePlugin("acme-names");
		expect(left()).toEqual(all);

		const throws = () => {
			throw new Error("No looks");
		};
		[throws, () => 4, () => -1, () => 0.5].forEach((rule, index) => {
			setRules(`acme-wrong-${index}`, { named: rule });
			expect([left(), left()]).toEqual([all, all]);
		});
		expect(logged.mock.calls.map(([name]) => name)).toEqual([0, 1, 2, 3].map(index => `[acme-wrong-${index}]`));
	});

	it("keeps the merge fields it doesn't mean to change, copies those of another clip, and is refused where it would drop one", async () => {
		const field = (find: string, replace: string) => ({ find, replace });
		const text = { text: "Hi {{ NAME }}", font: { size: 40 } };
		const glow = { type: "brightness", value: "{{ GLOW }}" };
		await open(
			[words(text), words({ stroke: { width: 2, color: "{{ BRAND }}" } }), image({ filters: [contrast(2), glow] }), image()],
			[field("NAME", "Bo"), field("BRAND", "#ff0000"), field("GLOW", "0.5")]
		);
		const [, , picture] = ids;

		await run("clip.style", { style: { stroke: line(3, "#000000") } });
		expect(saved()).toEqual(words({ ...text, stroke: line(3, "#000000") }));
		const outlined = saved(1);
		expect(await run("clip.style", { clipId: ids[1], style: { shadow: { blur: 4 } } })).toBe("Merge field: {{ BRAND }}");
		expect(await copy(ids[0], 1)).toBe("Merge field: {{ BRAND }}");
		expect(saved(1)).toEqual(outlined);
		await copy(ids[1], 0);
		expect(saved()).toEqual(words({ text: "Hi {{ NAME }}", stroke: { width: 2, color: "{{ BRAND }}" } }));

		await run("clip.adjust", { clipId: picture, type: "contrast", value: 1 });
		expect(saved(2).filters).toEqual([glow]);
		expect(await run("clip.adjust", { clipId: picture, type: "brightness", value: 0 })).toBe("Merge field: {{ GLOW }}");
		await copy(picture, 3);
		expect(saved(3).filters).toEqual([glow]);
		await run("merge.set", { find: "GLOW", replace: "0.2" });
		expect(studio.clips.resolved(ids[3])?.filters).toEqual([{ type: "brightness", value: 0.2 }]);
	});

	it("tells the one color of words or a drawing, and gives it another", async () => {
		jest.spyOn(console, "error").mockImplementation(); // No drawings load here
		await open(
			[
				words({ font: { color: "{{ BRAND }}" } }),
				drawing(square("HSL(0 100% 50%)", "none")),
				drawing(square("#ff0000", "hsl(0 100% 50%)")),
				image(),
				drawing(square("{{ BRAND }}", "none"))
			],
			[{ find: "BRAND", replace: "#ff0000" }]
		);
		const color = (track: number) => studio.clips.describe(ids[track])?.color;
		const paint = (track: number) => studio.actions.run("clip.color", { clipId: ids[track], color: "#0000ff" });

		expect(ids.map((_, track) => color(track))).toEqual(["#ff0000", "hsl(0 100% 50%)", null, null, "#ff0000"]);
		expect([await paint(0), await paint(1), await paint(2), await paint(3), await paint(4)]).toEqual([
			"Merge field: {{ BRAND }}",
			undefined,
			"This clip has no single colour",
			"This clip has no single colour",
			"Merge field: {{ BRAND }}"
		]);
		expect(saved(1)).toEqual(drawing(square("#0000ff", "none")));
	});

	it("tells the color an icon is drawn in, or null where a drawing's paint isn't a color", async () => {
		jest.spyOn(console, "error").mockImplementation(); // No drawings load here
		const icon = (color: string) => drawing(`<svg><path fill="${color}" stroke="transparent"><animate fill="freeze"/></path></svg>`);
		await open([icon("currentColor"), drawing(square("url(#a)", "url(#a)"))]);

		expect(ids.map(clipId => studio.clips.describe(clipId)?.color)).toEqual(["#000000", null]);
		await run("clip.color", { color: "#0000ff" });
		expect(saved()).toEqual(icon("#0000ff"));
	});

	it("gives words and a drawing a color, and nothing else", async () => {
		jest.spyOn(console, "error").mockImplementation(); // No drawings load here
		const clips = [words({ font: { color: "#ff0000" } }), drawing(square("#ff0000", "none"))];
		await open(clips);
		const paint = (payload: object) => Promise.all(ids.map(clipId => run("clip.color", { clipId, ...payload })));

		const wrong = ["none", "", '#ff0000" onload="a()', '{{ A }}" onload="a()'].map(color => paint({ color }));
		expect((await Promise.all(wrong)).flat()).toEqual(Array(8).fill("Give a colour such as #ff8800"));
		expect(ids.map(clipId => studio.actions.can("clip.color", { clipId }))).toEqual([undefined, undefined]);
		expect(await paint({})).toEqual(["Nothing changed", "Nothing changed"]);
		expect([saved(0), saved(1)]).toEqual(clips);
	});
});
