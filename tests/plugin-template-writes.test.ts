/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Action } from "@core/actions";
import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginLayouts } from "@core/layouts";
import type { PluginContext } from "@core/plugins";
import { sec } from "@core/timing/types";
import { UIController } from "@core/ui/ui-controller";
import { EditSchema, type Clip, type ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

import { mountStudio } from "./helpers/studio-canvas";

jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

// Pixi reports the shape player's nested Graphics as deprecated
pixi.deprecation.quiet = true;

const TEXT = { type: "text", text: "Hi" } as const;
const IMAGE = { type: "image", prompt: "Yo", model: "acme", options: { imageUrls: ["a", "b"] } } as unknown as Clip["asset"];

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;
let ui: UIController | undefined;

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
	await context.unstable_actions.run("merge.set", { find: "NAME", replace: "Bo" });
	await context.unstable_actions.run("merge.set", { find: "TWO", replace: "2" });
	await assets.reduce((last, asset, at) => last.then(() => edit.addClip(0, { asset, start: 2 + at, length: 1 })), Promise.resolve<unknown>(null));
	return assets.map((_, at) => edit.getClipId(0, at + 1)!);
}

afterEach(() => {
	ui?.dispose();
	ui = undefined;
	jest.restoreAllMocks();
	canvas.dispose();
	edit.dispose();
});

const clips = () => edit.getEdit().timeline.tracks[0].clips;
const written = (at = 1) => clips()[at].asset as { text?: string; prompt?: string; options?: { imageUrls: string[] } };
const valid = () => EditSchema.safeParse(edit.getEdit()).success;
/** False when refused, and "failed" when the run throws */
const run = (action: string, payload: unknown) => context.unstable_actions.run(action, payload).catch(() => "failed");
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
		if (ran === true) await edit.undo();

		expect([bound, written().text]).toEqual([[true, "Hi {{ NAME }}", "Hi Bo"], "Hi"]);
	});

	it("changes one item of a list and keeps the rest", async () => {
		const [clipId] = await mount(IMAGE);
		await run("clip.template", { clipId, path: "asset.options.imageUrls.0", template: "{{ NAME }}" });

		expect(written().options?.imageUrls).toEqual(["{{ NAME }}", "b"]);
	});

	it("writes text over a placeholder it holds", async () => {
		const [clipId] = await mount(TEXT);
		await run("clip.template", { clipId, path: "asset.text", template: "{{ NAME }}" });

		expect([await run("clip.template", { clipId, path: "asset.text", template: "Hi {{ NAME }}" }), written().text]).toEqual([true, "Hi {{ NAME }}"]);
	});
});

