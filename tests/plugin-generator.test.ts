/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { Studio, PluginGenerator } from "@core/plugins";
import type { Clip } from "@schemas";

// A generated image's pending overlay builds a filter that probes WebGL; any property or call on this context returns it
const gl: unknown = new Proxy(() => gl, { get: (_target, key) => (key === "then" ? undefined : gl), apply: () => gl });
Object.assign(HTMLCanvasElement.prototype, { getContext: () => gl });

const CATALOGUE: PluginGenerator["catalogue"] = {
	models: [{ model: "fast", type: "image", options: { type: "object", properties: { seed: { type: "integer" } }, additionalProperties: false } }]
};

let edit: Edit;
let clipId: string;

const HARBOUR = "https://cdn.example.com/harbour.png";
const MINE = { type: "image", src: "https://example.com/mine.png" } as const;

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
	setup: (studio: Studio) => studio.generation.register({ generate: () => new Promise(() => {}), ...generator })
});

const tick = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});

const srcOf = (id: string) => (edit.getClipById(id)?.asset as { src?: string }).src;

afterEach(() => {
	edit.dispose();
	jest.restoreAllMocks();
	document.body.replaceChildren();
});

describe("a plugin's generator", () => {
	it("gives its price, and opens its own settings for the clip's model", async () => {
		await load();
		const onSettings = jest.fn();
		const generator = provider("acme-generator", { catalogue: CATALOGUE, status: () => ({ text: "3 credits" }), onSettings });
		edit.use(generator);
		const { generation } = edit.use({ name: "acme-bar", setup: given => given });
		edit.selectClip(0, 0);
		await tick();

		expect([generation.status(clipId)?.text, generation.openSettings(clipId), onSettings.mock.calls]).toEqual([
			"3 credits",
			true,
			[[{ clipId, model: "fast" }]]
		]);
	});

	it("replaces the prompt with the file", async () => {
		await load({ type: "image", prompt: "A harbour at dusk", model: "fast", options: { seed: 4 } });
		const before = edit.getEdit();
		edit.use(provider("acme-generator", { generate: async () => ({ url: HARBOUR }) }));
		await edit.generateClip(clipId);
		const after = edit.getEdit().timeline.tracks[0].clips[0].asset;
		await edit.undo();

		expect(after).toEqual({ type: "image", src: HARBOUR });
		expect(edit.getEdit()).toEqual(before);
	});

	it("keeps the prompt beside the file when asked, and undoes both in one step", async () => {
		await load();
		const before = edit.getEdit();
		edit.use(provider("acme-generator", { generate: async () => ({ url: HARBOUR }), keepPrompt: true }));
		await edit.generateClip(clipId);
		const after = edit.getEdit().timeline.tracks[0].clips[0].asset;
		await edit.undo();

		expect(after).toEqual({ type: "image", prompt: "A harbour at dusk", model: "fast", src: HARBOUR });
		expect(edit.getEdit()).toEqual(before);
	});

	it("leaves alone a file that was put in while it was at work", async () => {
		await load();
		const { actions } = edit.use({ name: "acme-bar", setup: given => given });
		edit.use(provider("acme-generator", { generate: async () => ({ url: HARBOUR }) }));

		await Promise.all([edit.generateClip(clipId), actions.run("clip.replace", { clipId, ...MINE })]);
		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).toEqual(MINE);
	});

	it("shows on a clip only while the clip has a prompt", async () => {
		await load();
		const { actions, generation } = edit.use({ name: "acme-bar", setup: given => given });
		let fail!: (reason: Error) => void;
		const generate = () =>
			new Promise<never>((_resolve, reject) => {
				fail = reject;
			});
		edit.use(provider("acme-generator", { generate }));
		const heard: unknown[] = [];
		generation.on(id => heard.push(generation.clipState(id!)?.status));

		const making = edit.generateClip(clipId);
		await actions.run("clip.replace", { clipId, ...MINE });
		expect([generation.clipState(clipId), actions.can("clip.split", { clipId, time: 1 })]).toEqual([undefined, undefined]);
		fail(new Error("No credits"));
		await making;
		expect([generation.clipState(clipId), heard]).toEqual([undefined, ["generating", undefined]]);

		await edit.undo();
		expect(generation.clipState(clipId)).toEqual({ status: "failed", error: "No credits" });
		const trying = actions.live("clip.replace");
		trying.show({ clipId, ...MINE });
		expect(generation.clipState(clipId)).toBeUndefined();
		trying.cancel();
		expect(generation.clipState(clipId)?.status).toBe("failed");
	});

	it("turns a generative type into a plain asset", async () => {
		await load({ type: "text-to-speech", text: "Hello", voice: "Joanna" });
		edit.use(provider("acme-generator", { generate: async () => ({ url: HARBOUR }) }));
		await edit.generateClip(clipId);

		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).toEqual({ type: "audio", src: HARBOUR });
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

		expect(second).toThrow('Plugin "other-generator" cannot register a generator: plugin "acme-generator" has one');
		edit.removePlugin("acme-generator");
		expect(second).not.toThrow();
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
