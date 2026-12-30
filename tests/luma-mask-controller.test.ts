import { LumaMaskController } from "../src/core/luma-mask-controller";

// Define PlayerType enum locally since we're mocking the module
enum PlayerType {
	Video = "video",
	Image = "image",
	Audio = "audio",
	Text = "text",
	Html = "html",
	Shape = "shape",
	Caption = "caption",
	Luma = "luma",
	RichText = "rich-text"
}

// Mock pixi.js before any imports that use it
jest.mock("pixi.js", () => {
	const createMockPixiContainer = () => {
		const children: unknown[] = [];
		return {
			children,
			parent: null as unknown,
			addChild: jest.fn((child: { parent?: unknown }) => {
				children.push(child);
				// eslint-disable-next-line no-param-reassign -- Intentional mock of Pixi.js Container behavior
				child.parent = createMockPixiContainer();
			}),
			removeChild: jest.fn(),
			destroy: jest.fn()
		};
	};

	return {
		Container: jest.fn().mockImplementation(createMockPixiContainer),
		Sprite: jest.fn().mockImplementation((texture: unknown) => ({
			texture,
			width: 100,
			height: 100,
			filters: null,
			parent: null,
			destroy: jest.fn()
		})),
		Texture: jest.fn(),
		RenderTexture: {
			create: jest.fn(() => ({ destroy: jest.fn() }))
		},
		ColorMatrixFilter: jest.fn(() => ({
			negative: jest.fn()
		}))
	};
});

// Mock LumaPlayer to avoid loading the full player dependency chain
jest.mock("../src/components/canvas/players/luma-player", () => ({
	LumaPlayer: jest.fn()
}));

// Mock the player module
jest.mock("../src/components/canvas/players/player", () => ({
	PlayerType: {
		Video: "video",
		Image: "image",
		Audio: "audio",
		Text: "text",
		Html: "html",
		Shape: "shape",
		Caption: "caption",
		Luma: "luma",
		RichText: "rich-text"
	}
}));

// Mock PixiJS objects
function createMockTexture() {
	return {
		destroy: jest.fn()
	};
}

function createMockSprite(texture = createMockTexture()) {
	const sprite: Record<string, unknown> = {
		texture,
		width: 100,
		height: 100,
		filters: null,
		parent: null,
		destroy: jest.fn()
	};
	return sprite;
}

interface MockContainer {
	children: unknown[];
	parent: unknown;
	addChild: jest.Mock;
	removeChild: jest.Mock;
	destroy: jest.Mock;
}

function createMockContainer(): MockContainer {
	const children: unknown[] = [];
	const container: MockContainer = {
		children,
		parent: null,
		addChild: jest.fn(),
		removeChild: jest.fn(),
		destroy: jest.fn()
	};
	// Set up implementations that reference container
	container.addChild = jest.fn((child: unknown) => {
		children.push(child);
		if (child && typeof child === "object") {
			// eslint-disable-next-line no-param-reassign -- Intentional mock of Pixi.js Container behavior
			(child as { parent?: unknown }).parent = container;
		}
	});
	container.removeChild = jest.fn((child: unknown) => {
		const idx = children.indexOf(child);
		if (idx >= 0) children.splice(idx, 1);
		if (child && typeof child === "object") {
			// eslint-disable-next-line no-param-reassign -- Intentional mock of Pixi.js Container behavior
			(child as { parent?: unknown }).parent = null;
		}
	});
	return container;
}

interface MockContentContainer {
	mask: unknown;
	setMask: (opts: { mask: unknown }) => void;
}

function createMockContentContainer(): MockContentContainer {
	const contentContainer: MockContentContainer = {
		mask: null,
		setMask: jest.fn()
	};
	contentContainer.setMask = jest.fn((opts: { mask: unknown }) => {
		contentContainer.mask = opts.mask;
	});
	return contentContainer;
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => {
		setTimeout(resolve, ms);
	});
}

interface MockTiming {
	clipId?: string | null;
	start?: number;
	length?: number;
}

