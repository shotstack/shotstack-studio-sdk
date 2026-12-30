/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import { EditSchema, type Clip } from "@schemas";
import * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// Pixi reports the shape player's nested Graphics as deprecated
pixi.deprecation.quiet = true;

const TEXT = { type: "text", text: "Hi" } as const;
const IMAGE = { type: "image", prompt: "Yo", model: "acme", options: { imageUrls: ["a", "b"] } } as unknown as Clip["asset"];

let edit: Edit;
let canvas: Canvas;
let context: Studio;

/** The studio's shape, then these clips after it, a second each */
async function mount(...assets: Clip["asset"][]): Promise<string[]> {
	// jsdom has no 2D context to measure text with
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
	({ edit, canvas } = await mountStudio(made =>
		made.use({
			name: "acme-writes",
			setup: given => {
				context = given;
			}
		})
	));
	await context.actions.run("merge.set", { find: "NAME", replace: "Bo" });
	await context.actions.run("merge.set", { find: "TWO", replace: "2" });
	await assets.reduce((last, asset, at) => last.then(() => edit.addClip(0, { asset, start: 2 + at, length: 1 })), Promise.resolve<unknown>(null));
	return assets.map((_, at) => edit.getClipId(0, at + 1)!);
}

afterEach(() => {
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
});

const clips = () => edit.getEdit().timeline.tracks[0].clips;
const written = (at = 1) => clips()[at].asset as { text?: string; prompt?: string; options?: { imageUrls: string[] } };
const valid = () => EditSchema.safeParse(edit.getEdit()).success;
/** "failed" when the run throws */
const run = (action: string, payload: unknown) => context.actions.run(action, payload).catch(() => "failed");
/** Takes back every change so far, so a refusal can be seen to add none */
const history = async () => {
	let steps = 0;
	const next = async (): Promise<void> => {
		if (!edit.canUndo) return;
		await edit.undo();
		steps += 1;
		await next();
	};
	await next();
	return steps;
};

describe("clip.template", () => {
	it("clip.template binds a placeholder and undo restores the text", async () => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.template", { clipId, path: "asset.text", template: "Hi {{ NAME }}" });
		const bound = [ran, written().text, (edit.getResolvedClipById(clipId)?.asset as { text?: string }).text];
		if (ran === undefined) await edit.undo();

		expect([bound, written().text]).toEqual([[undefined, "Hi {{ NAME }}", "Hi Bo"], "Hi"]);
	});

	it("changes one item of a list and keeps the rest", async () => {
		const [clipId] = await mount(IMAGE);
		await run("clip.template", { clipId, path: "asset.options.imageUrls.0", template: "{{ NAME }}" });

		expect(written().options?.imageUrls).toEqual(["{{ NAME }}", "b"]);
	});

	it("writes text over a placeholder it holds", async () => {
		const [clipId] = await mount(TEXT);
		await run("clip.template", { clipId, path: "asset.text", template: "{{ NAME }}" });

		expect([await run("clip.template", { clipId, path: "asset.text", template: "Hi {{ NAME }}" }), written().text]).toEqual([
			undefined,
			"Hi {{ NAME }}"
		]);
	});
});

describe("clip.timing", () => {
	it("clip.timing sets an auto length and undo restores it", async () => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.timing", { clipId, length: "auto" });
		const { length } = clips()[1];
		if (ran === undefined) await edit.undo();

		expect([ran, length, clips()[1].length]).toEqual([undefined, "auto", 1]);
	});

	it("takes a length of 0 as the shortest a clip gets", async () => {
		const [clipId] = await mount(TEXT);

		expect([await run("clip.timing", { clipId, length: 0 }), clips()[1].length, valid()]).toEqual([undefined, 0.1, true]);
	});

	it("sets a start and a length in one undo step", async () => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.timing", { clipId, start: 4, length: "end" });
		const { start, length } = clips()[1];
		if (ran === undefined) await edit.undo();

		expect([start, length, clips()[1].start, clips()[1].length]).toEqual([4, "end", 2, 1]);
	});
});

it("the edit passes `EditSchema` after each", async () => {
	const [clipId] = await mount(TEXT);
	const ran = [
		await run("clip.template", { clipId, path: "asset.text", template: "Hi {{ NAME }}" }),
		valid(),
		await run("clip.timing", { clipId, start: "auto", length: "auto" }),
		valid()
	];
	await edit.undo();
	await edit.undo();

	expect([ran, valid()]).toEqual([[undefined, true, undefined, true], true]);
});

