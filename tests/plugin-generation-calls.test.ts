/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { GenerationStatusProvider } from "@core/generation/generation-status";
import type { PluginContext, PluginGenerator } from "@core/plugins";
import { UIController } from "@core/ui/ui-controller";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import standInCanvas from "./helpers/stand-in-canvas";

// A generated image's pending overlay builds a filter that probes WebGL; any property or call on this context returns it
const gl: unknown = new Proxy(() => gl, { get: (_target, key) => (key === "then" ? undefined : gl), apply: () => gl });
Object.assign(HTMLCanvasElement.prototype, { getContext: () => gl });

type Catalogue = NonNullable<PluginGenerator["catalogue"]>;
const catalogue = (): Catalogue =>
	({
		models: [
			{
				model: "fast",
				type: "image",
				options: { type: "object", properties: { size: { type: "string", enum: ["small", "large"] } }, additionalProperties: false }
			},
			// Studio has no field for an object, so only the host's settings can fill this one
			{
				model: "planned",
				type: "image",
				options: { type: "object", properties: { plan: { type: "object" } }, required: ["plan"], additionalProperties: false }
			}
		]
	}) as unknown as Catalogue;

/** As a reactive store hands objects out: a proxy at every level */
const reactive = <T extends object>(value: T): T =>
	new Proxy(value, {
		get: (target, key) => {
			const held = Reflect.get(target, key);
			return typeof held === "object" && held !== null ? reactive(held) : held;
		}
	});

const HARBOUR = "https://cdn.example.com/harbour.png";
const toGenerate = (prompt: string, start: number) => ({ asset: { type: "image", prompt, model: "fast" }, start, length: 2 }) as Clip;
const template = (...tracks: Clip[][]) => ({
	timeline: { tracks: tracks.map(clips => ({ clips })) },
	output: { size: { width: 1920, height: 1080 }, format: "mp4" as const }
});

let edit: Edit;
let context: PluginContext;
let ids: string[];
let finish: (result: { url: string }) => void;
let refuse: (error: Error) => void;

const calls = () => context.unstable_generation;
const tick = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

/** Two clips on the top track and one below, each still to generate */
beforeEach(async () => {
	edit = new Edit(template([toGenerate("A harbour", 0), toGenerate("A lighthouse", 2)], [toGenerate("A gull", 0)]));
	// jsdom decodes no images
	jest.spyOn(edit.assetLoader, "load").mockResolvedValue(pixi.Texture.WHITE);
	jest.spyOn(edit.assetLoader, "rejectAsset").mockResolvedValue(undefined);
	await edit.load();
	ids = [edit.getClipId(0, 0)!, edit.getClipId(0, 1)!, edit.getClipId(1, 0)!];
	edit.use({
		name: "acme-reader",
		setup: given => {
			context = given;
		}
	});
});

afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
	document.body.replaceChildren();
});

/** A generator that waits for `finish` or `refuse` */
const register = (given?: Catalogue) =>
	edit.registerAssetGenerator(
		() =>
			new Promise((resolve, reject) => {
				finish = resolve;
				refuse = reject;
			}),
		{ catalogue: given }
	);

const names = (type: string) =>
	calls()
		.models(type)
		?.map(({ model }) => model);

/** What each run of a listener is given, and what it reads of that clip */
const listen = (on = calls()) => {
	const heard: unknown[] = [];
	const stop = on.on(clipId => {
		const id = clipId ?? "";
		heard.push([ids.indexOf(id), on.clipState(id)?.status, on.status(id)?.text]);
	});
	return { heard, stop };
};

