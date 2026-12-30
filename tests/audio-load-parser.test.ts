import { AudioLoadParser } from "@loaders/audio-load-parser";
import { Howl } from "howler";

const on = jest.fn();
const off = jest.fn();
const unload = jest.fn();

jest.mock("howler", () => ({
	Howl: jest.fn().mockImplementation(() => ({ on, off, unload, state: () => "loading" }))
}));

jest.mock("pixi.js", () => ({
	ExtensionType: { LoadParser: "load-parser" },
	LoaderParserPriority: { Normal: 0 }
}));

describe("AudioLoadParser", () => {
	afterEach(() => {
		jest.useRealTimers();
		jest.clearAllMocks();
	});

	it("returns null when Howler never reports a load result", async () => {
		jest.useFakeTimers();
		globalThis.Howl = Howl;
		const loading = new AudioLoadParser().load("https://example.com/stalled.mp3");

		await jest.advanceTimersByTimeAsync(30_000);

		await expect(loading).resolves.toBeNull();
		expect(off).toHaveBeenCalledWith("load", expect.any(Function));
		expect(off).toHaveBeenCalledWith("loaderror", expect.any(Function));
		expect(unload).toHaveBeenCalled();
	});
});
