/**
 * @jest-environment jsdom
 */
import { AudioPlayer } from "@canvas/players/audio-player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import type { AudioAsset, Clip } from "@schemas";

import { mountStudio } from "./helpers/studio-canvas";

// Each file is measured once `land` is called for it
const mockLanding = new Map<string, (blocks: Float64Array) => void>();
jest.mock("@core/audio/loudness", () => ({
	decodeLoudnessBlocks: (src: string) =>
		new Promise(resolve => {
			mockLanding.set(src, resolve);
		})
}));

const url = (name: string) => `https://cdn.example/${name}.mp3`;
const audio = (name: string, extra: Partial<AudioAsset> = {}): Clip => ({
	asset: { type: "audio", src: url(name), volume: 1, ...extra },
	start: 0,
	length: 10
});
const BED = audio("bed", { duck: { under: ["alias://voice"] } });

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;
let voice: string;
let bed: string;

const land = (...names: string[]) => names.forEach(name => mockLanding.get(url(name))!(new Float64Array(200).fill(0.01)));
const flush = () => jest.advanceTimersByTimeAsync(0);

/** What `asked` has settled to so far, or "waiting" */
const soFar = async (asked: Promise<unknown>) => {
	await flush();
	return Promise.race([asked, Promise.resolve("waiting")]);
};

beforeEach(async () => {
	jest.spyOn(AudioPlayer.prototype, "load").mockResolvedValue(undefined);
	({ edit, canvas } = await mountStudio());
	context = edit.use({ name: "acme-ducks", setup: given => given });
	await edit.loadEdit({
		timeline: { tracks: [{ clips: [{ ...audio("voice"), alias: "voice" }] }, { clips: [BED] }] },
		output: { format: "mp4", size: { width: 1280, height: 720 } }
	});
	[voice, bed] = [edit.getClipId(0, 0)!, edit.getClipId(1, 0)!];
	jest.useFakeTimers();
});

afterEach(() => {
	jest.useRealTimers();
	jest.restoreAllMocks();
	mockLanding.clear();
	canvas.dispose();
	edit.dispose();
});

describe("a clip's duck levels", () => {
	it("wait for every file, however long one takes", async () => {
		const asked = context.unstable_getDuckLevels(bed);
		land("voice");
		await jest.advanceTimersByTimeAsync(31_000);
		const waiting = await soFar(asked);
		await jest.advanceTimersByTimeAsync(4_000);
		land("bed");

		expect([waiting, await soFar(asked)]).toEqual(["waiting", new Map([["alias://voice", expect.any(Number)]])]);
	});

	it("come as a copy", async () => {
		land("voice", "bed");
		await flush();
		const [first, second] = [await context.unstable_getDuckLevels(bed), await context.unstable_getDuckLevels(bed)];
		(first as Map<string, number>).clear();

		expect([second?.size, (await context.unstable_getDuckLevels(bed))?.size]).toEqual([1, 1]);
	});

	it("are null for a clip that doesn't duck, one that isn't there, and one deleted meanwhile", async () => {
		const asked = [voice, "gone", bed].map(clipId => context.unstable_getDuckLevels(clipId));
		await edit.deleteClipById(bed);
		land("voice", "bed");
		await flush();

		expect(await Promise.all(asked.map(soFar))).toEqual([null, null, null]);
	});

	it("are null at once when the plugin goes, and after", async () => {
		const asked = context.unstable_getDuckLevels(bed);
		edit.removePlugin("acme-ducks");
		const meanwhile = await soFar(asked);
		land("voice", "bed");
		await flush();

		expect([meanwhile, await soFar(context.unstable_getDuckLevels(bed))]).toEqual([null, null]);
	});

	it("leave no listener behind, measured or with the plugin gone", async () => {
		const added = jest.spyOn(context.signal, "addEventListener");
		const removed = jest.spyOn(context.signal, "removeEventListener");
		context.unstable_getDuckLevels(bed);
		land("voice", "bed");
		await flush();
		const measured = removed.mock.calls.length;
		context.unstable_getDuckLevels(bed);
		edit.removePlugin("acme-ducks");

		expect([measured, removed.mock.calls]).toEqual([1, expect.arrayContaining(added.mock.calls)]);
		expect(added).toHaveBeenCalledTimes(2);
	});
});