function createMockLumaPlayer(options: { isVideo?: boolean; hasSprite?: boolean } & MockTiming = {}) {
	const { isVideo = false, hasSprite = true, clipId = null, start = 0, length = 3 } = options;
	const container = createMockContainer();
	const sprite = hasSprite ? createMockSprite() : null;

	return {
		playerType: PlayerType.Luma,
		clipId,
		getStart: jest.fn(() => start),
		getEnd: jest.fn(() => start + length),
		isActive: jest.fn(() => true),
		getSprite: jest.fn(() => sprite),
		getContainer: jest.fn(() => container),
		isVideoSource: jest.fn(() => isVideo),
		load: jest.fn(() => Promise.resolve()),
		getSize: jest.fn(() => ({ width: 100, height: 100 })),
		getContentContainer: jest.fn(() => createMockContentContainer())
	};
}

function createMockContentPlayer({ clipId = null, start = 0, length = 3 }: MockTiming = {}) {
	const container = createMockContainer();
	const contentContainer = createMockContentContainer();
	const lumaWrapper = createMockContentContainer();

	return {
		playerType: PlayerType.Video,
		clipId,
		getStart: jest.fn(() => start),
		getEnd: jest.fn(() => start + length),
		getContainer: jest.fn(() => container),
		getContentContainer: jest.fn(() => contentContainer),
		getLumaWrapper: jest.fn(() => lumaWrapper),
		getSize: jest.fn(() => ({ width: 200, height: 200 }))
	};
}

function createMockCanvas() {
	return {
		application: {
			renderer: {
				generateTexture: jest.fn(() => createMockTexture()),
				render: jest.fn()
			}
		}
	};
}

function createMockEventEmitter() {
	const listeners: Record<string, Array<(payload?: unknown) => void>> = {};
	return {
		on: jest.fn((event: string, callback: (payload?: unknown) => void) => {
			if (!listeners[event]) listeners[event] = [];
			listeners[event].push(callback);
		}),
		off: jest.fn(),
		emit: (event: string, payload?: unknown) => {
			if (listeners[event]) {
				listeners[event].forEach(cb => cb(payload));
			}
		},
		getListeners: () => listeners
	};
}

