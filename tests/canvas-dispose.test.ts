/**
 * @jest-environment jsdom
 *
 * Two canvases share one document and pixi's module-level pools, so disposing
 * one must leave the other able to draw. pixi is real here; only the WebGL
 * context underneath it is a stand-in, because jsdom has none.
 */

import type { CanvasGesture } from "@canvas/canvas-gestures";
import { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import * as pixi from "pixi.js";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

type GlAnswer = (...args: number[]) => unknown;

/** Answers the queries pixi branches on and accepts every other call as a no-op. */
const makeGl = (canvas: HTMLCanvasElement, loseContext: () => void): unknown => {
	const names: string[] = [];
	const constant = (name: string): number => (names.includes(name) ? names.indexOf(name) : names.push(name) - 1) + 1;
	const nameOf = (id: number): string => names[id - 1] ?? "";

	const answers: Record<string, GlAnswer> = {
		getContextAttributes: () => ({ stencil: true, alpha: true, antialias: true, premultipliedAlpha: true }),
		getParameter: id => (nameOf(id) === "MAX_TEXTURE_SIZE" ? 4096 : 16),
		getShaderPrecisionFormat: () => ({ precision: 23 }),
		getShaderParameter: () => true,
		getProgramParameter: (_program, id) => (nameOf(id).startsWith("ACTIVE") ? 0 : true),
		checkFramebufferStatus: () => constant("FRAMEBUFFER_COMPLETE"),
		isContextLost: () => false
	};

	return new Proxy(
		{},
		{
			get: (_target, prop) => {
				if (typeof prop !== "string") return undefined;
				if (prop === "canvas") return canvas;
				if (prop === "getExtension") return (name: string) => (name === "WEBGL_lose_context" ? { loseContext } : null);
				if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return constant(prop);
				return answers[prop] ?? (prop.startsWith("create") ? () => ({}) : () => undefined);
			}
		}
	);
};

/** A clip on its own blend mode, so each one draws as a separate batch. */
const makeClip = (index: number): { getContainer: () => pixi.Container } => {
	const sprite = new pixi.Sprite(pixi.Texture.WHITE);
	sprite.blendMode = index % 2 ? "add" : "normal";
	return { getContainer: () => sprite };
};

const makeEdit = (clips: number, emit: (...args: unknown[]) => void = () => {}): Edit => {
	const events = { on: () => {}, off: () => {}, emit };
	return {
		setCanvas: () => {},
		size: { width: 1280, height: 720 },
		events,
		getInternalEvents: () => events,
		getTimelineBackground: () => "#000000",
		getTracks: () => [Array.from({ length: clips }, (_, index) => makeClip(index))]
	} as unknown as Edit;
};

describe("Canvas dispose", () => {
	const lostContexts: HTMLCanvasElement[] = [];

	beforeAll(() => {
		Object.assign(globalThis, { WebGLRenderingContext: class {} });
		jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContext(this: HTMLCanvasElement, type: string) {
			return (type.startsWith("webgl") ? makeGl(this, () => lostContexts.push(this)) : null) as RenderingContext | null;
		} as HTMLCanvasElement["getContext"]);
	});

	beforeEach(() => {
		lostContexts.length = 0;
		document.body.innerHTML = `<div data-shotstack-studio></div>`;
	});

	const mount = async (clips = 0): Promise<Canvas> => {
		const canvas = new Canvas(makeEdit(clips));
		await canvas.load();
		canvas.application.stop();
		// A redraw after a scene change cycles the batcher's batches through pixi's shared pool, as a live editor does on every edit.
		canvas.application.render();
		canvas.application.stage.addChild(new pixi.Container());
		canvas.application.render();
		return canvas;
	};

	it("leaves a second canvas in the same document rendering", async () => {
		// The survivor draws more batches than the disposed canvas hands back, so the shared pool still points at batches it is using.
		const first = await mount();
		const survivor = await mount(4);

		first.dispose();

		expect(() => survivor.application.render()).not.toThrow();
		survivor.dispose();
	});

	it("removes its own canvas element and releases its own WebGL context", async () => {
		const first = await mount();
		const survivor = await mount();
		const firstView = first.application.canvas;
		const survivorView = survivor.application.canvas;

		first.dispose();

		expect(firstView.isConnected).toBe(false);
		expect(survivorView.isConnected).toBe(true);
		expect(lostContexts).toContain(firstView);
		expect(lostContexts).not.toContain(survivorView);
		survivor.dispose();
	});

	describe("layout tier", () => {
		const realMatchMedia = window.matchMedia;
		const pointerListeners = new Set<unknown>();

		// jsdom has no layout: the root's width comes from the stub, and its zero viewport height reads as short, so a coarse pointer is compact.
		const load = async (coarse: boolean): Promise<{ canvas: Canvas; root: HTMLElement }> => {
			window.matchMedia = ((media: string) => ({
				media,
				matches: coarse && media === "(pointer: coarse)",
				addEventListener: (_: string, listener: unknown) => pointerListeners.add(listener),
				removeEventListener: (_: string, listener: unknown) => pointerListeners.delete(listener)
			})) as unknown as typeof window.matchMedia;
			const root = document.querySelector<HTMLElement>("[data-shotstack-studio]") as HTMLElement;
			root.getBoundingClientRect = () => ({ width: 800, height: 600 }) as DOMRect;
			const canvas = new Canvas(makeEdit(0));
			await canvas.load();
			canvas.application.stop();
			return { canvas, root };
		};

		afterEach(() => {
			window.matchMedia = realMatchMedia;
			pointerListeners.clear();
		});

		it("keeps one live observer when it is loaded again", async () => {
			const { canvas, root } = await load(true);
			const first = canvas.getLayoutTier();
			expect(pointerListeners.size).toBe(1);

			await canvas.load();

			expect(canvas.getLayoutTier()).not.toBe(first);
			expect(pointerListeners.size).toBe(1);
			expect(root.dataset["ssTier"]).toBe("compact");
			canvas.dispose();
			expect(pointerListeners.size).toBe(0);
		});

		it("marks the root and fits with 16 px each side on a touch screen, until disposed", async () => {
			const { canvas, root } = await load(true);

			expect(root.dataset["ssTier"]).toBe("compact");
			expect(canvas.getLayoutTier()?.tier).toBe("compact");
			expect(canvas.getZoom()).toBeCloseTo((800 - 32) / 1280);

			canvas.dispose();
			expect(root.dataset["ssTier"]).toBeUndefined();
			expect(canvas.getLayoutTier()).toBeUndefined();
		});
	});

	describe("touch gestures", () => {
		const touch = (type: string, target: EventTarget, id: number, x: number, y: number): void => {
			// jsdom has no PointerEvent, so an Event carries the fields the gesture handler reads.
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperties(event, {
				pointerId: { value: id },
				pointerType: { value: "touch" },
				isPrimary: { value: id === 1 },
				clientX: { value: x },
				clientY: { value: y }
			});
			target.dispatchEvent(event);
		};
		const pinchOut = (target: EventTarget): void => {
			touch("pointerdown", target, 1, 100, 100);
			touch("pointerdown", target, 2, 200, 100);
			touch("pointermove", target, 1, 50, 100);
			touch("pointermove", target, 2, 250, 100);
		};
		const started = (emit: jest.Mock): number => emit.mock.calls.filter(([name]) => name === InternalEvent.CanvasGestureStarted).length;

		it("pinches the canvas it loaded, and lets go of the root once disposed", async () => {
			const emit = jest.fn();
			const canvas = new Canvas(makeEdit(0, emit));
			await canvas.load();
			canvas.application.stop();
			const view = canvas.application.canvas;
			const before = canvas.getZoom();

			pinchOut(view);

			expect(started(emit)).toBe(1);
			expect(canvas.getZoom()).toBeCloseTo(before * 2);

			const root = view.parentElement as HTMLElement;
			canvas.dispose();
			root.append(view);
			pinchOut(view);

			expect(started(emit)).toBe(1);
		});

		it("hands the pinch to a listener that claims it, and leaves the zoom alone", async () => {
			const pinch = { move: jest.fn(), end: jest.fn(), cancel: jest.fn() };
			const emit = jest.fn((...args: unknown[]) => {
				const [name, gesture] = args as [string, CanvasGesture | undefined];
				if (name === InternalEvent.CanvasGestureStarted) gesture?.claim(pinch);
			});
			const canvas = new Canvas(makeEdit(0, emit));
			await canvas.load();
			canvas.application.stop();
			const before = canvas.getZoom();

			pinchOut(canvas.application.canvas);

			expect(pinch.move).toHaveBeenCalled();
			expect(canvas.getZoom()).toBe(before);
			canvas.dispose();
		});

		it("tracks pointers once, however many times the root is set up", async () => {
			const emit = jest.fn();
			const canvas = new Canvas(makeEdit(0, emit));
			await canvas.load();
			canvas.application.stop();
			const view = canvas.application.canvas;

			(canvas as unknown as { setupTouchHandling(root: HTMLElement): void }).setupTouchHandling(view.parentElement as HTMLElement);
			pinchOut(view);

			expect(started(emit)).toBe(1);
			canvas.dispose();
		});
	});
});
