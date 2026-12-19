/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import type { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { PluginContext, PluginGenerator } from "@core/plugins";
import { UIController } from "@core/ui/ui-controller";
import type { Clip } from "@schemas";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// A generated image's pending overlay builds a filter that probes WebGL; any property or call on this context returns it
const gl: unknown = new Proxy(() => gl, { get: (_target, key) => (key === "then" ? undefined : gl), apply: () => gl });
Object.assign(HTMLCanvasElement.prototype, { getContext: () => gl });

const canvas = {
	setUIController: jest.fn(),
	getLayoutTier: () => undefined,
	setStageReserve: jest.fn(),
	getContentBounds: () => ({ top: 0, left: 0, right: 1920, bottom: 1080 })
} as unknown as Canvas;

const CATALOGUE: PluginGenerator["catalogue"] = {
	models: [{ model: "fast", type: "image", options: { type: "object", properties: { seed: { type: "integer" } }, additionalProperties: false } }]
};

let edit: Edit;
let ui: UIController | undefined;
let clipId: string;

const HARBOUR = "https://cdn.example.com/harbour.png";

async function load(asset: object = { type: "image", prompt: "A harbour at dusk", model: "fast" }): Promise<void> {
	edit = new Edit({
		timeline: { tracks: [{ clips: [{ asset, start: 0, length: 2 } as Clip] }] },
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
	await edit.load();
	clipId = edit.getClipId(0, 0)!;
}

/** A plugin whose generator never finishes unless `generator` says otherwise */
const provider = (name: string, generator: Partial<PluginGenerator> = {}) => ({
	name,
	setup: (context: PluginContext) => context.unstable_registerGenerator({ generate: () => new Promise(() => {}), ...generator })
});

const tick = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

const srcOf = (id: string) => (edit.getClipById(id)?.asset as { src?: string }).src;

afterEach(() => {
	ui?.dispose();
	ui = undefined;
	edit.dispose();
	jest.restoreAllMocks();
	document.body.replaceChildren();
});

describe("a plugin's generator", () => {
	it("shows its price beside Generate and opens its own settings from Options", async () => {
		await load();
		const onSettings = jest.fn();
		edit.use(provider("acme-generator", { catalogue: CATALOGUE, status: () => ({ text: "3 credits" }), onSettings }));
		ui = UIController.create(edit, canvas, { selectionHandles: false });
		ui.mount(document.body);
		edit.selectClip(0, 0);
		await tick();
		document.querySelector<HTMLButtonElement>(".ss-generate-toolbar [data-options-picker]")!.click();

		expect([document.querySelector(".ss-generate-toolbar [data-generate-note]")?.textContent, onSettings.mock.calls]).toEqual([
			"3 credits",
			[[{ clipId, model: "fast" }]]
		]);
	});

	it.each([
		["a prompt", { type: "image", prompt: "A harbour at dusk", model: "fast", options: { seed: 4 } }, { type: "image", src: HARBOUR }],
		["a generative type", { type: "text-to-speech", text: "Hello", voice: "Joanna" }, { type: "audio", src: HARBOUR }]
	])("writes what it generates over %s as a plain asset, leaving out what generated it", async (_, asset, written) => {
		await load(asset);
		edit.use(provider("acme-generator", { generate: async () => ({ url: HARBOUR }) }));
		await edit.generateClip(clipId);

		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).toEqual(written);
	});

	it("leaves out a merge field the prompt was bound to", async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", prompt: "{{ PLACE }}", model: "fast" }, start: 0, length: 2 } as Clip] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" },
			merge: [{ find: "PLACE", replace: "A harbour at dusk" }]
		});
		await edit.load();
		edit.use(provider("acme-generator", { generate: async () => ({ url: HARBOUR }) }));
		await edit.generateClip(edit.getClipId(0, 0)!);

		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).toEqual({ type: "image", src: HARBOUR });
	});

	it("goes with its plugin: a generation under way fails, and nothing it returns is written", async () => {
		await load();
		let finish!: (result: { url: string }) => void;
		let signal!: AbortSignal;
		edit.use(
			provider("acme-generator", {
				generate: request => {
					({ signal } = request);
					return new Promise(resolve => {
						finish = resolve;
					});
				}
			})
		);
		const failed = jest.fn();
		edit.events.on(EditEvent.ClipGenerationFailed, failed);
		const generation = edit.generateClip(clipId);
		await tick();
		edit.removePlugin("acme-generator");
		finish({ url: "https://cdn.example.com/late.png" });
		await generation;

		expect([signal.aborted, failed.mock.calls, edit.getClipGenerationState(clipId), edit.hasAssetGenerator(), srcOf(clipId)]).toEqual([
			true,
			[[{ clipId, error: "Generation was cancelled" }]],
			{ status: "failed", error: "Generation was cancelled" },
			false,
			undefined
		]);
	});

	it("takes its catalogue, price and settings with it", async () => {
		await load();
		edit.use(provider("acme-generator", { catalogue: CATALOGUE, status: () => ({ text: "3 credits" }), onSettings: () => {} }));
		edit.selectClip(0, 0);
		await tick();
		const held = [edit.getGenerationModels("image")?.length, edit.getGenerationStatus(clipId)?.text, typeof edit.generationSettings];
		edit.removePlugin("acme-generator");

		expect([held, [edit.getGenerationModels("image"), edit.getGenerationStatus(clipId), edit.generationSettings]]).toEqual([
			[1, "3 credits", "function"],
			[undefined, undefined, undefined]
		]);
	});

	it("is the edit's only generator until its plugin is removed", async () => {
		await load();
		edit.use(provider("acme-generator"));
		const second = () => edit.use(provider("other-generator"));
		const replace = () => edit.registerAssetGenerator(async () => ({ url: "unused" }));

		expect(second).toThrow('Plugin "other-generator" cannot register a generator: plugin "acme-generator" has one');
		expect(replace).toThrow('registerAssetGenerator() cannot replace the generator of plugin "acme-generator"');
		edit.removePlugin("acme-generator");
		expect(second).not.toThrow();
		edit.removePlugin("other-generator");
		expect(replace).not.toThrow();
	});

	it("waits for the one registerAssetGenerator gave", async () => {
		await load();
		edit.registerAssetGenerator(async () => ({ url: "unused" }));

		expect(() => edit.use(provider("acme-generator"))).toThrow(
			'Plugin "acme-generator" cannot register a generator: the edit has one from registerAssetGenerator()'
		);
	});

	it("fails nothing when the edit is disposed", async () => {
		await load();
		edit.use(provider("acme-generator"));
		const failed = jest.fn();
		edit.events.on(EditEvent.ClipGenerationFailed, failed);
		edit.generateClip(clipId);
		await tick();
		edit.dispose();

		expect(failed).not.toHaveBeenCalled();
	});
});

describe("registerAssetGenerator", () => {
	it("keeps the prompt beside what it generates", async () => {
		await load();
		edit.registerAssetGenerator(async () => ({ url: HARBOUR }));
		await edit.generateClip(clipId);

		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).toEqual({ type: "image", prompt: "A harbour at dusk", model: "fast", src: HARBOUR });
	});

	// Hosts register again whenever their catalogue changes
	it("replaces its own generator and lets a generation under way finish", async () => {
		await load();
		let finish!: (result: { url: string }) => void;
		edit.registerAssetGenerator(
			() =>
				new Promise(resolve => {
					finish = resolve;
				})
		);
		const generation = edit.generateClip(clipId);
		await tick();
		edit.registerAssetGenerator(async () => ({ url: "unused" }));
		finish({ url: "https://cdn.example.com/first.png" });
		await generation;

		expect(srcOf(clipId)).toBe("https://cdn.example.com/first.png");
	});
});