describe("clip.timing", () => {
	it("clip.timing sets an auto length and undo restores it", async () => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.timing", { clipId, length: "auto" });
		const { length } = clips()[1];
		if (ran === true) await edit.undo();

		expect([ran, length, clips()[1].length]).toEqual([true, "auto", 1]);
	});

	it("takes a length of 0", async () => {
		const [clipId] = await mount(TEXT);

		expect([await run("clip.timing", { clipId, length: 0 }), clips()[1].length, valid()]).toEqual([true, 0, true]);
	});

	it("sets a start and a length in one undo step", async () => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.timing", { clipId, start: 4, length: "end" });
		const { start, length } = clips()[1];
		if (ran === true) await edit.undo();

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

	expect([ran, valid()]).toEqual([[true, true, true, true], true]);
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
		const said = context.unstable_actions.can(action, given);

		expect([await run(action, given), edit.getEdit()]).toEqual([false, before]);
		expect(said).toMatch(reason);
		// The clip and the two merge fields
		expect(await history()).toBe(3);
	});

	it("a property another plugin locks, which sees the text it would take", async () => {
		const [clipId] = await mount(TEXT);
		const asked: unknown[] = [];
		context.unstable_actions.wrap<{ clipId: string; path: string }>("clip.set", action => ({
			...action,
			can: payload => {
				asked.push(payload);
				return "Locked by Acme";
			}
		}));
		const before = edit.getEdit();
		const text = { clipId, path: "asset.text", template: "Yo" };
		const said = [context.unstable_actions.can("clip.template", text), context.unstable_actions.can("clip.timing", { clipId, start: 5 })];

		expect([said, asked]).toEqual([
			["Locked by Acme", "Locked by Acme"],
			[text, { clipId, path: "start" }]
		]);
		expect([await run("clip.template", text), await run("clip.timing", { clipId, length: 5 }), edit.getEdit()]).toEqual([false, false, before]);
	});

	it("a merge field for the alias, as merge.bind does", async () => {
		const [clipId] = await mount(TEXT);
		const bind = { clipId, path: "alias", find: "NAME" };
		const before = edit.getEdit();

		expect([context.unstable_actions.can("merge.bind", bind), await run("merge.bind", bind), edit.getEdit()]).toEqual([
			context.unstable_actions.can("clip.template", { clipId, path: "alias", template: "{{ NAME }}" }),
			false,
			before
		]);
	});

	it("a start a merge field holds", async () => {
		const [clipId] = await mount(TEXT);
		await run("merge.bind", { clipId, path: "start", find: "TWO" });

		expect([
			context.unstable_actions.can("clip.timing", { clipId, start: 5 }),
			await run("clip.timing", { clipId, start: 5 }),
			clips()[1].start
		]).toEqual(["Merge field: {{ TWO }}", false, "{{ TWO }}"]);
	});

	it.each(["asset.__proto__.place", "__proto__.place", "asset.constructor.prototype.place"])("a path the clip has no place for: %s", async path => {
		const [clipId] = await mount(TEXT);
		const ran = await run("clip.template", { clipId, path, template: "Yo" });
		// Under jest a cloned clip's objects share another prototype than the test's own
		const shared = [{}, structuredClone({})].map(made => Object.getPrototypeOf(made) as object);
		const found = shared.map(prototype => Reflect.get(prototype, "place"));
		// Every object in the tests to come would have it too
		shared.forEach(prototype => Reflect.deleteProperty(prototype, "place"));

		expect([ran, found]).toEqual([false, [undefined, undefined]]);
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

describe("our own bars", () => {
	const visible = <T extends HTMLElement>(selector: string) => document.querySelector<T>(`.visible ${selector}`)!;
	const type = (selector: string, value: string): void => {
		const field = visible<HTMLInputElement>(selector);
		field.value = value;
		field.dispatchEvent(new Event("input", { bubbles: true }));
	};
	/** Past every bar's pause before it applies what was typed */
	const pause = () =>
		new Promise(resolve => {
			setTimeout(resolve, 700);
		});
	/** Whether a popup itself is open. A toolbar that shows holds the fields of its closed ones too. */
	const isOpen = (popup: string) => document.querySelector(`.visible ${popup}.visible`) !== null;
	/** Each time the edit tells of a selected clip from here on */
	const selects = (): unknown[] => {
		const told: unknown[] = [];
		edit.events.on(EditEvent.ClipSelected, event => told.push(event));
		return told;
	};
	const words = () =>
		clips().flatMap(({ asset }) => {
			const { text, prompt } = asset as { text?: string; prompt?: string };
			return text ?? prompt ?? [];
		});
	const show = async (...assets: Clip["asset"][]): Promise<string[]> => {
		const ids = await mount(...assets);
		ui = UIController.create(edit, canvas);
		edit.selectClip(0, 1);
		return ids;
	};
	const open = async (mode: string, ...assets: Clip["asset"][]): Promise<string[]> => {
		const ids = await show(...assets);
		await run("toolbar.mode", { mode });
		return ids;
	};
	/** Selecting a clip still to generate picks its Generate mode, and rich text fills its field as the popup opens */
	const select = async (index: number, mode: string): Promise<void> => {
		edit.selectClip(0, index);
		await run("toolbar.mode", { mode });
		visible('[data-action="text-edit-toggle"]')?.click();
	};

	const BARS: [name: string, asset: Clip["asset"], mode: string, field: string][] = [
		["text", TEXT, "asset", "[data-text-edit-area]"],
		["rich text", { type: "rich-text", text: "Hi" }, "asset", "[data-text-edit-area]"],
		["an image prompt", { type: "text-to-image", prompt: "Hi" }, "asset", "[data-prompt-textarea]"],
		["speech", { type: "text-to-speech", text: "Hi", voice: "Matthew" }, "asset", "[data-tts-textarea]"],
		["a prompt", { type: "text-to-image", prompt: "Hi" }, "generate", "[data-prompt-input]"]
	];

	it.each(BARS)("land %s on the clip it was typed for, once another is selected", async (_, asset, mode, field) => {
		await open(mode, asset, asset);
		type(field, "Yo {{ NAME }}");
		await select(2, mode);
		const shown = visible<HTMLInputElement>(field).value;
		await pause();

		expect([shown, words(), visible<HTMLInputElement>(field).value]).toEqual(["Hi", ["Yo {{ NAME }}", "Hi"], "Hi"]);
	});

	it.each(BARS)("keep %s in its field as the bar redraws, until it lands", async (_, asset, mode, field) => {
		await open(mode, asset, asset);
		type(field, "Yo");
		await select(2, mode);
		await select(1, mode);
		const shown = visible<HTMLInputElement>(field).value;
		await pause();

		expect([shown, words()]).toEqual(["Yo", ["Yo", "Hi"]]);
	});

	it.each<[string, (ids: string[]) => unknown, (string | undefined)[]]>([
		["its clip moves", ([id]) => edit.moveClipById(id, 0, sec(8)), ["Hi", "Yo"]],
		["an earlier clip is deleted", () => edit.deleteClip(0, 0), ["Yo", "Hi"]],
		["nothing is selected", () => edit.clearSelection(), ["Yo", "Hi"]],
		[
			"more is typed for the next clip",
			() => {
				edit.selectClip(0, 2);
				type("[data-text-edit-area]", "Next");
			},
			["Yo", "Next"]
		],
		["its clip is deleted, which drops it", () => edit.deleteClip(0, 1), ["Hi"]]
	])("land text on the clip it was typed for, and say nothing, though %s", async (_, act, expected) => {
		const ids = await open("asset", TEXT, TEXT);
		const said = (["warn", "error"] as const).map(level => jest.spyOn(console, level).mockImplementation(() => {}));
		type("[data-text-edit-area]", "Yo");
		await act(ids);
		await pause();

		expect([words(), said.flatMap(({ mock }) => mock.calls)]).toEqual([expected, []]);
	});

	const texts = (ids: string[]) =>
		ids.map(id => {
			const { text, prompt } = (edit.getClipById(id)?.asset ?? {}) as { text?: string; prompt?: string };
			return text ?? prompt;
		});
	it.each(BARS)("land %s on the clip selected once an earlier one is deleted", async (_, asset, mode, field) => {
		const ids = await open(mode, asset, asset, asset);
		await select(2, mode);
		await edit.deleteClip(0, 1);
		type(field, "Yo");
		await pause();

		expect(texts(ids)).toEqual([undefined, "Yo", "Hi"]);
	});

	const deletes = () => edit.deleteClip(0, 1);
	const track = () => edit.addTrack(0, { clips: [{ asset: TEXT, start: 0, length: 1 }] });
	const undoes = () => edit.undo();
	it.each<[string, () => unknown, () => unknown]>([
		["after one deleted earlier comes back", deletes, undoes],
		[
			"after an earlier one goes and comes back",
			() => {},
			async () => {
				await deletes();
				await undoes();
			}
		],
		["after a track goes in above its own", () => {}, track],
		["after a track above its own goes", track, undoes]
	])("land text on the clip selected, typed %s", async (_, before, act) => {
		const ids = await open("asset", TEXT, TEXT, TEXT);
		await before();
		edit.selectClips([ids[1]]);
		await act();
		type("[data-text-edit-area]", "Yo");
		await pause();

		expect(texts(ids)).toEqual(["Hi", "Yo", "Hi"]);
	});

	it.each<[string, () => unknown]>([
		[
			"a plugin",
			() =>
				edit.use({
					name: "acme-keep",
					setup: made => made.unstable_onTransaction({ veto: ({ clips: changes }) => (changes.some(({ after }) => !after) ? "Kept" : undefined) })
				})
		],
		[
			"an alias circle",
			async () => {
				await edit.updateClip(0, 2, { start: "auto", alias: "last" } as unknown as Partial<ResolvedClip>);
				await edit.updateClip(0, 0, { length: "alias://last", alias: "one" } as unknown as Partial<ResolvedClip>);
			}
		]
	])("stay, with the text being typed, when %s refuses to delete their clip", async (_, refuse) => {
		const ids = await open("asset", TEXT, TEXT);
		await refuse();
		visible('[data-action="text-edit-toggle"]').click();
		const field = visible<HTMLTextAreaElement>("[data-text-edit-popup].visible [data-text-edit-area]");
		field.focus();
		type("[data-text-edit-area]", "Yo");
		const told = selects();
		await edit.deleteClip(0, 1).catch(() => {});
		const shown = [isOpen("[data-text-edit-popup]"), document.activeElement === field, field.value, told.length];
		await pause();

		expect([shown, texts(ids)]).toEqual([
			[true, true, "Yo", 0],
			["Yo", "Hi"]
		]);
	});

	it("keep the Opacity popup open as a generation gives their clip a new player", async () => {
		const [id] = await open("asset", { type: "image", prompt: "Hi" } as Clip["asset"]);
		context.unstable_registerGenerator({ generate: async () => ({ url: "https://example.com/a.png" }) });
		visible('[data-action="opacity"]').click();
		const before = edit.getPlayerByClipId(id);
		const told = selects();
		await edit.generateClip(id);

		expect(clips()[1].asset).toMatchObject({ src: "https://example.com/a.png" });
		expect(edit.getPlayerByClipId(id)).not.toBe(before);
		expect([isOpen('[data-popup="opacity"]'), told]).toEqual([true, []]);
	});

	it("keep text half typed as an earlier clip is deleted, and land the whole", async () => {
		const ids = await open("asset", TEXT, TEXT, TEXT);
		await select(2, "asset");
		type("[data-text-edit-area]", "Y");
		await deletes();
		const shown = visible<HTMLTextAreaElement>("[data-text-edit-area]").value;
		type("[data-text-edit-area]", "Yo");
		await pause();

		expect([shown, texts(ids)]).toEqual(["Y", [undefined, "Yo", "Hi"]]);
	});

	it("say why the edit refused text, which stays in its field", async () => {
		await open("asset", TEXT);
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		context.unstable_actions.wrap("clip.set", action => ({ ...action, can: () => "Locked by Acme" }));
		type("[data-text-edit-area]", "Yo");
		await pause();

		expect([words(), visible<HTMLTextAreaElement>("[data-text-edit-area]").value, error.mock.calls]).toEqual([
			["Hi"],
			"Yo",
			[["[toolbar]", new Error("Locked by Acme")]]
		]);
	});

	it.each(BARS)("drop %s still waiting for an undo, whose redo stays", async (_, asset, mode, field) => {
		await open(mode, asset, asset);
		await edit.updateClip(0, 1, { opacity: 0.5 });
		type(field, "Yo");
		await edit.undo();
		const shown = visible<HTMLInputElement>(field).value;
		await pause();

		expect([shown, words(), edit.canRedo]).toEqual(["Hi", ["Hi", "Hi"], true]);
	});

	it.each<[string, () => unknown]>([
		["another clip is selected", () => edit.selectClip(0, 2)],
		["nothing is selected", () => edit.clearSelection()]
	])("drop text still waiting for an undo though %s", async (_, act) => {
		await open("asset", TEXT, TEXT);
		await edit.updateClip(0, 1, { opacity: 0.5 });
		type("[data-text-edit-area]", "Yo");
		act();
		await edit.undo();
		await pause();

		expect([words(), edit.canRedo]).toEqual([["Hi", "Hi"], true]);
	});

	it("land text typed for one rich text clip as another's is applied at once", async () => {
		const asset = { type: "rich-text", text: "Hi" } as Clip["asset"];
		await open("asset", asset, asset);
		type("[data-text-edit-area]", "Yo");
		await select(2, "asset");
		visible("[data-text-edit-area]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
		await pause();

		expect(words()).toEqual(["Yo", "Hi"]);
	});

	describe("as it generates,", () => {
		const PROMPT = { type: "text-to-image", prompt: "Hi" } as Clip["asset"];
		const enter = () => visible("[data-prompt-input]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		const click = () => visible("[data-action='generate']").click();
		const generate = jest.fn(() => new Promise<never>(() => {}));

		beforeEach(() => generate.mockClear());

		it.each([
			["Enter", enter],
			["Generate", click]
		])("take a locked prompt left as it is, on %s", async (_, press) => {
			await open("generate", PROMPT);
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			context.unstable_registerGenerator({ generate });
			context.unstable_actions.wrap("clip.set", action => ({ ...action, can: () => "Locked by Acme" }));
			press();
			await pause();

			expect([generate.mock.calls.length, error.mock.calls]).toEqual([1, []]);
		});

		it.each([
			["Enter", enter],
			["Generate", click]
		])("start nothing from a locked prompt typed over, and say why, on %s", async (_, press) => {
			await open("generate", PROMPT);
			const error = jest.spyOn(console, "error").mockImplementation(() => {});
			context.unstable_registerGenerator({ generate });
			context.unstable_actions.wrap("clip.set", action => ({ ...action, can: () => "Locked by Acme" }));
			type("[data-prompt-input]", "Yo");
			press();
			await pause();

			expect([generate.mock.calls.length, words(), error.mock.calls]).toEqual([0, ["Hi"], [["[toolbar]", new Error("Locked by Acme")]]]);
		});

		it("land a prompt typed for another clip", async () => {
			await open("generate", PROMPT, PROMPT);
			context.unstable_registerGenerator({ generate });
			type("[data-prompt-input]", "Yo");
			await select(2, "generate");
			click();
			await pause();

			expect([generate.mock.calls.length, words()]).toEqual([1, ["Yo", "Hi"]]);
		});
	});

	it("write a prompt once where a plugin holds the write from the blur until after Generate", async () => {
		await open("generate", { type: "image", prompt: "Hi" });
		context.unstable_registerGenerator({ generate: () => new Promise<never>(() => {}) });
		const waits: Array<() => void> = [];
		context.unstable_actions.wrap("clip.template", action => ({
			...action,
			run: payload =>
				new Promise<void>(resolve => {
					waits.push(resolve);
				}).then(() => action.run(payload))
		}));
		type("[data-prompt-input]", "Yo");
		visible("[data-prompt-input]").dispatchEvent(new FocusEvent("blur"));
		visible("[data-action='generate']").click();
		waits.forEach(land => land());
		await pause();
		const landed = [waits.length, words()];
		await edit.undo();

		expect([landed, words()]).toEqual([[1, ["Yo"]], ["Hi"]]);
	});

	it("start no generation when the edit refuses the prompt", async () => {
		await open("generate", { type: "image", prompt: "Hi" });
		jest.spyOn(console, "error").mockImplementation(() => {});
		const generate = jest.fn(() => new Promise<never>(() => {}));
		context.unstable_registerGenerator({ generate });
		type("[data-prompt-input]", "x".repeat(5000));
		visible("[data-prompt-input]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		visible("[data-action='generate']").click();
		await pause();

		expect(generate).not.toHaveBeenCalled();
	});

	it("put the Start back when a plugin refuses it", async () => {
		await open("clip", TEXT);
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const field = visible<HTMLInputElement>("[data-start-mount] input");
		const before = field.value;
		// A wrapper that refuses only the change leaves the field open
		context.unstable_actions.wrap("clip.timing", action => ({ ...action, can: () => "Locked by Acme" }));
		visible('[data-start-mount] [data-step="1"]').click();

		expect([field.value, clips()[1].start, error.mock.calls.length]).toEqual([before, 2, 1]);
	});

	it.each<[string, (inner: Action<unknown>) => Action<unknown>]>([
		["refuses it once the check has passed", inner => inner],
		[
			"throws in it",
			inner => ({
				...inner,
				run: () => {
					throw new Error("Broken wrapper");
				}
			})
		],
		["does nothing in it, and says nothing", inner => ({ ...inner, run: () => {} })]
	])("put the Start back when a plugin %s", async (_, wrapper) => {
		await open("clip", TEXT);
		jest.spyOn(console, "error").mockImplementation(() => {});
		const mode = () => visible("[data-start-mount] .ss-timing-mode").dataset["mode"];
		const before = mode();
		context.unstable_onTransaction({ veto: () => "Locked by Acme" });
		context.unstable_actions.wrap("clip.timing", wrapper);
		visible("[data-start-mount] .ss-timing-mode").click();
		const picked = mode();
		await pause();

		expect([before, picked, mode(), clips()[1].start]).toEqual(["manual", "auto", "manual", 2]);
	});

	describe("a plugin that refuses the Start after a wait", () => {
		const field = (path: "start" | "length") => visible<HTMLInputElement>(`[data-${path}-mount] input`);
		const edits = (path: "start" | "length", text: string) => {
			field(path).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
			field(path).value = text;
		};
		/** Steps the Start, and returns what refuses it once called */
		const step = (): (() => Promise<unknown>) => {
			let answer: (result: unknown) => void;
			const waits = new Promise(resolve => {
				answer = resolve;
			});
			context.unstable_actions.wrap("clip.timing", action => ({ ...action, run: () => waits }));
			visible('[data-start-mount] [data-step="1"]').click();
			return () => {
				answer({ status: "noop", message: "Locked by Acme" });
				return new Promise(resolve => {
					setTimeout(resolve);
				});
			};
		};

		it("puts the Start back and leaves the Length typed since", async () => {
			await open("clip", TEXT);
			const refuse = step();
			const stepped = field("start").value;
			edits("length", "7");
			await refuse();

			expect([stepped, field("start").value, field("length").value]).toEqual(["2.1s", "2.0s", "7"]);
		});

		it("leaves the Start typed since for another clip", async () => {
			await open("clip", TEXT, TEXT);
			const refuse = step();
			await select(2, "clip");
			edits("start", "9");
			await refuse();

			expect(field("start").value).toBe("9");
		});

		it.each<[string, () => void]>([
			["as it is", () => field("start").blur()],
			["with Escape", () => field("start").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))]
		])("leaves the Start while it is edited, and puts it back once left %s", async (_, leave) => {
			await open("clip", TEXT);
			const refuse = step();
			field("start").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
			await refuse();
			const during = [field("start").value, field("start").readOnly];
			leave();

			expect([during, field("start").value, clips()[1].start]).toEqual([["2.1s", false], "2.0s", 2]);
		});
	});

	const DOCKED: PluginLayouts = { desktop: { properties: "right" } };

	const SLIDERS: [bar: string, plugin: string, mode: string, asset: Clip["asset"], slider: string, docked: PluginLayouts | null][] = [
		["the clip bar", "clip-toolbars", "clip", TEXT, "[type=range]", null],
		["the rich text bar", "clip-toolbars", "asset", { type: "rich-text", text: "Hi" }, "[data-padding-top-slider]", null],
		[
			"the media bar",
			"clip-toolbars",
			"asset",
			{ type: "image", src: "https://example.com/a.png" },
			"[data-opacity-slider-mount] [type=range]",
			null
		],
		["the svg bar", "clip-toolbars", "asset", { type: "svg", src: '<svg xmlns="http://www.w3.org/2000/svg"/>' }, "[type=range]", null],
		["the docked panel", "clip-toolbars", "clip", TEXT, "[type=range]", DOCKED],
		["the text-to-image bar", "generation", "asset", { type: "text-to-image", prompt: "Hi" }, "[type=range]", null],
		["the text-to-speech bar", "generation", "asset", { type: "text-to-speech", text: "Hi", voice: "Amy" }, "[type=range]", null]
	];
	const ENDS: [string, (plugin: string) => void][] = [
		["its plugin goes", plugin => edit.removePlugin(plugin)],
		["the UI goes", () => ui?.dispose()],
		[
			"the UI goes after the canvas",
			() => {
				canvas.dispose();
				ui?.dispose();
			}
		]
	];

	describe.each(ENDS)("keep a drag still open as %s, in one step to undo, in", (_, end) => {
		it.each(SLIDERS)("%s", async (_bar, plugin, mode, asset, range, docked) => {
			await open(mode, asset);
			if (docked) context.unstable_setLayout(docked);
			if (docked) await run("properties.tool", { tool: "clip-toolbars:position" });
			const clip = () => JSON.stringify(clips()[1]);
			const before = clip();
			const slider = document.querySelector<HTMLInputElement>(`${docked ? ".ss-properties" : ".visible"} ${range}`)!;
			slider.dispatchEvent(new Event("pointerdown", { bubbles: true }));
			slider.value = "50";
			slider.dispatchEvent(new Event("input", { bubbles: true }));
			const dragged = clip();
			end(plugin);
			await pause();
			const kept = clip();
			await edit.undo();

			expect([dragged === before, kept, clip()]).toEqual([false, dragged, before]);
		});
	});

	it.each([
		["our toolbar", "[data-shotstack-studio] > .visible", {}],
		["the docked panel", ".ss-properties .visible", DOCKED]
	])("follow in %s as a load changes the selected clip's type in its place", async (_, bars, layout) => {
		await open("asset", TEXT);
		context.unstable_setLayout(layout);
		const shown = () => document.querySelector(bars)?.className;
		const load = async (asset: Clip["asset"]) => {
			const next = edit.getEdit({ includeIds: true });
			next.timeline.tracks[0].clips[1].asset = asset;
			await edit.loadEdit(next);
			return shown();
		};
		const told = selects();

		expect([shown(), await load({ type: "rich-text", text: "Hi" }), told]).toEqual(["ss-toolbar ss-text-toolbar visible", "ss-toolbar visible", []]);
	});

	it("follow in our toolbar and the docked panel as a generation gives the clip an asset of another type", async () => {
		const [clipId] = await open("asset", { type: "text-to-speech", text: "Hi", voice: "Amy" } as Clip["asset"]);
		context.unstable_registerGenerator({ generate: async () => ({ url: "https://example.com/a.mp3" }) });
		const bar = () => document.querySelector("[data-shotstack-studio] > .visible")?.className;
		const row = () => [...document.querySelectorAll<HTMLElement>(".ss-properties-tool")].map(({ dataset }) => dataset["tool"]);
		const before = bar();
		await edit.generateClip(clipId);
		const after = bar();
		await edit.undo();
		context.unstable_setLayout({ desktop: { properties: "right" } });
		const prompts = row();
		await edit.generateClip(clipId);

		expect([before, after, prompts.includes("clip-toolbars:duck"), row().includes("clip-toolbars:duck")]).toEqual([
			"ss-tts-toolbar visible",
			"ss-media-toolbar visible",
			false,
			true
		]);
	});

	describe("with a second clip selected behind the one they show", () => {
		const bar = () => document.querySelector("[data-shotstack-studio] > .visible")?.className;
		const both = async (): Promise<void> => {
			const ids = await open("asset", TEXT, TEXT);
			edit.selectClips([ids[1], ids[0]]);
		};
		const load = async (at: number): Promise<void> => {
			const next = edit.getEdit({ includeIds: true });
			next.timeline.tracks[0].clips[at].asset = { type: "rich-text", text: "Hi" };
			await edit.loadEdit(next);
		};

		it("stay as they are, with the popup open, as the second clip's type changes", async () => {
			await both();
			visible('[data-action="text-edit-toggle"]').click();
			await load(2);

			expect([bar(), isOpen("[data-text-edit-popup]"), edit.editorState.get().selection.length]).toEqual([
				"ss-toolbar ss-text-toolbar visible",
				true,
				2
			]);
		});

		it.each<[string, () => Promise<unknown>, string]>([
			["a mode picked", () => run("toolbar.mode", { mode: "clip" }), "ss-clip-toolbar visible"],
			["a change of type", () => load(1), "ss-toolbar visible"]
		])("follow %s once the second clip is deleted", async (_, act, shown) => {
			await both();
			await edit.deleteClip(0, 2);
			await act();

			expect([edit.editorState.get().selection.length, bar()]).toEqual([1, shown]);
		});

		it("follow a tool picked in the docked panel once the second clip is deleted", async () => {
			await both();
			context.unstable_setLayout({ desktop: { properties: "right" } });
			const tools = () => [...document.querySelectorAll<HTMLElement>(".ss-properties-tool")];
			const current = () => tools().find(tool => tool.hasAttribute("aria-current"))?.dataset["tool"];
			await edit.deleteClip(0, 2);
			const before = current();
			tools().at(-1)!.click();

			expect([before, current()]).toEqual(["clip-toolbars:edit", "clip-toolbars:timing"]);
		});
	});

	it("offer the prompt of a clip that a load leaves still to generate", async () => {
		await open("asset", TEXT);
		const offered = () =>
			[...document.querySelectorAll<HTMLElement>(".visible .ss-toolbar-mode-btn:not([hidden])")].map(({ dataset }) => dataset["mode"]);
		const before = offered();
		const next = edit.getEdit({ includeIds: true });
		next.timeline.tracks[0].clips[1].asset = IMAGE;
		await edit.loadEdit(next);

		expect([before, offered()]).toEqual([
			["asset", "clip"],
			["asset", "clip", "generate"]
		]);
	});

	it("keep a popup open through a load that keeps the clip's type", async () => {
		await open("asset", TEXT);
		visible('[data-action="text-edit-toggle"]').click();
		const before = isOpen("[data-text-edit-popup]");
		const next = edit.getEdit({ includeIds: true });
		next.timeline.tracks[0].clips[1].asset = { type: "text", text: "Bye" };
		await edit.loadEdit(next);

		expect([before, isOpen("[data-text-edit-popup]"), words()]).toEqual([true, true, ["Bye"]]);
	});
});
