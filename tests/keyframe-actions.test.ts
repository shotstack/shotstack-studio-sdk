import { Edit } from "@core/edit-session";
import type { StudioActions, StudioKeyframes } from "@core/plugins";
import { sec } from "@core/timing/types";
import type { Tween } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const linear = (from: number, to: number, start: number, length: number): Tween => ({ from, to, start, length, interpolation: "linear" });
const hold = (value: number, start: number, length: number): Tween => ({ from: value, to: value, start, length, interpolation: "constant" });

describe("keyframe actions", () => {
	let edit: Edit;
	let clipId: string;

	async function load(clip: Record<string, unknown> = {}): Promise<void> {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 2, ...clip }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 30 },
			merge: [{ find: "OPACITY", replace: "0.5" }]
		});
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
	}

	const clip = () => edit.getEdit().timeline.tracks[0].clips[0];

	const reader = () => edit.use<StudioKeyframes>({ name: "acme-reader", setup: ({ clips }) => clips.keyframes });

	/** A plugin showing the times of one property's keyframes */
	function experience(name: string, path: string) {
		let shown: number[] | null = null;
		let actions!: StudioActions;
		edit.use({
			name,
			setup: ({ clips: { keyframes: data }, actions: given }) => {
				actions = given;
				const show = () => {
					shown = data.get(clipId, path)?.map(({ time }) => time) ?? null;
				};
				data.on(show);
				show();
			}
		});
		const payload = (rest: object) => ({ clipId, path, ...rest });
		return {
			shown: () => shown,
			can: (action: string, rest: object) => actions.can(action, payload(rest)),
			run: (action: string, rest: object) => actions.run(action, payload(rest))
		};
	}

	afterEach(() => edit.dispose());

	it("adds position keyframes through its actions, holding them in the clip's own fields with one undo each", async () => {
		await load();
		const timeline = experience("acme-timeline", "offset.x");

		await timeline.run("keyframe.add", { time: 0, value: 0.2 });
		const first = [clip().offset, timeline.shown()];
		await timeline.run("keyframe.add", { time: 1.01, value: 0.5 });
		const second = [clip().offset, timeline.shown()];
		await edit.undo();

		expect([first, second, [clip().offset, timeline.shown()]]).toEqual([
			[{ x: 0.2 }, [0]],
			[{ x: [linear(0.2, 0.5, 0, 1), hold(0.5, 1, 1)] }, [0, 1]],
			[{ x: 0.2 }, []]
		]);
	});

	it("lets two experiences edit the same keyframes, each showing the other's changes", async () => {
		await load();
		const timeline = experience("acme-timeline", "opacity");
		const panel = experience("acme-panel", "opacity");
		const seen: unknown[] = [];
		const both = () => seen.push([timeline.shown(), panel.shown()]);

		await timeline.run("keyframe.add", { time: 0 });
		both();
		await panel.run("keyframe.add", { time: 1, value: 0.5 });
		both();
		await timeline.run("keyframe.move", { time: 1, to: 1.49 });
		both();
		await panel.run("keyframe.remove", { time: 0 });
		both();
		edit.removePlugin("acme-panel");
		await timeline.run("keyframe.add", { time: 1 });
		both();

		expect([seen, clip().opacity]).toEqual([
			[
				[[0], [0]],
				[
					[0, 1],
					[0, 1]
				],
				[
					[0, 1.5],
					[0, 1.5]
				],
				[[], []],
				[[1], []]
			],
			0.5
		]);
	});

	it("sets a keyframe where the property has any, a first one that waits included", async () => {
		await load();
		const slider = experience("acme-slider", "opacity");
		await slider.run("keyframe.add", { time: 0 });
		await slider.run("keyframe.set", { value: 0.5, time: 1 });
		const second = clip().opacity;
		edit.seek(sec(1.5));
		await slider.run("keyframe.set", { value: 0.2 });
		const playhead = [clip().opacity, slider.shown()];
		edit.seek(sec(1));
		await slider.run("keyframe.set", { value: 0.8 });

		expect([second, playhead, clip().opacity]).toEqual([
			[linear(1, 0.5, 0, 1), hold(0.5, 1, 1)],
			[
				[linear(1, 0.5, 0, 1), linear(0.5, 0.2, 1, 0.5), hold(0.2, 1.5, 0.5)],
				[0, 1, 1.5]
			],
			[linear(1, 0.8, 0, 1), linear(0.8, 0.2, 1, 0.5), hold(0.2, 1.5, 0.5)]
		]);
	});

	it("sets the plain value where the property has no keyframes, and asks the action it runs", async () => {
		const gaps = [linear(0, 1, 0, 0.5), linear(1, 0, 1, 1)];
		await load({ scale: gaps, filters: [{ type: "blur", value: 9 }] });
		const slider = experience("acme-slider", "opacity");
		await slider.run("keyframe.set", { value: 0.5, time: 1 });
		const filters = [{ type: "blur", value: 2 }];
		await experience("acme-list", "filters").run("keyframe.set", { value: filters });
		expect([clip().opacity, slider.shown(), clip().filters]).toEqual([0.5, [], filters]);

		expect(await experience("acme-zoom", "scale").run("keyframe.set", { value: 2 })).toBe("This animation can be previewed but not edited");
		expect(clip().scale).toEqual(gaps);
		edit.use({
			name: "acme-lock",
			setup: ({ actions }) => ["clip.set", "keyframe.add"].forEach(name => actions.wrap(name, next => ({ ...next, can: () => `No ${name}` })))
		});
		expect(["opacity", "scale"].map(path => experience(`acme-${path}`, path).can("keyframe.set", { value: 1 }))).toEqual([
			"No clip.set",
			"No keyframe.add"
		]);
	});

	it("sets a keyframe at the clip's nearest end while the playhead is outside it", async () => {
		await load({ start: 1, opacity: [linear(1, 0.5, 0, 1), hold(0.5, 1, 1)] });
		await edit.addTrack(1, { clips: [{ asset: { type: "image", src: "https://example.com/b.jpg" }, start: 0, length: 9 }] });
		const slider = experience("acme-slider", "opacity");
		await slider.run("keyframe.set", { value: 0.9 });
		edit.seek(sec(8));
		await slider.run("keyframe.set", { value: 0.1 });

		expect(clip().opacity).toEqual([linear(0.9, 0.5, 0, 1), linear(0.5, 0.1, 1, 1)]);
	});

	it("moves and removes a first keyframe, which the template doesn't hold", async () => {
		await load();
		const timeline = experience("acme-timeline", "opacity");
		const shown: unknown[] = [];

		await timeline.run("keyframe.add", { time: 0.01 });
		shown.push(timeline.shown());
		await timeline.run("keyframe.move", { time: 0, to: 0.49 });
		shown.push(timeline.shown());
		await timeline.run("keyframe.remove", { time: 0.5 });
		shown.push(timeline.shown());

		expect([shown, clip().opacity]).toEqual([[[0], [0.5], []], undefined]);
	});

	it("keeps a first keyframe while the playhead moves, and tells experiences when the selection forgets it", async () => {
		await load();
		const timeline = experience("acme-timeline", "opacity");
		await timeline.run("keyframe.add", { time: 0.5 });
		edit.seek(1);
		const kept = timeline.shown();
		edit.selectClip(0, 0);

		expect([kept, timeline.shown()]).toEqual([[0.5], []]);
	});

	it.each([
		["the edit loads", async () => edit.loadEdit(edit.getEdit())],
		[
			"the property animates by other means",
			async () => {
				await edit.updateClipById(clipId, { opacity: [linear(1, 0, 0, 2)] });
				await edit.undo();
			}
		],
		["a merge field takes the property", async () => edit.actions.run("merge.bind", { clipId, path: "opacity", find: "OPACITY" })],
		["the selection changes", async () => edit.selectClip(0, 0)]
	])("forgets a first keyframe once %s", async (_when, then) => {
		await load();
		const data = reader();
		await experience("acme-timeline", "opacity").run("keyframe.add", { time: 0.5 });
		const before = data.get(clipId, "opacity");
		await then();

		expect([before, data.get(clipId, "opacity")]).toEqual([[{ time: 0.5, value: 1 }], []]);
	});

	it.each([
		["a merge field holds the property", { opacity: "{{ OPACITY }}" }, "keyframe.add", { time: 0 }, "Merge field: {{ OPACITY }}"],
		[
			"Studio didn't write its tweens",
			{ opacity: [{ from: 0, to: 1, start: 0, length: 2, interpolation: "bezier" }] },
			"keyframe.add",
			{ time: 0 },
			"This animation can be previewed but not edited"
		],
		[
			"a merge field sits inside its tweens",
			{ opacity: [{ from: "{{ OPACITY }}", to: 1, start: 0, length: 2, interpolation: "linear" }] },
			"keyframe.add",
			{ time: 1 },
			"This animation can be previewed but not edited"
		],
		["the time is past the clip", {}, "keyframe.add", { time: 3 }, "Keyframes sit within the clip"],
		["the value isn't a number", {}, "keyframe.add", { time: 0, value: Number.NaN }, "A keyframe's value is a number"],
		["the clip is gone", {}, "keyframe.add", { time: 0, clipId: "gone" }, "No clip with that id"],
		[
			"the move would leave the clip",
			{ opacity: [linear(1, 0.5, 0, 1), hold(0.5, 1, 1)] },
			"keyframe.move",
			{ time: 0, to: 3 },
			"Keyframes sit within the clip"
		],
		["no keyframe sits there", {}, "keyframe.remove", { time: 0 }, "No keyframe at that time"],
		[
			"no keyframe sits there to ease",
			{ opacity: [linear(1, 0.5, 0, 1), hold(0.5, 1, 1)] },
			"keyframe.ease",
			{ time: 0.5 },
			"No keyframe at that time"
		],
		[
			"no keyframe follows",
			{ opacity: [linear(1, 0.5, 0, 1), hold(0.5, 1, 1)] },
			"keyframe.ease",
			{ time: 1, easing: "ease" },
			"No keyframe after this one"
		],
		[
			"the template has no such easing",
			{ opacity: [linear(1, 0.5, 0, 1), hold(0.5, 1, 1)] },
			"keyframe.ease",
			{ time: 0, easing: "wobble" },
			"Unknown easing"
		],
		[
			"another keyframe sits where it would go",
			{ opacity: [linear(1, 0.5, 0, 1), hold(0.5, 1, 1)] },
			"keyframe.move",
			{ time: 0, to: 1 },
			"Another keyframe sits there"
		],
		[
			"the one left would sit past the trimmed end",
			{ length: 1, opacity: [linear(1, 0.5, 0, 1.5)] },
			"keyframe.remove",
			{ time: 0 },
			"Extend the clip before removing this keyframe"
		]
	])("refuses when %s", async (_when, props, action, rest, reason) => {
		await load(props);

		expect(experience("acme-timeline", "opacity").can(action, rest)).toBe(reason);
	});

	it("eases between two keyframes in the clip's own fields, keeping the easing as the keyframe moves", async () => {
		await load();
		const timeline = experience("acme-timeline", "offset.x");
		await timeline.run("keyframe.add", { time: 0, value: 0.2 });
		await timeline.run("keyframe.add", { time: 1, value: 0.5 });
		await timeline.run("keyframe.ease", { time: 0, easing: "easeOut" });
		const eased = clip().offset;
		await timeline.run("keyframe.move", { time: 0, to: 0.5 });
		const moved = clip().offset;
		await timeline.run("keyframe.ease", { time: 0.5 });

		expect([eased, moved, clip().offset]).toEqual([
			{ x: [{ from: 0.2, to: 0.5, start: 0, length: 1, interpolation: "bezier", easing: "easeOut" }, hold(0.5, 1, 1)] },
			{ x: [hold(0.2, 0, 0.5), { from: 0.2, to: 0.5, start: 0.5, length: 0.5, interpolation: "bezier", easing: "easeOut" }, hold(0.5, 1, 1)] },
			{ x: [hold(0.2, 0, 0.5), linear(0.2, 0.5, 0.5, 0.5), hold(0.5, 1, 1)] }
		]);
	});

	it("lets a keyframe move within its own frame", async () => {
		await load({ opacity: [linear(1, 0.5, 0, 1), hold(0.5, 1, 1)] });

		expect(experience("acme-timeline", "opacity").can("keyframe.move", { time: 1, to: 1.01 })).toBeUndefined();
	});

	it("refuses a property a plugin locks, with its reason", async () => {
		await load();
		edit.use({
			name: "acme-lock",
			setup: ({ actions }) =>
				actions.wrap<{ clipId: string; path: string }>("clip.set", action => ({
					...action,
					can: payload => (payload.path === "opacity" ? "The template fixes opacity" : action.can?.(payload))
				}))
		});

		expect(experience("acme-timeline", "opacity").can("keyframe.add", { time: 0 })).toBe("The template fixes opacity");
	});

	it("refuses a property that isn't a number", async () => {
		await load();

		expect(experience("acme-timeline", "asset.src").can("keyframe.add", { time: 0 })).toBe("This property isn't a number on this clip");
	});

	it("refuses a number the template can't animate", async () => {
		await load();
		const timeline = experience("acme-timeline", "length");

		expect([timeline.can("keyframe.add", { time: 0 }), experience("acme-mixer", "asset.volume").can("keyframe.add", { time: 0 })]).toEqual([
			"This property can't be animated",
			"This property can't be animated"
		]);
	});

	it("reads values from tweens, static values and the template's defaults", async () => {
		await load({ opacity: 0.4, scale: [linear(1, 2, 0, 2)] });
		const data = reader();

		expect(["opacity", "scale", "offset.y", "asset.src"].map(path => data.valueAt(clipId, path, 1))).toEqual([0.4, 1.5, 0, null]);
	});

	it("keyframes a filter in the clip's list, leaving the others", async () => {
		await load({
			filters: [
				{ type: "brightness", value: 0.2 },
				{ type: "contrast", value: 0.1 }
			]
		});
		const look = experience("acme-look", "filters.1.value");

		await look.run("keyframe.add", { time: 0 });
		await look.run("keyframe.add", { time: 2, value: 0.3 });

		expect(clip().filters).toEqual([
			{ type: "brightness", value: 0.2 },
			{ type: "contrast", value: [linear(0.1, 0.3, 0, 2)] }
		]);
	});
});
