import { AttachLumaCommand } from "@core/commands/attach-luma-command";
import { MoveClipCommand } from "@core/commands/move-clip-command";
import { MoveClipWithPushCommand } from "@core/commands/move-clip-with-push-command";
import { PairLumasCommand } from "@core/commands/pair-lumas-command";
import { ResizeClipCommand } from "@core/commands/resize-clip-command";
import type { EditCommand } from "@core/commands/types";
import { UpdateClipTimingCommand } from "@core/commands/update-clip-timing-command";
import { UpdateTextContentCommand } from "@core/commands/update-text-content-command";
import { Edit } from "@core/edit-session";
import { getNestedValue, setNestedValue } from "@core/shared/utils";
import { sec } from "@core/timing/types";
import type { TransactionChange } from "@core/transactions";
import type { Clip, ResolvedClip } from "@schemas";
import { CanvasTextMetrics } from "pixi.js";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const src = "https://example.com/{{ NAME }}.jpg";
// "0.50" is a number the clip holds as 0.5
const merge = [
	{ find: "NAME", replace: "bo" },
	{ find: "OPACITY", replace: "0.50" },
	{ find: "SCALE", replace: "2" },
	{ find: "START", replace: "1" },
	{ find: "LENGTH", replace: "3" }
];
const bound: Record<string, string> = {
	"asset.src": src,
	opacity: "{{ OPACITY }}",
	scale: "{{ SCALE }}",
	start: "{{ START }}",
	length: "{{ LENGTH }}"
};

type Way = "loaded with the edit" | "bound later" | "typed as a template";

