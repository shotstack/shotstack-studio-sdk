/**
 * @jest-environment jsdom
 */

import type { Edit } from "@core/edit-session";
import type { RichTextAsset, ResolvedClip } from "@schemas";
import type * as Pixi from "pixi.js";

let mockRegisterFontFromFile: jest.Mock<Promise<void>, [string, { family: string; weight: string }]>;
let mockValidate: jest.Mock<{ value: unknown }, [unknown]>;
let mockCreateRenderer: jest.Mock<{ render: jest.Mock<Promise<void>, [unknown]> }, [HTMLCanvasElement]>;
let mockRenderFrame: jest.Mock<Promise<unknown[]>, [unknown, number, number]>;
let mockOpenTypeParse: jest.Mock<{ tables: Record<string, unknown> }, [ArrayBuffer]>;
const mockFetch = jest.fn();

jest.mock("pixi.js", () => {
	const { Sprite, Texture } = jest.requireActual<typeof Pixi>("pixi.js");
	const createMockContainer = (): Record<string, unknown> => {
		const children: unknown[] = [];
		const container: Record<string, unknown> = {
			children,
			sortableChildren: true,
			cursor: "default",
			eventMode: "none",
			visible: true,
			label: null as string | null,
			parent: null as unknown,
			scale: { set: jest.fn() },
			pivot: { set: jest.fn() },
			position: { set: jest.fn() },
			zIndex: 0,
			angle: 0,
			alpha: 1,
			skew: { set: jest.fn() },
			addChild: jest.fn((child: { parent?: unknown }) => {
				children.push(child);
				return child;
			}),
			removeChild: jest.fn((child: unknown) => {
				const idx = children.indexOf(child);
				if (idx >= 0) {
					children.splice(idx, 1);
				}
				return child;
			}),
			destroy: jest.fn(() => {
				container["destroyed"] = true;
			}),
			on: jest.fn(),
			setMask: jest.fn(),
			getBounds: jest.fn(() => ({ x: 0, y: 0, width: 640, height: 360 }))
		};
		return container;
	};

	return {
		// eslint-disable-next-line global-require, @typescript-eslint/no-require-imports
		...require("./helpers/pixi-mock-filters").pixiFilterStubs,
		Container: jest.fn().mockImplementation(createMockContainer),
		Texture: { from: jest.fn(Texture.from), WHITE: {} },
		Sprite: jest.fn().mockImplementation((texture: Pixi.Texture) => new Sprite(texture)),
		Graphics: jest.fn().mockImplementation(() => ({
			fillStyle: {},
			rect: jest.fn().mockReturnThis(),
			fill: jest.fn().mockReturnThis(),
			clear: jest.fn().mockReturnThis(),
			moveTo: jest.fn().mockReturnThis(),
			lineTo: jest.fn().mockReturnThis(),
			stroke: jest.fn().mockReturnThis(),
			roundRect: jest.fn().mockReturnThis(),
			destroy: jest.fn()
		})),
		Text: jest.fn().mockImplementation(() => ({
			anchor: { set: jest.fn(), x: 0 },
			position: { set: jest.fn() },
			filters: [],
			text: "",
			x: 0,
			y: 0,
			width: 0,
			height: 0,
			destroy: jest.fn()
		})),
		TextStyle: jest.fn().mockImplementation(() => ({})),
		Rectangle: jest.fn().mockImplementation((x, y, w, h) => ({ x, y, width: w, height: h })),
		Assets: {
			load: jest.fn(),
			unload: jest.fn(),
			cache: { has: jest.fn().mockReturnValue(false) }
		}
	};
});

jest.mock("pixi-filters", () => ({
	AdjustmentFilter: jest.fn().mockImplementation(() => ({})),
	BloomFilter: jest.fn().mockImplementation(() => ({})),
	GlowFilter: jest.fn().mockImplementation(() => ({})),
	OutlineFilter: jest.fn().mockImplementation(() => ({})),
	DropShadowFilter: jest.fn().mockImplementation(() => ({}))
}));