describe("both refuse, and change nothing,", () => {
	it.each<[string, string, object, RegExp]>([
		["text for a clip that's gone", "clip.template", { clipId: "gone", path: "asset.text", template: "Yo" }, /^No clip with id gone$/],
		["a path the clip has no place for", "clip.template", { path: "asset.nope", template: "Yo" }, /^asset\.nope can't take/],
		["a value its property can't take", "clip.template", { path: "asset.type", template: "nope" }, /^asset\.type can't take/],
		["text for a number", "clip.template", { path: "opacity", template: "0.5" }, /merge\.bind/],
		["a placeholder for a number", "clip.template", { path: "asset.font.size", template: "{{ TWO }}" }, /merge\.bind/],
		["text for the start", "clip.template", { path: "start", template: "3" }, /clip\.timing/],
		["text for the length", "clip.template", { path: "length", template: "auto" }, /clip\.timing/],
		["a placeholder for the alias", "clip.template", { path: "alias", template: "{{ NAME }}" }, /clip\.set.*by name/],
		["timing for a clip that's gone", "clip.timing", { clipId: "gone", start: 1 }, /^No clip with id gone$/],
		["neither a start nor a length", "clip.timing", {}, /start or length/],
		["a start before 0", "clip.timing", { start: -1 }, /^start can't be -1/],
		["a length below 0", "clip.timing", { length: -1 }, /^length can't be -1/],
		["a number that isn't one", "clip.timing", { start: NaN }, /^start can't be NaN/],
		["a start of `end`", "clip.timing", { start: "end" }, /^start can't be end/],
		["a length that's no word it knows", "clip.timing", { length: "bogus" }, /^length can't be bogus/],
		["a number as text", "clip.timing", { length: "2" }, /^length can't be 2/],
		["an alias", "clip.timing", { start: "alias://nope" }, /^start can't be alias/]
	])("%s", async (_, action, payload, reason) => {
		const [clipId] = await mount(TEXT);
		const before = edit.getEdit();
		const given = { clipId, ...payload };
		const said = context.actions.can(action, given);

		expect([await run(action, given), edit.getEdit()]).toEqual([said, before]);
		expect(said).toMatch(reason);
		// The clip and the two merge fields
		expect(await history()).toBe(3);
	});

	it("a property another plugin locks, which sees the text it would take", async () => {
		const [clipId] = await mount(TEXT);
		const asked: unknown[] = [];
		context.actions.wrap<{ clipId: string; path: string }>("clip.set", action => ({
			...action,
			can: payload => {
				asked.push(payload);
				return "Locked by Acme";
			}
		}));
		const before = edit.getEdit();
		const text = { clipId, path: "asset.text", template: "Yo" };
		const said = [context.actions.can("clip.template", text), context.actions.can("clip.timing", { clipId, start: 5 })];

		expect([said, asked]).toEqual([
			["Locked by Acme", "Locked by Acme"],
			[text, { clipId, path: "start" }]
		]);
		expect([await run("clip.template", text), await run("clip.timing", { clipId, length: 5 }), edit.getEdit()]).toEqual([...said, before]);
	});

	it("a merge field for the alias, as merge.bind does", async () => {
		const [clipId] = await mount(TEXT);
		const bind = { clipId, path: "alias", find: "NAME" };
		const before = edit.getEdit();
		const said = context.actions.can("clip.template", { clipId, path: "alias", template: "{{ NAME }}" });

		expect([context.actions.can("merge.bind", bind), await run("merge.bind", bind), edit.getEdit()]).toEqual([said, said, before]);
	});

	it("a start a merge field holds", async () => {
		const [clipId] = await mount(TEXT);
		await run("merge.bind", { clipId, path: "start", find: "TWO" });

		expect([context.actions.can("clip.timing", { clipId, start: 5 }), await run("clip.timing", { clipId, start: 5 }), clips()[1].start]).toEqual([
			"Merge field: {{ TWO }}",
			"Merge field: {{ TWO }}",
			"{{ TWO }}"
		]);
	});

	it.each(["asset.__proto__.place", "__proto__.place", "asset.constructor.prototype.place"])("a path the clip has no place for: %s", async path => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.template", { clipId, path, template: "Yo" });
		// Under jest a cloned clip's objects share another prototype than the test's own
		const shared = [{}, structuredClone({})].map(made => Object.getPrototypeOf(made) as object);
		const found = shared.map(prototype => Reflect.get(prototype, "place"));
		// Every object in the tests to come would have it too
		shared.forEach(prototype => Reflect.deleteProperty(prototype, "place"));

		expect([ran, found]).toEqual([context.actions.can("clip.template", { clipId, path, template: "Yo" }), [undefined, undefined]]);
	});
});

it("a split says what the clip held before it", async () => {
	const [clipId] = await mount(TEXT);
	await run("clip.template", { clipId, path: "asset.text", template: "{{ NAME }}" });
	await run("clip.move", { clipId, x: 5, y: 0 });
	const held = edit.getDocumentClipById(clipId);
	const said = jest.fn();
	edit.events.on("clip:updated", said);
	await run("clip.split", { clipId, time: 2.5 });

	const { previous, current } = said.mock.calls[0][0];
	expect(held?.asset).toMatchObject({ text: "Bo" });
	expect([previous.clip.asset, current.clip.asset.text]).toEqual([held?.asset, "{{ NAME }}"]);
});

it("deleting a track gives a clip that follows another by its alias the start it shows", async () => {
	const asset = { type: "shape", shape: "rectangle", rectangle: { width: 4, height: 2 } } as Clip["asset"];
	await mount();
	await edit.loadEdit({
		...edit.getEdit(),
		merge: [{ find: "NAME", replace: "main" }],
		timeline: { tracks: [{ clips: [{ asset, alias: "{{ NAME }}", start: 3, length: 1 } as Clip] }, { clips: [{ asset, start: 0, length: 1 }] }] }
	});
	await run("clip.move", { clipId: edit.getClipId(0, 0), x: 5, y: 0 });
	await edit.updateClip(1, 0, { start: "alias://main" });
	await edit.deleteTrack(0);

	expect(clips().map(({ start }) => start)).toEqual([3]);
});