describe("a value dragged over a merge field", () => {
	let edit: Edit;
	let clipId: string;

	const open = async (clip: object, fields: object[] = merge, after: object[] = [], below: object[] = []) => {
		const tracks = [[clip, ...after], below].filter(clips => clips.length).map(clips => ({ clips: clips as Clip[] }));
		edit = new Edit({
			timeline: { tracks },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" },
			merge: fields as { find: string; replace: string }[]
		});
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
	};
	/** A clip with a placeholder at each path, put there one of three ways. Binding replaces a whole value, so text with words around its placeholder is typed. */
	const mount = async (way: Way, ...paths: string[]) => {
		const clip = { asset: { type: "image", src: "https://example.com/bo.jpg" }, opacity: 0.5, scale: 2, start: 1, length: 3 };
		if (way === "loaded with the edit") paths.forEach(path => setNestedValue(clip, path, bound[path]));
		await open(clip);
		if (way === "loaded with the edit") return;
		await paths.reduce(async (before, path) => {
			await before;
			const find = /^\{\{ (\w+) \}\}$/.exec(bound[path])?.[1];
			if (way === "bound later" && find) await edit.actions.run("merge.bind", { clipId, path, find });
			else await edit.updateClipTemplate(0, 0, path, bound[path]);
		}, Promise.resolve());
	};
	const written = (path: string) => getNestedValue(edit.getEdit().timeline.tracks[0].clips[0], path);
	const shown = (path: string) => getNestedValue(edit.getResolvedClipById(clipId), path);
	const drag = async (updates: object) => {
		const transaction = edit.beginTransaction();
		transaction.update(clipId, updates as Partial<ResolvedClip>);
		await transaction.commit();
	};
	const nudge = async () => {
		await edit.actions.run("clip.move", { clipId, x: 5, y: 0 });
		await new Promise(resolve => {
			setTimeout(resolve);
		});
	};

	afterEach(() => edit.dispose());

	describe.each<Way>(["loaded with the edit", "bound later", "typed as a template"])("%s", way => {
		it("is what the edit writes during the drag and after it", async () => {
			await mount(way, "opacity", "scale");
			const transaction = edit.beginTransaction();
			transaction.update(clipId, { opacity: 0.9 });
			expect([written("opacity"), written("scale")]).toEqual([0.9, "{{ SCALE }}"]);
			await transaction.commit();
			expect([written("opacity"), written("scale"), shown("opacity")]).toEqual([0.9, "{{ SCALE }}", 0.9]);
		});

		it("gives way to the placeholder on undo, and comes back on redo", async () => {
			await mount(way, "opacity");
			await drag({ opacity: 0.9 });
			await edit.undo();
			expect(written("opacity")).toBe("{{ OPACITY }}");
			await edit.redo();
			expect(written("opacity")).toBe(0.9);
		});

		it("reads as bound again once dragged back to where it began", async () => {
			await mount(way, "opacity");
			await drag({ opacity: 0.9 });
			await drag({ opacity: 0.5 });
			expect(written("opacity")).toBe("{{ OPACITY }}");
		});

		it("stays when the field's value changes", async () => {
			await mount(way, "opacity", "scale");
			await drag({ opacity: 0.9 });
			await edit.actions.run("merge.set", { find: "OPACITY", replace: "0.2" });
			await edit.actions.run("merge.set", { find: "SCALE", replace: "4" });
			expect([written("opacity"), Number(shown("opacity"))]).toEqual([0.9, 0.9]);
			expect([written("scale"), Number(shown("scale"))]).toEqual(["{{ SCALE }}", 4]);
		});

		it("stays while the field's value is typed through it", async () => {
			await mount(way, "opacity");
			await drag({ opacity: 0.9 });
			["0.9", "0.95"].forEach(value => edit.updateMergeFieldValueLive("OPACITY", value));
			expect([written("opacity"), shown("opacity")]).toEqual([0.9, 0.9]);
		});

		it("stays when dragged back to a value the field has since left", async () => {
			await mount(way, "opacity");
			await drag({ opacity: 0.9 });
			edit.updateMergeFieldValueLive("OPACITY", "0.2");
			await drag({ opacity: 0.5 });
			expect([written("opacity"), shown("opacity")]).toEqual([0.5, 0.5]);
		});

		it("stays when the field is removed", async () => {
			await mount(way, "opacity");
			await drag({ opacity: 0.9 });
			await edit.actions.run("merge.remove", { find: "OPACITY" });
			expect([written("opacity"), shown("opacity")]).toEqual([0.9, 0.9]);
			await edit.undo();
			await edit.undo();
			expect(written("opacity")).toBe("{{ OPACITY }}");
		});

		it("leaves its property free to set, and its neighbour bound", async () => {
			await mount(way, "opacity", "scale");
			await drag({ opacity: 0.9 });
			expect(["opacity", "scale"].map(path => edit.actions.can("clip.set", { clipId, path, value: 1 }))).toEqual([
				undefined,
				"Merge field: {{ SCALE }}"
			]);
		});

		it("gives way to the placeholder on undo though the field's value has changed since", async () => {
			await mount(way, "opacity");
			await drag({ opacity: 0.9 });
			edit.updateMergeFieldValueLive("OPACITY", "0.2");
			await edit.undo();
			expect([written("opacity"), shown("opacity")]).toEqual(["{{ OPACITY }}", 0.2]);
		});

		it.each(["OPACITY", "START"])("comes back when %s, bound over it, is undone", async find => {
			await mount(way, "opacity");
			await drag({ opacity: 0.9 });
			await edit.actions.run("merge.bind", { clipId, path: "opacity", find });
			expect(written("opacity")).toBe(`{{ ${find} }}`);
			await edit.undo();
			expect([written("opacity"), shown("opacity")]).toEqual([0.9, 0.9]);
			await edit.undo();
			expect([written("opacity"), shown("opacity")]).toEqual(["{{ OPACITY }}", 0.5]);
		});

		it("comes back to a start when a field bound over it is undone", async () => {
			await mount(way, "start");
			await drag({ start: 4 });
			await edit.actions.run("merge.bind", { clipId, path: "start", find: "START" });
			await edit.undo();
			expect([written("start"), shown("start")]).toEqual([4, 4]);
		});

		it("holds for text with words around its placeholder", async () => {
			await mount(way, "asset.src", "opacity");
			await drag({ asset: { type: "image", src: "https://example.com/al.jpg" } });
			expect([written("asset.src"), written("opacity")]).toEqual(["https://example.com/al.jpg", "{{ OPACITY }}"]);
			await edit.undo();
			expect(written("asset.src")).toBe(src);
		});

		it("holds for a start and a length", async () => {
			await mount(way, "start", "length");
			await drag({ start: 4 });
			expect([written("start"), written("length")]).toEqual([4, "{{ LENGTH }}"]);
			await drag({ length: 5 });
			expect([written("start"), written("length")]).toEqual([4, 5]);
			await edit.undo();
			await edit.undo();
			expect([written("start"), written("length")]).toEqual(["{{ START }}", "{{ LENGTH }}"]);
		});

		it("holds for two drags open at once on one clip", async () => {
			await mount(way, "opacity", "scale");
			const [first, second] = [edit.beginTransaction(), edit.beginTransaction()];
			first.update(clipId, { opacity: 0.9 });
			second.update(clipId, { scale: 3 });
			await first.commit();
			expect([written("opacity"), written("scale")]).toEqual([0.9, 3]);
			await second.commit();
			expect([written("opacity"), written("scale")]).toEqual([0.9, 3]);
			await edit.undo();
			expect([written("opacity"), written("scale")]).toEqual([0.9, "{{ SCALE }}"]);
		});

		it("is there after a save and a load", async () => {
			await mount(way, "opacity", "scale");
			await drag({ opacity: 0.9 });
			const saved = edit.getEdit();
			edit.dispose();
			await open(saved.timeline.tracks[0].clips[0], saved.merge);
			expect([shown("opacity"), shown("scale")]).toEqual([0.9, 2]);
			expect([written("opacity"), written("scale")]).toEqual([0.9, "{{ SCALE }}"]);
		});

		it("keeps a neighbour bound that the drag wrote filled", async () => {
			await mount(way, "opacity", "scale");
			await drag({ opacity: 0.9, scale: 2 });
			await edit.actions.run("merge.set", { find: "SCALE", replace: "4" });
			expect([written("scale"), Number(shown("scale"))]).toEqual(["{{ SCALE }}", 4]);
		});
	});

	describe("a field changed before an undo", () => {
		// Measuring text needs a DOM canvas; its size doesn't matter here
		beforeEach(() => jest.spyOn(CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as CanvasTextMetrics));
		afterEach(() => jest.restoreAllMocks());

		const file = (name: string) => `https://example.com/${name}.mp4`;
		const fields: Record<string, { find: string; replace: string }> = {
			"asset.src": { find: "URL", replace: file("bo") },
			"asset.text": { find: "TEXT", replace: "bo" },
			start: { find: "START", replace: "1" },
			length: { find: "LENGTH", replace: "3" }
		};
		const placeholder = (path: string) => `{{ ${fields[path].find} }}`;
		const both = (path: string) => [written(path), typeof shown(path) === "string" ? shown(path) : Number(shown(path))];
		const change = (path: string, value: string) => edit.updateMergeFieldValueLive(fields[path].find, value);
		const ways: (Way | "filled in by a nudge")[] = ["loaded with the edit", "bound later", "typed as a template", "filled in by a nudge"];

		/** The clip on the first track, with a second clip after it and a third on the next track */
		const mountBound = async (way: string, path: string) => {
			// A font no one hosts, so the text draws without loading one
			const asset = path === "asset.text" ? { type: "text", text: "bo", font: { family: "Unhosted" } } : { type: "video", src: file("bo") };
			const clip = { asset, start: 1, length: 3 };
			const image = { type: "image", src: "https://example.com/al.jpg" };
			if (way === "loaded with the edit" || way === "filled in by a nudge") setNestedValue(clip, path, placeholder(path));
			await open(clip, Object.values(fields), [{ asset: image, start: 6, length: 1 }], [{ asset: image, start: 0, length: 6 }]);
			if (way === "bound later") await edit.actions.run("merge.bind", { clipId, path, find: fields[path].find });
			if (way === "typed as a template") await edit.updateClipTemplate(0, 0, path, placeholder(path));
			if (way === "filled in by a nudge") await nudge();
			expect(written(path)).toBe(placeholder(path));
		};
		const run = (command: EditCommand) => edit.executeEditCommand(command);
		const dragAsset = (updates: object) => drag({ asset: { ...edit.getResolvedClipById(clipId)!.asset, ...updates } });

		type Case = [name: string, path: string, use: () => Promise<unknown>];
		const text: Case[] = [
			["a drag of it", "asset.src", () => dragAsset({ src: file("al") })],
			["a drag of its neighbour", "asset.src", () => dragAsset({ crop: { top: 0.1 } })],
			["a drag of the clip's opacity", "asset.src", () => drag({ opacity: 0.4 })],
			["a start trim", "asset.src", () => edit.trimClipToPlayhead(0, 0, "start", 2)],
			["a split", "asset.src", () => edit.splitClip(0, 0, 2)],
			["a delete", "asset.src", async () => edit.deleteClip(0, 0)],
			["a delete of its track", "asset.src", async () => edit.deleteTrack(0)],
			["making it a mask", "asset.src", () => run(new AttachLumaCommand(0, 0, 1, 0))],
			["typing over it on the canvas", "asset.text", () => run(new UpdateTextContentCommand(0, 0, "al"))]
		];
		const timing: Case[] = [
			["a move", "start", () => run(new MoveClipCommand(0, 0, 0, sec(4)))],
			["a push", "start", () => run(new MoveClipWithPushCommand(1, 0, 0, sec(0), sec(4)))],
			["a new start", "start", () => run(new UpdateClipTimingCommand(0, 0, { start: sec(2) }))],
			["making it a mask", "start", () => run(new AttachLumaCommand(0, 0, 1, 0))],
			["matching it to the clip it masks", "start", () => run(new PairLumasCommand([{ clipId, updates: { start: 4, length: 3 } }]))],
			["a resize", "length", () => run(new ResizeClipCommand(0, 0, sec(2)))],
			["a new length", "length", () => run(new UpdateClipTimingCommand(0, 0, { length: sec(2) }))],
			["making it a mask", "length", () => run(new AttachLumaCommand(0, 0, 1, 0))]
		];
		const undone = (use: () => Promise<unknown>, path: string, value: string) => async () => {
			await use();
			change(path, value);
			await edit.undo();
		};
		const halfway = () => {
			const transaction = edit.beginTransaction();
			transaction.update(clipId, { asset: { ...edit.getResolvedClipById(clipId)!.asset, src: file("al") } } as Partial<ResolvedClip>);
			change("asset.src", file("cy"));
			return transaction;
		};
		const refused = async () => {
			const transaction = halfway();
			edit.use({ name: "lock", setup: context => context.unstable_onTransaction({ veto: jest.fn().mockReturnValueOnce("locked") }) });
			expect((await transaction.commit()).status).toBe("noop");
		};
		const backs: Case[] = [
			...text.map(([name, path, use]): Case => [`undoing ${name}`, path, undone(use, path, file("cy"))]),
			["cancelling a drag of it", "asset.src", async () => halfway().cancel()],
			["a plugin refusing a drag of it", "asset.src", refused]
		];
		const edited = () => edit.updateClip(0, 0, { asset: { src: file("al") } } as Partial<Clip>);

		describe.each(ways)("text %s", way => {
			const cases =
				ways.indexOf(way) < 2 ? [...backs, ["undoing an edit of it", "asset.src", undone(edited, "asset.src", file("cy"))] as Case] : backs;

			it.each(cases)("follows it after %s", async (_, path, back) => {
				await mountBound(way, path);
				await back();
				expect(both(path)).toEqual([placeholder(path), file("cy")]);
				change(path, file("di"));
				expect(both(path)).toEqual([placeholder(path), file("di")]);
			});

			it.each(cases)("follows it through a nudge after %s", async (_, path, back) => {
				await mountBound(way, path);
				await back();
				await nudge();
				expect(both(path)).toEqual([placeholder(path), file("cy")]);
			});

			it.each(cases)("keeps its value when it is removed after %s and another edit", async (_, path, back) => {
				await mountBound(way, path);
				await back();
				await edit.updateClip(0, 0, { opacity: 0.3 });
				await edit.actions.run("merge.remove", { find: fields[path].find });
				expect(both(path)).toEqual([file("cy"), file("cy")]);
			});

			it("follows it after redoing a drag beside it", async () => {
				await mountBound(way, "asset.src");
				await drag({ opacity: 0.4 });
				await edit.undo();
				change("asset.src", file("cy"));
				await edit.redo();
				expect(both("asset.src")).toEqual(["{{ URL }}", file("cy")]);
				await nudge();
				expect(both("asset.src")).toEqual(["{{ URL }}", file("cy")]);
			});

			it("follows it on both sides of a split", async () => {
				await mountBound(way, "asset.src");
				await edit.splitClip(0, 0, 2);
				change("asset.src", file("cy"));
				const halves = [0, 1].map(index => [edit.getEdit().timeline.tracks[0].clips[index], edit.getResolvedClip(0, index)]);
				expect(halves.map(half => half.map(clip => getNestedValue(clip, "asset.src")))).toEqual([
					["{{ URL }}", file("cy")],
					["{{ URL }}", file("cy")]
				]);
			});
		});

		describe.each(ways.slice(0, 3))("a number %s", way => {
			it.each(timing)("follows it after undoing %s (%s)", async (_, path, use) => {
				await mountBound(way, path);
				await undone(use, path, "1.25")();
				expect(both(path)).toEqual([placeholder(path), 1.25]);
				change(path, "1.5");
				expect(both(path)).toEqual([placeholder(path), 1.5]);
			});

			it("is pushed from where it plays, and again on redo", async () => {
				await mountBound(way, "start");
				const start = () => {
					const { trackIndex, clipIndex } = edit.getClipPositionById(clipId)!;
					return edit.getEdit().timeline.tracks[trackIndex].clips[clipIndex].start;
				};
				await run(new MoveClipWithPushCommand(1, 0, 0, sec(0.5), sec(4)));
				expect(start()).toBe(5);
				await edit.undo();
				await edit.redo();
				expect(start()).toBe(5);
			});
		});

		it("follows it through a nudge after redoing a split", async () => {
			await mountBound("loaded with the edit", "asset.src");
			await edit.splitClip(0, 0, 2);
			await edit.undo();
			change("asset.src", file("cy"));
			await edit.redo();
			await nudge();
			expect(both("asset.src")).toEqual(["{{ URL }}", file("cy")]);
		});

		it("shows plugins no change to typed text that a drag leaves alone", async () => {
			await mountBound("typed as a template", "asset.src");
			const seen: TransactionChange[] = [];
			edit.use({
				name: "watch",
				setup: context =>
					context.unstable_onTransaction({
						veto: seenChange => {
							seen.push(seenChange);
							return undefined;
						}
					})
			});
			await drag({ opacity: 0.4 });
			await dragAsset({ crop: { top: 0.1 } });
			const srcs = seen.flatMap(({ clips }) =>
				clips.map(({ before, after }) => [before, after].map(state => getNestedValue(state?.clip, "asset.src")))
			);
			expect(srcs).toEqual(srcs.map(() => ["{{ URL }}", "{{ URL }}"]));
			expect(srcs).toHaveLength(4);
		});
	});

	it("leaves a placeholder inside a keyframe where it is", async () => {
		const opacity = [{ from: "{{ OPACITY }}", to: 1, start: 0, length: 1 }];
		await open({ asset: { type: "image", src: "https://example.com/bo.jpg" }, opacity, start: 0, length: 1 });
		expect(edit.getEdit().timeline.tracks[0].clips[0]).toEqual({
			asset: { type: "image", src: "https://example.com/bo.jpg" },
			opacity,
			start: 0,
			length: 1
		});
	});
});