describe("a plugin's generation calls", () => {
	it.each<[string, () => void, string, string[] | undefined]>([
		["nothing without a generator", () => {}, "image", undefined],
		["nothing while the generator has no catalogue", () => register(), "image", undefined],
		["an empty list for a type the catalogue has none of", () => register(catalogue()), "audio", []],
		["an empty list for a type nothing generates", () => register(catalogue()), "text-to-image", []],
		["the type's models, less one that needs settings nothing has registered", () => register(catalogue()), "image", ["fast"]],
		[
			"every model of the type once settings register",
			() => {
				register(catalogue());
				edit.registerGenerationSettings(() => {});
			},
			"image",
			["fast", "planned"]
		],
		["the models of a host's reactive catalogue", () => register(reactive(catalogue())), "image", ["fast"]]
	])("models gives %s", (_, given, type, expected) => {
		given();

		expect(names(type)).toEqual(expected);
	});

	it("models are a copy", () => {
		const given = catalogue();
		register(given);
		const first = calls().models("image")?.[0] as { name: string; options: Array<{ title: string; values: string[] }> } | undefined;
		Object.assign(first ?? {}, { name: "Mine" });
		Object.assign(first?.options[0] ?? {}, { title: "Mine" });
		first?.options[0].values.push("huge");

		expect([calls().models("image"), given]).toEqual([
			[
				{
					model: "fast",
					type: "image",
					optionNames: ["size"],
					options: [{ name: "size", title: "size", type: "string", required: false, values: ["small", "large"], hasDefault: false }],
					unsupported: []
				}
			],
			catalogue()
		]);
	});

	it.each<[string, GenerationStatusProvider | undefined, unknown[]]>([
		[
			"none",
			undefined,
			[
				[0, "generating", undefined],
				[0, undefined, undefined]
			]
		],
		// The host prices the clip again as `src` lands on it
		[
			"one given at once",
			() => ({ text: "3 credits" }),
			[
				[0, "generating", "3 credits"],
				[0, "generating", undefined],
				[0, "generating", "3 credits"],
				[0, undefined, "3 credits"]
			]
		],
		[
			"one it waits for",
			async () => ({ text: "3 credits" }),
			[
				[0, "generating", "3 credits"],
				[0, "generating", undefined],
				[0, "generating", "Checking generation…"],
				[0, "generating", "3 credits"],
				[0, undefined, "3 credits"]
			]
		]
	])("status follows a generation, with a host's note of %s", async (_, provider, expected) => {
		register(catalogue());
		if (provider) edit.registerGenerationStatus(provider);
		edit.selectClip(0, 0);
		await tick();
		const { heard } = listen();
		const generation = edit.generateClip(ids[0]);
		finish({ url: HARBOUR });
		await generation;
		await tick();

		expect(heard).toEqual(expected);
	});

	it("clipState says why a generation failed, as a copy", async () => {
		register();
		const generation = edit.generateClip(ids[0]);
		refuse(new Error("The provider refused the prompt"));
		await generation;
		Object.assign(calls().clipState(ids[0]) ?? {}, { error: "Mine" });

		expect(calls().clipState(ids[0])).toEqual({ status: "failed", error: "The provider refused the prompt" });
	});

	it("status is a copy whose action is the host's", () => {
		const note = {
			text: "Add credits",
			tone: "error" as const,
			opened: 0,
			onActivate() {
				this.opened += 1;
			}
		};
		register();
		edit.registerGenerationStatus(() => note);
		edit.selectClip(0, 0);
		const given = calls().status(ids[0]);
		given?.onActivate?.();
		Object.assign(given ?? {}, { text: "Mine" });

		expect([note.opened, calls().status(ids[0])]).toEqual([1, { text: "Add credits", tone: "error", onActivate: expect.any(Function) }]);
	});

	it("on fires when a generator registers or goes, and when its settings do", () => {
		const heard: unknown[] = [];
		calls().on(clipId => heard.push([clipId, calls().hasGenerator(), calls().hasSettings()]));
		edit.use({
			name: "acme-generator",
			setup: ({ unstable_registerGenerator }) => unstable_registerGenerator({ generate: async () => ({ url: HARBOUR }) })
		});
		const takeBack = edit.registerGenerationSettings(() => {});
		takeBack();
		edit.removePlugin("acme-generator");

		expect(heard).toEqual([
			[undefined, true, false],
			[undefined, true, true],
			[undefined, true, false],
			[undefined, false, false]
		]);
	});

	it.each<[string, () => Promise<unknown>, unknown[]]>([
		["it is deleted", () => edit.deleteClipById(ids[1]), [[1, undefined, undefined]]],
		[
			"its track is deleted",
			() => edit.deleteTrack(0),
			[
				[0, undefined, undefined],
				[1, undefined, undefined],
				// The note on the selected clip goes last
				[0, undefined, undefined]
			]
		],
		[
			"the edit reloads",
			() => edit.loadEdit(template([toGenerate("A pier", 0)])),
			[
				[0, undefined, undefined],
				[0, undefined, undefined],
				[1, undefined, undefined]
			]
		]
	])("on tells of a generation dropped as %s", async (_, drop, expected) => {
		register();
		edit.registerGenerationStatus(() => ({ text: "3 credits" }));
		edit.selectClip(0, 0);
		edit.generateClip(ids[0]);
		edit.generateClip(ids[1]);
		const { heard } = listen();
		await drop();

		expect(heard).toEqual(expected);
	});

	it("on tells of a deleted clip after clip:deleted", async () => {
		register();
		edit.generateClip(ids[0]);
		const heard: string[] = [];
		edit.events.on(EditEvent.ClipDeleted, () => heard.push("clip:deleted"));
		calls().on(() => heard.push("generation"));
		await edit.deleteClipById(ids[0]);

		expect(heard).toEqual(["clip:deleted", "generation"]);
	});

	it("clipState gives nothing for a clip that is gone, before its generation is dropped", async () => {
		const read: unknown[] = [];
		register();
		edit.generateClip(ids[0]);
		edit.selectClip(0, 0);
		context.unstable_onTransaction({
			veto: () => {
				read.push(["veto", calls().clipState(ids[0])]);
				return undefined;
			}
		});
		context.on(EditEvent.SelectionCleared, () => read.push(["selection:cleared", calls().clipState(ids[0])]));
		await edit.deleteClipById(ids[0]);

		expect(read).toEqual([
			["veto", undefined],
			["selection:cleared", undefined]
		]);
	});

	it("no listener of a plugin runs once its signal aborts, though removal fails the generation it had under way", () => {
		const heard: unknown[] = [];
		edit.use({
			name: "acme-generator",
			setup: ({ on, signal, unstable_registerGenerator, unstable_generation }) => {
				unstable_registerGenerator({ generate: () => new Promise(() => {}), onSettings: () => {} });
				on(EditEvent.ClipGenerationStarted, () => heard.push(["on started", signal.aborted]));
				on(EditEvent.ClipGenerationFailed, () => heard.push(["on failed", signal.aborted]));
				unstable_generation.on(() => heard.push(["unstable_generation.on", signal.aborted]));
			}
		});
		edit.generateClip(ids[0]);
		edit.removePlugin("acme-generator");

		expect(heard).toEqual([
			["on started", false],
			["unstable_generation.on", false]
		]);
	});

	it("on's listener can write to the edit as a delete drops a generation", async () => {
		register();
		edit.generateClip(ids[0]);
		let written: Promise<unknown> | undefined;
		calls().on(() => {
			written ??= edit.updateClipById(ids[1], { opacity: 0.5 });
		});
		await edit.deleteClipById(ids[0]);

		expect([await written, edit.getClipById(ids[1])?.opacity]).toEqual([{ status: "success" }, 0.5]);
	});

	it("on stops by its own call and with its plugin, and a listener that throws stops no other", () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const late = context.unstable_generation;
		calls().on(() => {
			throw new Error("boom");
		});
		const first = listen();
		const second = listen();
		register();
		first.stop();
		register();
		edit.removePlugin("acme-reader");
		const third = listen(late);
		register();

		expect([first.heard.length, second.heard.length, third.heard.length, error.mock.calls.length]).toEqual([1, 2, 0, 2]);
	});

	it("reads nothing for an id the edit never had", () => {
		register();
		edit.registerGenerationStatus(() => ({ text: "3 credits" }));
		edit.selectClip(0, 0);

		expect([calls().status(ids[0])?.text, calls().status("never"), calls().clipState("never")]).toEqual(["3 credits", undefined, undefined]);
	});

	it("openSettings opens the host's settings on the clip and its model, while the host has any", async () => {
		const open = jest.fn();
		const { asset } = edit.getClipById(ids[2])!;
		await edit.updateClipById(ids[2], { asset: { ...asset, model: undefined } } as Partial<Clip>);
		const before = calls().openSettings(ids[0]);
		const takeBack = edit.registerGenerationSettings(open);
		const during = [ids[0], ids[2], "never"].map(id => calls().openSettings(id));
		takeBack();

		expect([before, during, calls().openSettings(ids[0]), open.mock.calls]).toEqual([
			false,
			[true, false, false],
			false,
			[[{ clipId: ids[0], model: "fast" }]]
		]);
	});
});

describe("our generate bar", () => {
	it('stays on "Generating…" through a delete a plugin refuses, and shows the result', async () => {
		register(catalogue());
		edit.use({
			name: "acme-keep",
			setup: ({ unstable_onTransaction }) =>
				unstable_onTransaction({ veto: ({ clips }) => (clips.some(({ after }) => !after) ? "Clips stay" : undefined) })
		});
		const ui = UIController.create(edit, standInCanvas(), { selectionHandles: false });
		ui.mount(document.body);
		const label = () => document.querySelector(".ss-generate-toolbar.visible [data-generate-label]")?.textContent;
		edit.selectClip(0, 0);
		const generation = edit.generateClip(ids[0]);
		const refused = await edit.deleteClipById(ids[0]);
		edit.selectClip(0, 0);
		const during = label();
		finish({ url: HARBOUR });
		await generation;

		expect([refused.status, during, label(), edit.getClipById(ids[0])?.asset]).toEqual([
			"noop",
			"Generating…",
			"Generate",
			{ type: "image", prompt: "A harbour", model: "fast", src: HARBOUR }
		]);
		ui.dispose();
	});
});
