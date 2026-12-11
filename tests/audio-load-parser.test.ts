import { AudioLoadParser } from "@loaders/audio-load-parser";
import { Howl } from "howler";

const on = jest.fn();

jest.mock("howler", () => ({
	Howl: jest.fn().mockImplementation(() => ({ on }))
}));

jest.mock("pixi.js", () => ({
	ExtensionType: { LoadParser: "load-parser" },
	LoaderParserPriority: { Normal: 0 }
}));

describe("AudioLoadParser", () => {
	afterEach(() => {
		jest.useRealTimers();
	});

	it("returns null when Howler never reports a load result", async () => {
		jest.useFakeTimers();
		globalThis.Howl = Howl;
		const loading = new AudioLoadParser().load("https://example.com/stalled.mp3");

		await jest.advanceTimersByTimeAsync(30_000);

		await expect(loading).resolves.toBeNull();
	});
});
