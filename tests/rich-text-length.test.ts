/** @jest-environment jsdom */

import { ShotstackEdit } from "@core/shotstack-edit";
import { ms } from "@core/timing/types";
import type { EditConfig } from "@schemas";
import * as pixi from "pixi.js";

jest.mock("pixi-filters", () => ({
	AdjustmentFilter: jest.fn().mockImplementation(() => ({})),
	BloomFilter: jest.fn().mockImplementation(() => ({})),
	GlowFilter: jest.fn().mockImplementation(() => ({})),
	OutlineFilter: jest.fn().mockImplementation(() => ({})),
	DropShadowFilter: jest.fn().mockImplementation(() => ({}))
}));

jest.mock("pixi.js", () => {
	const createMockContainer = (): Record<string, unknown> => {
		const children: unknown[] = [];
		const self = {
			children,
			sortableChildren: true,
			parent: null as unknown,
			label: null as string | null,
			zIndex: 0,
			visible: true,
			destroyed: false,
			scale: { set: jest.fn() },
			pivot: { set: jest.fn() },
			position: { set: jest.fn() },
			addChild: jest.fn((child: { parent?: unknown }) => {
				children.push(child);
				if (typeof child === "object" && child !== null) {
					// eslint-disable-next-line no-param-reassign -- Intentional mock of Pixi.js Container behavior
					child.parent = self;
				}
				return child;
			}),
			removeChild: jest.fn((child: unknown) => {
				const idx = children.indexOf(child);
				if (idx !== -1) children.splice(idx, 1);
				return child;
			}),
			removeChildAt: jest.fn(),
			getChildByLabel: jest.fn(() => null),
			getChildIndex: jest.fn(() => 0),
			destroy: jest.fn(() => {
				self.destroyed = true;
			}),
			setMask: jest.fn()
		};
		return self;
	};

	const createMockGraphics = (): Record<string, unknown> => ({
		fillStyle: {},
		rect: jest.fn().mockReturnThis(),
		fill: jest.fn().mockReturnThis(),
		clear: jest.fn().mockReturnThis(),
		stroke: jest.fn().mockReturnThis(),
		strokeStyle: {},
		destroy: jest.fn()
	});

	return {
		// eslint-disable-next-line global-require, @typescript-eslint/no-require-imports -- Jest factories need the filter stubs at mock initialisation.
		...require("./helpers/pixi-mock-filters").pixiFilterStubs,
		Container: jest.fn().mockImplementation(createMockContainer),
		Graphics: jest.fn().mockImplementation(createMockGraphics),
		Sprite: jest.fn().mockImplementation(() => ({
			texture: {},
			width: 100,
			height: 100,
			parent: null,
			anchor: { set: jest.fn() },
			scale: { set: jest.fn() },
			position: { set: jest.fn() },
			destroy: jest.fn()
		})),
		Texture: { from: jest.fn() },
		Assets: { load: jest.fn().mockResolvedValue({}), unload: jest.fn(), cache: { has: jest.fn().mockReturnValue(false) } },
		ColorMatrixFilter: jest.fn(() => ({ negative: jest.fn() })),
		Rectangle: jest.fn()
	};
});

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockResolvedValue({}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		loadTracker: { on: jest.fn(), off: jest.fn() }
	}))
}));

jest.mock("@core/luma-mask-controller", () => ({
	LumaMaskController: jest.fn().mockImplementation(() => ({
		initialize: jest.fn(),
		update: jest.fn(),
		dispose: jest.fn(),
		cleanupForPlayer: jest.fn(),
		getActiveMaskCount: jest.fn().mockReturnValue(0)
	}))
}));

jest.mock("@canvas/system/alignment-guides", () => ({
	AlignmentGuides: jest.fn().mockImplementation(() => ({
		drawCanvasGuide: jest.fn(),
		drawClipGuide: jest.fn(),
		clear: jest.fn()
	}))
}));

jest.mock("@canvas/shotstack-canvas", () => ({ Canvas: jest.fn() }));

jest.mock("mediabunny", () => ({}));
jest.mock("opentype.js", () => ({ parse: jest.fn() }));
jest.mock("@canvas/players/text-player", () => ({ TextPlayer: { resetFontCache: jest.fn() } }));

// Text editing and schema validation stay real; rendering needs no GPU or font downloads.
jest.mock("@shotstack/shotstack-canvas", () => ({
	createTextEngine: async () => ({
		validate: (value: unknown) => ({ value }),
		createRenderer: () => ({ render: async () => {} }),
		renderFrame: async () => [],
		destroy: () => {}
	})
}));

describe("Rich-text clip size", () => {
	let edit: ShotstackEdit;

	async function loadRichText(output: EditConfig["output"], clip: { width?: number; height?: number } = {}) {
		globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
		jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
		Object.assign(pixi.Texture, { from: () => ({ source: { update() {} }, destroy() {} }) });
		edit = new ShotstackEdit({
			timeline: { tracks: [{ clips: [{ asset: { type: "rich-text", text: "Hello" }, start: 0, length: 3, ...clip }] }] },
			output
		});
		await edit.load();
		return edit.getPlayerClip(0, 0)!;
	}

	afterEach(() => {
		edit?.dispose();
		jest.restoreAllMocks();
	});

	it("reads no edit snapshot while frames play", async () => {
		await loadRichText({ size: { width: 1920, height: 1080 }, format: "mp4" });
		const getEdit = jest.spyOn(edit, "getEdit");

		for (let frame = 0; frame < 5; frame += 1) edit.update(1, ms(16));

		expect(getEdit).not.toHaveBeenCalled();
	});

	it("follows the output size through a resize, an undo, a preset and a reload", async () => {
		const player = await loadRichText({ size: { width: 1920, height: 1080 }, format: "mp4" });
		expect(player.getSize()).toEqual({ width: 1920, height: 1080 });

		await edit.setOutputSize(1280, 720);
		expect(player.getSize()).toEqual({ width: 1280, height: 720 });

		await edit.undo();
		expect(player.getSize()).toEqual({ width: 1920, height: 1080 });

		await edit.setOutputResolution("sd");
		expect(player.getSize()).toEqual({ width: 1024, height: 576 });

		await edit.loadEdit({ ...edit.getEdit(), output: { size: { width: 800, height: 600 }, format: "mp4" } });
		expect(edit.getPlayerClip(0, 0)!.getSize()).toEqual({ width: 800, height: 600 });
	});

	it("keeps a clip's own size when the output size changes", async () => {
		const player = await loadRichText({ size: { width: 1920, height: 1080 }, format: "mp4" }, { width: 400, height: 200 });

		await edit.setOutputSize(1280, 720);

		expect(player.getSize()).toEqual({ width: 400, height: 200 });
	});

	it("sizes a clip from the output size when a resolution preset is also set", async () => {
		const player = await loadRichText({ resolution: "hd", size: { width: 500, height: 400 }, format: "mp4" });

		expect(edit.size).toEqual({ width: 1280, height: 720 });
		expect(player.getSize()).toEqual({ width: 500, height: 400 });
	});
});