jest.mock("@core/fonts/font-config", () => ({
	parseFontFamily: jest.fn().mockImplementation((family: string) => ({
		baseFontFamily: family,
		fontWeight: 400
	})),
	resolveFontPath: jest.fn().mockReturnValue(null)
}));

jest.mock("@schemas", () => ({
	...jest.requireActual("@schemas"),
	RichTextAssetSchema: {
		safeParse: jest.fn().mockImplementation((asset: unknown) => ({
			success: true,
			data: asset
		}))
	}
}));

jest.mock("opentype.js", () => ({
	parse: (...args: [ArrayBuffer]) => mockOpenTypeParse(...args)
}));

jest.mock("@shotstack/shotstack-canvas", () => ({
	createTextEngine: jest.fn().mockImplementation(async () => {
		// Every frame of the real engine starts with a BeginFrame op, and its renderer sizes the canvas on it
		mockCreateRenderer = jest.fn().mockImplementation((canvas: HTMLCanvasElement) => ({
			render: jest.fn(async ([first]) => first?.op === "BeginFrame" && Object.assign(canvas, { width: first.width, height: first.height }))
		}));
		mockValidate = jest.fn().mockImplementation((asset: unknown) => ({ value: asset }));
		mockRenderFrame = jest.fn().mockImplementation(async ({ width, height }) => [{ op: "BeginFrame", width, height }]);
		mockRegisterFontFromFile = jest.fn().mockResolvedValue(undefined);

		return {
			validate: mockValidate,
			createRenderer: mockCreateRenderer,
			renderFrame: mockRenderFrame,
			registerFontFromUrl: jest.fn().mockResolvedValue(undefined),
			registerFontFromFile: mockRegisterFontFromFile,
			destroy: jest.fn()
		};
	})
}));

// Import after mocks are set up
// eslint-disable-next-line import/first
import { RichTextPlayer } from "@canvas/players/rich-text-player";

interface Deferred<T> {
	resolve: (value: T | PromiseLike<T>) => void;
	reject: (reason?: unknown) => void;
	promise: Promise<T>;
}

function createDeferred<T>(): Deferred<T> {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { resolve, reject, promise };
}

function createMockEdit(fontUrlsByKey: Record<string, string>): Edit {
	const fontUrls = Object.values(fontUrlsByKey);
	const events = { emit: jest.fn(), on: jest.fn(), off: jest.fn() };
	return {
		size: { width: 1280, height: 720 },
		playbackTime: 0,
		isPlaying: false,
		events,
		getInternalEvents: jest.fn(() => events),
		getTimelineFonts: jest.fn().mockReturnValue(fontUrls.map(src => ({ src }))),
		getFontMetadata: jest.fn().mockReturnValue(new Map<string, { baseFamilyName: string; weight: number }>()),
		getFontUrlByFamilyAndWeight: jest.fn().mockImplementation((family: string, weight: number) => fontUrlsByKey[`${family}|${weight}`] ?? null),
		getFontUrlByName: jest.fn().mockReturnValue(null),
		getDocument: jest.fn().mockReturnValue({ getOutput: () => ({ size: { width: 1280, height: 720 } }) }),
		getEdit: jest.fn().mockReturnValue({
			output: { size: { width: 1280, height: 720 } },
			timeline: { fonts: fontUrls.map(src => ({ src })) }
		})
	} as unknown as Edit;
}

function createClip(asset: RichTextAsset): ResolvedClip {
	return {
		id: "clip-1",
		start: 0,
		length: 6,
		width: 640,
		height: 360,
		asset
	} as unknown as ResolvedClip;
}

function createAsset(weight: number = 400, family: string = "Source Sans"): RichTextAsset {
	return {
		type: "rich-text",
		text: "Hello world",
		font: {
			family,
			weight,
			size: 48,
			color: "#ffffff"
		}
	} as unknown as RichTextAsset;
}

async function createReadyPlayer(
	fontUrlsByKey: Record<string, string> = { "Source Sans|400": "https://cdn.test/source-regular.ttf" }
): Promise<{ player: RichTextPlayer; asset: RichTextAsset; edit: Edit }> {
	const edit = createMockEdit(fontUrlsByKey);
	const asset = createAsset(400);
	const player = new RichTextPlayer(edit, createClip(asset));
	await player.load();
	return { player, asset, edit };
}