describe("LumaMaskController", () => {
	describe("initialization and state", () => {
		it("getActiveMaskCount returns 0 initially", () => {
			const controller = new LumaMaskController(
				() => null,
				() => [],
				createMockEventEmitter() as never
			);

			expect(controller.getActiveMaskCount()).toBe(0);
		});

		it("initialize sets up event listeners", () => {
			const events = createMockEventEmitter();
			const controller = new LumaMaskController(
				() => null,
				() => [],
				events as never
			);

			controller.initialize();

			expect(events.on).toHaveBeenCalledWith("player:loaded", expect.any(Function));
			expect(events.on).toHaveBeenCalledWith("clip:updated", expect.any(Function));
			expect(events.on).toHaveBeenCalledWith("player:movedBetweenTracks", expect.any(Function));
			expect(events.on).toHaveBeenCalledWith("timeline:updated", expect.any(Function));
		});
	});

	describe("finalizeLumaMasking (via initialize)", () => {
		it("creates mask when track has luma player and content clip", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];
			const events = createMockEventEmitter();

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			// Emit PlayerLoaded event to trigger mask creation
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });

			expect(controller.getActiveMaskCount()).toBe(1);
			expect(canvas.application.renderer.render).toHaveBeenCalled();
		});

		it("does NOT create mask when track has only luma player", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer();
			const tracks = [[lumaPlayer]];

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				createMockEventEmitter() as never
			);

			controller.initialize();

			expect(controller.getActiveMaskCount()).toBe(0);
		});

		it("does NOT create mask when track has only content clips", () => {
			const canvas = createMockCanvas();
			const contentPlayer = createMockContentPlayer();
			const tracks = [[contentPlayer]];

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				createMockEventEmitter() as never
			);

			controller.initialize();

			expect(controller.getActiveMaskCount()).toBe(0);
		});

		it("removes luma player container from parent after setup", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();

			// Simulate luma player being in a parent container
			const parentContainer = createMockContainer();
			const lumaContainer = lumaPlayer.getContainer();
			parentContainer.addChild(lumaContainer);

			const tracks = [[lumaPlayer, contentPlayer]];
			const events = createMockEventEmitter();

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			// Emit PlayerLoaded event to trigger mask creation
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });

			expect(parentContainer.removeChild).toHaveBeenCalledWith(lumaContainer);
		});

		it("handles multiple tracks independently", () => {
			const canvas = createMockCanvas();
			const lumaPlayer1 = createMockLumaPlayer();
			const contentPlayer1 = createMockContentPlayer();
			const lumaPlayer2 = createMockLumaPlayer();
			const contentPlayer2 = createMockContentPlayer();

			const tracks = [
				[lumaPlayer1, contentPlayer1],
				[lumaPlayer2, contentPlayer2]
			];
			const events = createMockEventEmitter();

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			// Emit PlayerLoaded events for both luma players to trigger mask creation
			events.emit("player:loaded", { player: lumaPlayer1, trackIndex: 0, clipIndex: 0 });
			events.emit("player:loaded", { player: lumaPlayer2, trackIndex: 1, clipIndex: 0 });

			expect(controller.getActiveMaskCount()).toBe(2);
		});

		it("does not create mask when canvas is null", () => {
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];

			const controller = new LumaMaskController(
				() => null,
				() => tracks as never,
				createMockEventEmitter() as never
			);

			controller.initialize();

			expect(controller.getActiveMaskCount()).toBe(0);
		});

		it("does not create mask when luma player has no sprite", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer({ hasSprite: false });
			const contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				createMockEventEmitter() as never
			);

			controller.initialize();

			expect(controller.getActiveMaskCount()).toBe(0);
		});
	});

	describe("cleanupForPlayer", () => {
		let controller: LumaMaskController;
		let lumaPlayer: ReturnType<typeof createMockLumaPlayer>;
		let contentPlayer: ReturnType<typeof createMockContentPlayer>;
		let events: ReturnType<typeof createMockEventEmitter>;

		beforeEach(() => {
			const canvas = createMockCanvas();
			lumaPlayer = createMockLumaPlayer();
			contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];
			events = createMockEventEmitter();

			controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			// Emit PlayerLoaded event to trigger mask creation
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });
		});

		it("removes mask from content clip", () => {
			const lumaWrapper = contentPlayer.getLumaWrapper();

			controller.cleanupForPlayer(lumaPlayer as never);

			expect(lumaWrapper.mask).toBeNull();
		});

		it("removes mask from activeLumaMasks array", () => {
			expect(controller.getActiveMaskCount()).toBe(1);

			controller.cleanupForPlayer(lumaPlayer as never);

			expect(controller.getActiveMaskCount()).toBe(0);
		});

		it("no-op if player not found in active masks", () => {
			const otherPlayer = createMockLumaPlayer();

			controller.cleanupForPlayer(otherPlayer as never);

			expect(controller.getActiveMaskCount()).toBe(1);
		});
	});

	describe("processPendingMaskCleanup (via update)", () => {
		it("destroys a mask's sprite on the third frame after its luma goes", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];
			const events = createMockEventEmitter();

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });
			const [[maskSprite]] = contentPlayer.getContainer().addChild.mock.calls;
			controller.cleanupForPlayer(lumaPlayer as never);
			tracks[0].shift();

			const destroyed = [1, 2, 3].map(() => {
				controller.update();
				return maskSprite.destroy.mock.calls.length;
			});

			expect(destroyed).toEqual([0, 0, 1]);
			expect(controller.getActiveMaskCount()).toBe(0);
		});
	});

	describe("dispose", () => {
		it("clears activeLumaMasks array", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];
			const events = createMockEventEmitter();

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			// Emit PlayerLoaded event to trigger mask creation
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });
			expect(controller.getActiveMaskCount()).toBe(1);

			controller.dispose();

			expect(controller.getActiveMaskCount()).toBe(0);
		});

		it("clears pendingMaskCleanup array", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				createMockEventEmitter() as never
			);

			controller.initialize();
			controller.cleanupForPlayer(lumaPlayer as never);

			// Now there's a pending cleanup item
			controller.dispose();

			// After dispose, update should not throw even though pending items were cleared
			expect(() => controller.update()).not.toThrow();
		});

		it("unsubscribes from player:movedBetweenTracks on dispose", () => {
			const events = createMockEventEmitter();
			const controller = new LumaMaskController(
				() => null,
				() => [],
				events as never
			);

			controller.initialize();
			controller.dispose();

			expect(events.off).toHaveBeenCalledWith("player:movedBetweenTracks", expect.any(Function));
			expect(events.off).toHaveBeenCalledWith("timeline:updated", expect.any(Function));
		});

		it("handles errors during cleanup gracefully", () => {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks = [[lumaPlayer, contentPlayer]];

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				createMockEventEmitter() as never
			);

			controller.initialize();

			// Should not throw even if internal destroy fails
			expect(() => controller.dispose()).not.toThrow();
		});
	});

	describe("updateLumaMasks (via update)", () => {
		function setupVideoLuma() {
			const canvas = createMockCanvas();
			const lumaPlayer = createMockLumaPlayer({ isVideo: true });
			const tracks = [[lumaPlayer, createMockContentPlayer()]];
			const events = createMockEventEmitter();
			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);
			controller.initialize();
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });
			// The first frame draws every mask again for its canvas
			controller.update();
			const { render } = canvas.application.renderer;
			const atSetup = render.mock.calls.length;
			return { controller, lumaPlayer, redraws: () => render.mock.calls.length - atSetup };
		}

		it("does not throw when canvas is null", () => {
			const controller = new LumaMaskController(
				() => null,
				() => [],
				createMockEventEmitter() as never
			);

			expect(() => controller.update()).not.toThrow();
		});

		it("keeps redrawing a paused video luma, whose seeked frame lands after its time has changed", () => {
			const { controller, redraws } = setupVideoLuma();

			controller.update();
			controller.update();

			expect(redraws()).toBe(2);
		});

		it("does not redraw a video luma that isn't playing", () => {
			const { controller, lumaPlayer, redraws } = setupVideoLuma();
			lumaPlayer.isActive.mockReturnValue(false);

			controller.update();

			expect(redraws()).toBe(0);
		});
	});

	it("masks every clip again on a new canvas, and only then", () => {
		let canvas = createMockCanvas();
		const lumas = [createMockLumaPlayer(), createMockLumaPlayer()];
		const contents = [createMockContentPlayer(), createMockContentPlayer()];
		const tracks = lumas.map((luma, index) => [luma, contents[index]]);
		const controller = new LumaMaskController(
			() => canvas as never,
			() => tracks as never,
			createMockEventEmitter() as never
		);
		const masks = () => {
			controller.update();
			return contents.map(content => content.getLumaWrapper().mask);
		};
		const first = masks();
		const again = masks();
		canvas = createMockCanvas();
		const next = masks();

		expect(again).toEqual(first);
		expect(again.every((mask, index) => mask === first[index])).toBe(true);
		expect(next.map((mask, index) => mask !== null && mask !== first[index])).toEqual([true, true]);
		expect(canvas.application.renderer.render).toHaveBeenCalledTimes(2);
		expect(controller.getActiveMaskCount()).toBe(2);
	});

	describe("event listeners trigger rebuild", () => {
		it("clip:updated triggers rebuildLumaMasksIfNeeded", async () => {
			const canvas = createMockCanvas();
			const events = createMockEventEmitter();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			let tracks: unknown[][] = [[contentPlayer]]; // Initially no luma

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			expect(controller.getActiveMaskCount()).toBe(0);

			// Add luma player to track
			tracks = [[lumaPlayer, contentPlayer]];

			// Trigger clip:updated event
			events.emit("clip:updated");

			// Allow async rebuild to complete
			await delay(10);

			expect(controller.getActiveMaskCount()).toBe(1);
		});

		it("clip:deleted triggers rebuildLumaMasksIfNeeded", async () => {
			const canvas = createMockCanvas();
			const events = createMockEventEmitter();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks: unknown[][] = [[lumaPlayer, contentPlayer]];

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			// Emit PlayerLoaded event to trigger mask creation
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });
			expect(controller.getActiveMaskCount()).toBe(1);

			// Note: The controller checks for existing masks by lumaPlayer reference,
			// so the mask stays until cleanupForPlayer is called or dispose is called
			// This tests that the event fires without causing errors

			events.emit("clip:deleted");

			await delay(10);

			// Mask should still exist because we didn't call cleanupForPlayer
			// This tests that the event fires, not that it removes masks
			expect(controller.getActiveMaskCount()).toBe(1);
		});

		it("player:movedBetweenTracks triggers rebuildLumaMasksIfNeeded", async () => {
			const canvas = createMockCanvas();
			const events = createMockEventEmitter();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			let tracks: unknown[][] = [[contentPlayer]]; // Initially no luma

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			expect(controller.getActiveMaskCount()).toBe(0);

			// Move luma player into the track
			tracks = [[lumaPlayer, contentPlayer]];

			// Trigger the event that fires after movePlayerBetweenTracks
			events.emit("player:movedBetweenTracks", {
				player: lumaPlayer,
				fromTrackIndex: 1,
				toTrackIndex: 0
			});

			await delay(10);

			expect(controller.getActiveMaskCount()).toBe(1);
		});

		it("player:movedBetweenTracks re-detaches luma container after track reparenting", async () => {
			const canvas = createMockCanvas();
			const events = createMockEventEmitter();
			const lumaPlayer = createMockLumaPlayer();
			const contentPlayer = createMockContentPlayer();
			const tracks: unknown[][] = [[lumaPlayer, contentPlayer]];

			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);

			controller.initialize();
			// Create the initial mask
			events.emit("player:loaded", { player: lumaPlayer, trackIndex: 0, clipIndex: 0 });
			expect(controller.getActiveMaskCount()).toBe(1);

			// Simulate what movePlayerBetweenTracks does: PIXI's addChild
			// reparents the container, giving it a new parent
			const newParent = createMockContainer();
			const lumaContainer = lumaPlayer.getContainer();
			newParent.addChild(lumaContainer);

			// The luma container now has a parent again (the new track container)
			expect(lumaContainer.parent).toBe(newParent);

			// Emit the event — the controller should re-detach the container
			events.emit("player:movedBetweenTracks", {
				player: lumaPlayer,
				fromTrackIndex: 0,
				toTrackIndex: 1
			});

			await delay(10);

			// The controller should have called removeChild to detach the luma container
			expect(newParent.removeChild).toHaveBeenCalledWith(lumaContainer);
		});
	});

	describe("pairing on tracks with several content clips", () => {
		const content = (clipId: string, start: number) => createMockContentPlayer({ clipId, start, length: 3 });
		const luma = (clipId: string, start: number) => createMockLumaPlayer({ clipId, start, length: 3 });
		const masked = (player: ReturnType<typeof createMockContentPlayer>) => player.getLumaWrapper().mask;

		function setup(tracks: unknown[][], relations: Map<string, string> = new Map()) {
			const events = createMockEventEmitter();
			const controller = new LumaMaskController(
				() => createMockCanvas() as never,
				() => tracks as never,
				events as never,
				lumaId => relations.get(lumaId) ?? null
			);
			controller.initialize();
			return { controller, events };
		}

		it("masks each clip with its own luma, by relation when the timings are ambiguous", () => {
			const [a, b] = [content("a", 0), content("b", 3)];
			// LB spans both clips equally, so only the relation can tell it belongs to B
			const [la, lb] = [luma("la", 0), createMockLumaPlayer({ clipId: "lb", start: 0, length: 6 })];
			const { controller, events } = setup(
				[[a, la, b, lb]],
				new Map([
					["la", "a"],
					["lb", "b"]
				])
			);

			events.emit("player:loaded", { player: la, trackIndex: 0, clipIndex: 1 });
			events.emit("player:loaded", { player: lb, trackIndex: 0, clipIndex: 3 });

			expect(controller.getActiveMaskCount()).toBe(2);
			expect(masked(a)).toBeTruthy();
			expect(masked(b)).toBeTruthy();
			expect(masked(a)).not.toBe(masked(b));
		});

		it("pairs by time overlap when there are no relations", () => {
			const [a, b] = [content("a", 0), content("b", 3)];
			const [la, lb] = [luma("la", 0), luma("lb", 3)];
			const { controller, events } = setup([[a, la, b, lb]]);

			events.emit("player:loaded", { player: la, trackIndex: 0, clipIndex: 1 });
			events.emit("player:loaded", { player: lb, trackIndex: 0, clipIndex: 3 });

			expect(controller.getActiveMaskCount()).toBe(2);
			expect(masked(a)).toBeTruthy();
			expect(masked(b)).toBeTruthy();
		});

		it("falls back to overlap when the related clip is not on the track", () => {
			const [a, b] = [content("a", 0), content("b", 3)];
			const lb = luma("lb", 3);
			const { events } = setup([[a, b, lb]], new Map([["lb", "gone"]]));

			events.emit("player:loaded", { player: lb, trackIndex: 0, clipIndex: 2 });

			expect(masked(a)).toBeNull();
			expect(masked(b)).toBeTruthy();
		});

		it("masks the only content clip even when the luma does not overlap it", () => {
			const a = content("a", 0);
			const la = luma("la", 10);
			const { events } = setup([[a, la]]);

			events.emit("player:loaded", { player: la, trackIndex: 0, clipIndex: 1 });

			expect(masked(a)).toBeTruthy();
		});

		it("sets up every luma on the track when clips change", () => {
			const [a, b] = [content("a", 0), content("b", 3)];
			const { controller, events } = setup([[a, luma("la", 0), b, luma("lb", 3)]]);

			events.emit("clip:updated");

			expect(controller.getActiveMaskCount()).toBe(2);
			expect(masked(a)).toBeTruthy();
			expect(masked(b)).toBeTruthy();
		});

		it("re-pairs a mask that started on the wrong clip when clips change", () => {
			const [a, b] = [content("a", 0), content("b", 3)];
			const la = luma("la", 1.5);
			const relations = new Map<string, string>();
			const { controller, events } = setup([[a, la, b]], relations);
			events.emit("player:loaded", { player: la, trackIndex: 0, clipIndex: 1 });
			expect(masked(a)).toBeTruthy();

			relations.set("la", "b");
			events.emit("clip:updated");

			expect(controller.getActiveMaskCount()).toBe(1);
			expect(masked(a)).toBeNull();
			expect(masked(b)).toBeTruthy();
		});

		it("re-pairs masks built on placeholder timings once the timeline settles", () => {
			// Auto lengths are placeholders until timing resolves, so each luma first sits on the other pair's clip
			const [a, b] = [content("a", 0), content("b", 3)];
			const [la, lb] = [luma("la", 3), luma("lb", 0)];
			const { controller, events } = setup([[a, la, b, lb]]);
			events.emit("player:loaded", { player: la, trackIndex: 0, clipIndex: 1 });
			events.emit("player:loaded", { player: lb, trackIndex: 0, clipIndex: 3 });
			const [wrongOnA, wrongOnB] = [a.getContainer().children[0], b.getContainer().children[0]];

			la.getStart.mockReturnValue(0);
			la.getEnd.mockReturnValue(3);
			lb.getStart.mockReturnValue(3);
			lb.getEnd.mockReturnValue(6);
			events.emit("timeline:updated");

			expect(controller.getActiveMaskCount()).toBe(2);
			expect(a.getContainer().children).toHaveLength(1);
			expect(b.getContainer().children).toHaveLength(1);
			expect(a.getContainer().children[0]).not.toBe(wrongOnA);
			expect(b.getContainer().children[0]).not.toBe(wrongOnB);
			expect(masked(a)).toBe(a.getContainer().children[0]);
			expect(masked(b)).toBe(b.getContainer().children[0]);
		});

		it("tears a luma down without touching a destroyed content wrapper, keeping its sibling registered", () => {
			const a = content("a", 0);
			const [la, lb] = [luma("la", 0), luma("lb", 0)];
			const { controller, events } = setup([[a, la, lb]]);
			events.emit("player:loaded", { player: la, trackIndex: 0, clipIndex: 1 });
			events.emit("player:loaded", { player: lb, trackIndex: 0, clipIndex: 2 });

			// Pixi throws when a mask is assigned to a destroyed container
			const wrapper = a.getLumaWrapper() as { destroyed?: boolean; mask: unknown };
			let current = wrapper.mask;
			Object.defineProperty(wrapper, "mask", {
				get: () => current,
				set: (value: unknown) => {
					if (wrapper.destroyed && value) throw new Error("wrapper destroyed");
					current = value;
				}
			});
			wrapper.destroyed = true;

			expect(() => controller.cleanupForPlayer(lb as never)).not.toThrow();
			expect(controller.getActiveMaskCount()).toBe(1);
		});
	});

	describe("masking only while the luma plays", () => {
		function setup() {
			let playhead = 0;
			const photo = createMockContentPlayer({ clipId: "photo", start: 0, length: 5 });
			const [wipeIn, wipeOut] = [0, 4].map(start => {
				const luma = createMockLumaPlayer({ start, length: 1 });
				luma.isActive.mockImplementation(() => playhead >= start && playhead < start + 1);
				return luma;
			});
			const tracks = [[photo, wipeIn, wipeOut]];
			const events = createMockEventEmitter();
			const canvas = createMockCanvas();
			const controller = new LumaMaskController(
				() => canvas as never,
				() => tracks as never,
				events as never
			);
			controller.initialize();
			events.emit("player:loaded", { player: wipeIn, trackIndex: 0, clipIndex: 1 });
			events.emit("player:loaded", { player: wipeOut, trackIndex: 0, clipIndex: 2 });

			const [inMask, outMask] = photo.getContainer().children as { renderable?: boolean }[];
			const maskAt = (time: number) => {
				playhead = time;
				controller.update();
				return photo.getLumaWrapper().mask;
			};
			return { controller, photo, wipeIn, inMask, outMask, maskAt };
		}

		it("leaves the clip whole between its lumas and swaps to whichever is playing", () => {
			const { photo, maskAt } = setup();
			// The first frame draws every mask again for its canvas
			maskAt(0);
			const [inMask, outMask] = photo.getContainer().children.slice(-2);

			expect(maskAt(0.5)).toBe(inMask);
			expect(maskAt(2)).toBeNull();
			expect(maskAt(4.5)).toBe(outMask);
			expect(maskAt(0.5)).toBe(inMask);
		});

		it("masks the clip as soon as the playing luma is set up, before the next update", () => {
			const { photo, inMask } = setup();

			expect(photo.getLumaWrapper().mask).toBe(inMask);
		});

		it("keeps a luma that has yet to play from being drawn over the clip", () => {
			const { outMask } = setup();

			expect(outMask.renderable).toBe(false);
		});

		it("does not mask the clip with a waiting luma when the playing one is removed", () => {
			const { controller, photo, wipeIn } = setup();

			controller.cleanupForPlayer(wipeIn as never);

			expect(photo.getLumaWrapper().mask).toBeNull();
		});
	});
});