async function reconfigure(player: RichTextPlayer, asset: RichTextAsset): Promise<void> {
	await (player as unknown as { reconfigure: (input: RichTextAsset) => Promise<void> }).reconfigure(asset);
}

describe("RichTextPlayer font caching", () => {
	beforeEach(() => {
		mockFetch.mockReset();
		mockFetch.mockResolvedValue({
			ok: true,
			status: 200,
			arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(64))
		});
		global.fetch = mockFetch as unknown as typeof fetch;

		mockOpenTypeParse = jest.fn().mockReturnValue({
			tables: {
				fvar: {
					axes: [{ tag: "wght" }]
				}
			}
		});
		(RichTextPlayer as unknown as { fontCapabilityCache: Map<string, Promise<boolean>> }).fontCapabilityCache.clear();
		(RichTextPlayer as unknown as { fontBytesCache: Map<string, Promise<ArrayBuffer>> }).fontBytesCache.clear();
	});

	it("deduplicates registration across repeated reconfigure calls for the same font key", async () => {
		const { player, asset } = await createReadyPlayer();

		await reconfigure(player, asset);
		await reconfigure(player, asset);
		await reconfigure(player, asset);

		expect(mockRegisterFontFromFile).toHaveBeenCalledTimes(1);
	});

	describe("PostScript names", () => {
		const italic = "https://cdn.test/italic/source.otf";
		const loadWith = async (family: string, fonts: Record<string, string>) => {
			const edit = createMockEdit(fonts);
			(edit.getFontUrlByName as unknown as jest.Mock).mockImplementation((name: string) => (name === "Acme-Italic" ? italic : null));
			await new RichTextPlayer(edit, createClip(createAsset(400, family))).load();
			return { edit, payload: mockValidate.mock.calls[0][0] };
		};

		it("registers and draws the file under the requested name", async () => {
			const { payload } = await loadWith("Acme-Italic", { "Acme|400": "https://cdn.test/regular/source.otf" });

			expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([italic]);
			expect(mockRegisterFontFromFile).toHaveBeenCalledWith(expect.any(Blob), { family: "Acme-Italic", weight: "400" });
			expect(payload).toMatchObject({ font: { family: "Acme-Italic" }, customFonts: [{ src: italic, family: "Acme-Italic", weight: "400" }] });
		});

		it("leaves a name that matches a filename on that file", async () => {
			const named = "https://cdn.test/Acme-Italic.otf";
			const { payload } = await loadWith("Acme-Italic", { "Other|400": named });

			expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([named]);
			expect(payload).toMatchObject({ customFonts: [{ src: named }] });
		});
	});

	it("deduplicates in-flight concurrent reconfigure registration calls", async () => {
		const { player, asset } = await createReadyPlayer();
		const deferred = createDeferred<void>();
		mockRegisterFontFromFile.mockImplementationOnce(async () => deferred.promise);

		const first = reconfigure(player, asset);
		const second = reconfigure(player, asset);

		await Promise.resolve();
		expect(mockRegisterFontFromFile).toHaveBeenCalledTimes(1);

		deferred.resolve(undefined);
		await Promise.all([first, second]);
	});

	it("deduplicates capability fetch/parse for repeated reconfigure calls on the same URL", async () => {
		const { player, asset } = await createReadyPlayer();

		await reconfigure(player, asset);
		await reconfigure(player, asset);
		await reconfigure(player, asset);

		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockOpenTypeParse).toHaveBeenCalledTimes(1);
	});

	it("caches failed registration results and does not retry on subsequent reconfigure", async () => {
		const { player, asset } = await createReadyPlayer();
		mockRegisterFontFromFile.mockRejectedValueOnce(new Error("registration failed"));

		await reconfigure(player, asset);
		await reconfigure(player, asset);

		expect(mockRegisterFontFromFile).toHaveBeenCalledTimes(1);
	});

	it("caches failed capability checks and does not refetch on subsequent reconfigure", async () => {
		const { player, asset } = await createReadyPlayer();
		mockFetch.mockRejectedValueOnce(new Error("fetch failed"));

		await reconfigure(player, asset);
		await reconfigure(player, asset);

		expect(mockFetch).toHaveBeenCalledTimes(1);
	});

	it("treats different URLs as unique keys and performs one registration/check per URL", async () => {
		const { player } = await createReadyPlayer({
			"Source Sans|400": "https://cdn.test/source-regular.ttf",
			"Source Serif|400": "https://cdn.test/source-serif.ttf"
		});

		const regular = createAsset(400, "Source Sans");
		const serif = createAsset(400, "Source Serif");

		await reconfigure(player, regular);
		await reconfigure(player, serif);

		expect(mockRegisterFontFromFile).toHaveBeenCalledTimes(2);
		expect(mockFetch).toHaveBeenCalledTimes(2);
	});

	describe("ending on the last change made", () => {
		const fonts = { "Slow|400": "https://cdn.test/Slow.ttf", "Fast|400": "https://cdn.test/Fast.ttf" };
		const bytes = { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(64) };
		const settle = () =>
			new Promise(resolve => {
				setTimeout(resolve, 0);
			});
		const drawn = () => (mockRenderFrame.mock.lastCall![0] as RichTextAsset).font?.family;
		let slow: Deferred<unknown>;

		/** As an edit changes the clip, `reconfigureAfterRestore` after the new asset or size */
		const change = (player: RichTextPlayer, clip: Partial<ResolvedClip>) => {
			Object.assign(player.clipConfiguration, clip);
			player.reconfigureAfterRestore();
			return settle();
		};
		const pick = (player: RichTextPlayer, family: string) => change(player, { asset: createAsset(400, family) });
		const type = (player: RichTextPlayer, text: string) => change(player, { asset: { ...createAsset(), text } });
		const engineMock = () => jest.requireMock<{ createTextEngine: jest.Mock }>("@shotstack/shotstack-canvas").createTextEngine;

		beforeEach(() => {
			slow = createDeferred<unknown>();
			mockFetch.mockImplementation((src: string) => (src === fonts["Slow|400"] ? slow.promise : Promise.resolve(bytes)));
			// Only the slow font has no weight axis
			mockOpenTypeParse.mockReturnValueOnce({ tables: { fvar: { axes: [{ tag: "wght" }] } } }).mockReturnValue({ tables: {} });
		});

		it("when an earlier font's file lands after it, with what its own font can do", async () => {
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset(400, "Fast")));
			await player.load();
			pick(player, "Slow");
			pick(player, "Fast");
			await settle();
			slow.resolve(bytes);
			await settle();

			expect([drawn(), player.supportsBold()]).toEqual(["Fast", true]);
		});

		it("when the first font is still loading, and finishes the load", async () => {
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset(400, "Slow")));
			const loaded = player.load();
			await settle();
			pick(player, "Fast");
			await settle();
			slow.resolve(bytes);
			await loaded;
			mockRenderFrame.mockClear();
			await player.prepareStaticRender();

			expect([drawn(), player.supportsBold()]).toEqual(["Fast", true]);
		});

		it.each<[string, Partial<ResolvedClip>]>([
			["font", { asset: createAsset(400, "Fast") }],
			["size", { width: 800 }]
		])("in %s, when the text engine is still starting", async (_, clip) => {
			const engine = await engineMock()();
			const starting = createDeferred<unknown>();
			engineMock().mockReturnValueOnce(starting.promise);
			slow.resolve(bytes);
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset(400, "Slow")));
			const loaded = player.load();
			await settle();
			await change(player, clip);
			starting.resolve(engine);
			await loaded;
			await settle();

			expect(mockRenderFrame.mock.lastCall![0]).toMatchObject(clip.asset ?? clip);
		});

		it("when a resize ends while its font loads, drawing nothing in that font before it lands", async () => {
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset(400, "Fast")));
			await player.load();
			pick(player, "Slow");
			Object.assign(player.clipConfiguration, { width: 800 });
			player.notifyDimensionsChanged();
			await settle();
			const early = drawn();
			slow.resolve(bytes);
			await settle();

			expect([early, drawn(), (mockRenderFrame.mock.lastCall![0] as { width: number }).width]).toEqual(["Fast", "Slow", 800]);
		});

		it("before its resize is over, so that a capture waits for it", async () => {
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset(400, "Fast")));
			await player.load();
			pick(player, "Slow");
			Object.assign(player.clipConfiguration, { width: 800 });
			const resized = player.notifyDimensionsChanged();
			settle().then(() => slow.resolve(bytes));
			await resized;

			expect(drawn()).toBe("Slow");
		});

		it.each([
			["", () => {}],
			[", and a seek comes", (player: RichTextPlayer) => player.update(0, 101)]
		])("when a frame of an earlier change is still drawing at the same time%s", async (_, meanwhile) => {
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset()));
			await player.load();
			const frame = createDeferred<unknown[]>();
			mockRenderFrame.mockResolvedValue(["Hi"]).mockReturnValueOnce(frame.promise);
			await type(player, "H");
			await type(player, "Hi");
			meanwhile(player);
			await settle();
			frame.resolve(["H"]);
			await settle();

			const { render } = mockCreateRenderer.mock.results[0].value;
			expect(render.mock.calls.slice(-2)).toEqual([[["H"]], [["Hi"]]]);
		});

		it("in shape, when a frame of an earlier size is still drawing", async () => {
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset()));
			await player.load();
			const [frame, next] = [createDeferred<unknown[]>(), createDeferred<unknown[]>()];
			mockRenderFrame.mockReturnValueOnce(frame.promise).mockReturnValueOnce(next.promise);
			await type(player, "Hi");
			await change(player, { width: 800 });
			frame.resolve([{ op: "BeginFrame", width: 640, height: 360 }]);
			await settle();
			const { sprite } = player as unknown as { sprite: Pixi.Sprite };
			// The screen draws between the two frames, and pixi keeps the bounds it read
			const early = sprite.bounds.width;
			next.resolve([{ op: "BeginFrame", width: 800, height: 360 }]);
			await settle();

			expect([early, sprite.bounds.width, sprite.texture.width]).toEqual([640, 800, 800]);
		});

		it("in a frame capture, which waits for a change made while it draws", async () => {
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset()));
			await player.load();
			const [frame, next] = [createDeferred<unknown[]>(), createDeferred<unknown[]>()];
			mockRenderFrame.mockReturnValueOnce(frame.promise).mockReturnValueOnce(next.promise);
			const captured = jest.fn();
			const capture = player.prepareStaticRender().then(captured);
			await type(player, "Hi");
			frame.resolve([]);
			await settle();
			const early = captured.mock.calls.length;
			next.resolve([]);
			await capture;

			expect(early).toBe(0);
		});

		it("and tells nobody what its font can do once deleted while it loads", async () => {
			const edit = createMockEdit(fonts);
			const player = new RichTextPlayer(edit, createClip(createAsset(400, "Fast")));
			await player.load();
			await pick(player, "Slow");
			const told = jest.spyOn(edit.getInternalEvents(), "emit").mockClear();
			player.dispose();
			slow.resolve(bytes);
			await settle();

			expect(told).not.toHaveBeenCalled();
		});

		it.each(["starting its engine", "laying out a frame", "painting a frame"])("and draws nothing once deleted while %s", async wait => {
			const logged = jest.spyOn(console, "error").mockImplementation();
			const { Texture } = jest.requireMock<{ Texture: { from: jest.Mock } }>("pixi.js");
			const held = createDeferred<unknown>();
			const engine = await engineMock()();
			const render = jest.fn().mockResolvedValue(undefined);
			mockCreateRenderer.mockReturnValue({ render });
			engineMock().mockReturnValueOnce(wait === "starting its engine" ? held.promise : Promise.resolve(engine));
			if (wait === "laying out a frame") mockRenderFrame.mockReturnValueOnce(held.promise as Promise<unknown[]>);
			if (wait === "painting a frame") render.mockReturnValueOnce(held.promise);
			const player = new RichTextPlayer(createMockEdit(fonts), createClip(createAsset()));
			const loaded = player.load();
			await settle();
			Texture.from.mockClear();
			player.dispose();
			held.resolve(engine);
			await loaded;
			await settle();
			// jsdom logs an Error for each canvas it can't draw on
			const errors = logged.mock.calls.filter(([message]) => typeof message === "string");
			logged.mockRestore();

			const { loadComplete } = player as unknown as { loadComplete: boolean };
			expect([engine.destroy.mock.calls.length, Texture.from.mock.calls.length, loadComplete, errors]).toEqual([1, 0, false, []]);
		});
	});

	it("resolves a timeline font by filename without reading an edit snapshot", async () => {
		const fontUrl = "https://cdn.test/SourceSans.ttf";
		const edit = createMockEdit({ "no metadata match": fontUrl });
		const asset = createAsset(400, "SourceSans");
		const player = new RichTextPlayer(edit, createClip(asset));
		await player.load();
		(edit.getEdit as jest.Mock).mockClear();

		await reconfigure(player, asset);

		expect(mockFetch).toHaveBeenCalledWith(fontUrl);
		expect(edit.getEdit).not.toHaveBeenCalled();
	});

	it("evicts failed font bytes from cache allowing retry on subsequent load", async () => {
		const warnSpy = jest.spyOn(console, "warn").mockImplementation();
		const fontUrl = "https://cdn.test/fresh.ttf";
		const edit = createMockEdit({ "Fresh Font|400": fontUrl });
		const asset = {
			type: "rich-text",
			text: "Hello",
			font: { family: "Fresh Font", weight: 400, size: 48, color: "#fff" }
		} as unknown as RichTextAsset;

		// Fail ALL fetches for the first player
		mockFetch.mockRejectedValue(new Error("network error"));
		const player1 = new RichTextPlayer(edit, createClip(asset));
		await player1.load();

		const failedFetchCount = mockFetch.mock.calls.length;

		// Restore fetch to succeed and clear capability cache (also cached the failure)
		mockFetch.mockResolvedValue({
			ok: true,
			status: 200,
			arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(64))
		});
		(RichTextPlayer as unknown as { fontCapabilityCache: Map<string, Promise<boolean>> }).fontCapabilityCache.clear();

		// Second player with same font — should retry fetch, not get cached rejection
		const player2 = new RichTextPlayer(edit, createClip(asset));
		await player2.load();

		expect(mockFetch.mock.calls.length).toBeGreaterThan(failedFetchCount);
		warnSpy.mockRestore();
	});

	it("resolves string weight 'bold' to numeric 700 for font registration", async () => {
		const edit = createMockEdit({
			"Source Sans|400": "https://cdn.test/source-regular.ttf",
			"Source Sans|700": "https://cdn.test/source-bold.ttf"
		});
		const initialAsset = createAsset(400, "Source Sans");
		const player = new RichTextPlayer(edit, createClip(initialAsset));
		await player.load();

		const boldAsset = {
			type: "rich-text",
			text: "Bold text",
			font: { family: "Source Sans", weight: "bold", size: 48, color: "#ffffff" }
		} as unknown as RichTextAsset;
		await reconfigure(player, boldAsset);

		const { calls } = mockRegisterFontFromFile.mock;
		const boldCall = calls.find(([, desc]: [unknown, { weight: string }]) => desc.weight === "700");
		expect(boldCall).toBeDefined();
	});

	it("resolves string weight '900' to numeric 900 for font registration", async () => {
		const edit = createMockEdit({
			"Source Sans|400": "https://cdn.test/source-regular.ttf",
			"Source Sans|900": "https://cdn.test/source-black.ttf"
		});
		const initialAsset = createAsset(400, "Source Sans");
		const player = new RichTextPlayer(edit, createClip(initialAsset));
		await player.load();

		const blackAsset = {
			type: "rich-text",
			text: "Black text",
			font: { family: "Source Sans", weight: "900", size: 48, color: "#ffffff" }
		} as unknown as RichTextAsset;
		await reconfigure(player, blackAsset);

		const { calls } = mockRegisterFontFromFile.mock;
		const blackCall = calls.find(([, desc]: [unknown, { weight: string }]) => desc.weight === "900");
		expect(blackCall).toBeDefined();
	});

	it("warns on unrecognized string weight and falls back to parsed weight", async () => {
		const warnSpy = jest.spyOn(console, "warn").mockImplementation();
		const { player } = await createReadyPlayer();

		const garbageAsset = {
			type: "rich-text",
			text: "Bad weight",
			font: { family: "Source Sans", weight: "garbage", size: 48, color: "#ffffff" }
		} as unknown as RichTextAsset;
		await reconfigure(player, garbageAsset);

		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Unrecognized font weight "garbage"'));
		warnSpy.mockRestore();
	});

	it("deduplicates registration and capability checks when URL query/hash changes for the same font", async () => {
		const edit = createMockEdit({
			"Source Sans|400": "https://cdn.test/source.ttf?token=first"
		});
		const asset = createAsset(400, "Source Sans");
		const player = new RichTextPlayer(edit, createClip(asset));
		await player.load();

		(edit.getFontUrlByFamilyAndWeight as unknown as jest.Mock).mockReturnValue("https://cdn.test/source.ttf?token=second#hash");

		await reconfigure(player, asset);
		await reconfigure(player, asset);

		expect(mockRegisterFontFromFile).toHaveBeenCalledTimes(1);
		expect(mockFetch).toHaveBeenCalledTimes(1);
	});

	it("re-uploads the texture source on every repaint so seek/playback shows the current frame", async () => {
		const { player } = await createReadyPlayer();
		const renderFrame = (player as unknown as { renderFrame: (t: number) => Promise<void> }).renderFrame.bind(player);
		const { texture } = player as unknown as { texture: Pixi.Texture };
		jest.spyOn(texture.source, "update");

		// load() created the texture on its frame-0 render; repaints must flag its source dirty.
		// pixi.Texture.from(canvas) is source-cached, so without this the GPU keeps the first
		// frame (blank fade-in start for animated text) forever — the actual bug being guarded.
		expect(texture.source.update).toHaveBeenCalledTimes(0);

		await renderFrame(2.3);
		await renderFrame(4.0);

		expect(texture.source.update).toHaveBeenCalledTimes(2);
		expect((player as unknown as { texture: unknown }).texture).toBe(texture);
	});

	describe("stroke payload", () => {
		const assetStroke = { width: 4, color: "#ff0000", opacity: 1 };
		const fontStroke = { width: 2, color: "#00ff00", opacity: 1 };

		const withStroke = (stroke?: object, inFont?: object): RichTextAsset => {
			const asset = createAsset(400);
			return { ...asset, ...(stroke && { stroke }), font: { ...asset.font, ...inFont } } as RichTextAsset;
		};
		const lastPayload = (): { stroke?: unknown } => mockValidate.mock.calls[mockValidate.mock.calls.length - 1][0] as { stroke?: unknown };

		it("passes the asset stroke to the canvas on load", async () => {
			await new RichTextPlayer(createMockEdit({}), createClip(withStroke(assetStroke))).load();

			expect(lastPayload().stroke).toEqual(assetStroke);
		});

		it("passes a stroke set after load to the canvas on reconfigure", async () => {
			const player = new RichTextPlayer(createMockEdit({}), createClip(withStroke()));
			await player.load();
			expect(lastPayload().stroke).toBeUndefined();

			await reconfigure(player, withStroke({ ...assetStroke, width: 9 }));

			expect(lastPayload().stroke).toEqual({ ...assetStroke, width: 9 });
		});

		it("passes a font.stroke set without an asset stroke", async () => {
			await new RichTextPlayer(createMockEdit({}), createClip(withStroke(undefined, { stroke: fontStroke }))).load();

			expect(lastPayload().stroke).toEqual(fontStroke);
		});

		it("gives font.stroke precedence over the asset stroke, as export does", async () => {
			await new RichTextPlayer(createMockEdit({}), createClip(withStroke(assetStroke, { stroke: fontStroke }))).load();

			expect(lastPayload().stroke).toEqual(fontStroke);
		});
	});
});
