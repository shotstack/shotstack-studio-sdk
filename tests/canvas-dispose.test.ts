/**
 * @jest-environment jsdom
 *
 * Two canvases share one document and pixi's module-level pools, so disposing
 * one must leave the other able to draw. pixi is real here; only the WebGL
 * context underneath it is a stand-in, because jsdom has none.
 */

import { Areas } from "@core/areas";
import "./helpers/text-encoding";
import type { CanvasGesture } from "@canvas/canvas-gestures";
import { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import { EditorStateStore } from "@core/editor-state";
import { InternalEvent } from "@core/events/edit-events";
import { UIController } from "@core/ui/ui-controller";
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
		areas: new Areas(),
		editorState: new EditorStateStore(),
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

	it("tells the editor state its zoom as it fits and zooms", async () => {
		const edit = makeEdit(0);
		const canvas = new Canvas(edit);
		await canvas.load();
		const fitted = [edit.editorState.get().canvasZoom, canvas.getZoom()];

		canvas.setZoom(2);

		expect([fitted[0], edit.editorState.get().canvasZoom]).toEqual([fitted[1], 2]);
		expect(fitted[1]).not.toBe(1);
		canvas.dispose();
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

		it("tells the editor state its tier as it changes, and no tier once disposed", async () => {
			let coarse = true;
			window.matchMedia = ((media: string) => ({
				media,
				get matches() {
					return coarse && media === "(pointer: coarse)";
				},
				addEventListener: (_: string, listener: unknown) => pointerListeners.add(listener),
				removeEventListener: (_: string, listener: unknown) => pointerListeners.delete(listener)
			})) as unknown as typeof window.matchMedia;
			const root = document.querySelector<HTMLElement>("[data-shotstack-studio]") as HTMLElement;
			root.getBoundingClientRect = () => ({ width: 800, height: 600 }) as DOMRect;
			const edit = makeEdit(0);
			const canvas = new Canvas(edit);
			await canvas.load();
			canvas.application.stop();
			const loaded = edit.editorState.get().tier;

			coarse = false;
			pointerListeners.forEach(listener => (listener as () => void)());
			const changed = edit.editorState.get().tier;
			canvas.dispose();

			expect([loaded, changed, edit.editorState.get().tier]).toEqual(["compact", "desktop", null]);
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

	describe("refit", () => {
		const realMatchMedia = window.matchMedia;
		const realResizeObserver = global.ResizeObserver;
		let observers: { callback: () => void; disconnect: jest.Mock }[];
		let size: { width: number; height: number };

		beforeEach(() => {
			observers = [];
			size = { width: 800, height: 600 };
			global.ResizeObserver = jest.fn((callback: () => void) => {
				const disconnect = jest.fn();
				observers.push({ callback, disconnect });
				return { observe: jest.fn(), unobserve: jest.fn(), disconnect };
			}) as unknown as typeof ResizeObserver;
		});

		afterEach(() => {
			jest.useRealTimers();
			window.matchMedia = realMatchMedia;
			global.ResizeObserver = realResizeObserver;
		});

		// jsdom's zero viewport height reads as short, so a coarse pointer is compact.
		const load = async (coarse = true, edit: Edit = makeEdit(0)): Promise<Canvas> => {
			window.matchMedia = ((media: string) => ({
				media,
				matches: coarse && media === "(pointer: coarse)",
				addEventListener() {},
				removeEventListener() {}
			})) as unknown as typeof window.matchMedia;
			(document.querySelector("[data-shotstack-studio]") as HTMLElement).getBoundingClientRect = () => ({ ...size }) as DOMRect;
			const canvas = new Canvas(edit);
			await canvas.load();
			canvas.application.stop();
			jest.useFakeTimers();
			return canvas;
		};
		const fire = (): void => observers.forEach(({ callback }) => callback());
		const frame = (): void => jest.advanceTimersByTime(16);
		const fitZoom = (width: number, height: number): number => Math.min((width - 32) / 1280, (height - 32) / 720);

		it("refits once when a rotation fires the observer twice in a frame", async () => {
			const canvas = await load();
			const fit = jest.spyOn(canvas, "zoomToFit");

			size = { width: 600, height: 800 };
			fire();
			fire();
			frame();

			expect(fit).toHaveBeenCalledTimes(1);
			expect(canvas.getZoom()).toBeCloseTo(fitZoom(600, 800));
			canvas.dispose();
		});

		it("leaves the view alone while the root keeps its size", async () => {
			const canvas = await load();
			const renderer = jest.spyOn(canvas.application.renderer, "resize");

			fire();
			frame();

			expect(renderer).not.toHaveBeenCalled();
			canvas.dispose();
		});

		it("does nothing with a mouse, where the host calls resize()", async () => {
			const canvas = await load(false);
			const renderer = jest.spyOn(canvas.application.renderer, "resize");

			size = { width: 600, height: 800 };
			fire();
			frame();

			expect(renderer).not.toHaveBeenCalled();
			canvas.dispose();
		});

		it("holds the refit while a field has focus, and runs it when the field loses focus", async () => {
			const canvas = await load();
			const fit = jest.spyOn(canvas, "zoomToFit");
			const input = document.body.appendChild(document.createElement("input"));
			input.focus();

			size = { width: 600, height: 800 };
			fire();
			frame();
			expect(fit).not.toHaveBeenCalled();

			input.blur();
			frame();
			expect(fit).toHaveBeenCalledTimes(1);
			input.remove();
			canvas.dispose();
		});

		it("refits when only the height changes and the stage is still at fit", async () => {
			const canvas = await load();
			const fit = jest.spyOn(canvas, "zoomToFit");

			size = { width: 800, height: 400 };
			fire();
			frame();

			expect(fit).toHaveBeenCalledTimes(1);
			expect(canvas.getZoom()).toBeCloseTo(fitZoom(800, 400));
			canvas.dispose();
		});

		it("keeps a zoom the user chose when only the height changes, but still sizes the renderer", async () => {
			const canvas = await load();
			const fit = jest.spyOn(canvas, "zoomToFit");
			const renderer = jest.spyOn(canvas.application.renderer, "resize");
			canvas.setZoom(1);

			size = { width: 800, height: 700 };
			fire();
			frame();

			expect(renderer).toHaveBeenCalledWith(800, 700);
			expect(fit).not.toHaveBeenCalled();
			expect(canvas.getZoom()).toBe(1);
			canvas.dispose();
		});

		it("keeps a panned stage where it is when only the height changes, and gives the stage the new height", async () => {
			const canvas = await load();
			const fit = jest.spyOn(canvas, "zoomToFit");
			const stage = canvas.getViewportContainer();
			const zoom = canvas.getZoom();
			stage.position.set(40, 50);

			size = { width: 800, height: 700 };
			fire();
			frame();

			expect(fit).not.toHaveBeenCalled();
			expect(canvas.getZoom()).toBe(zoom);
			expect([stage.position.x, stage.position.y]).toEqual([40, 50]);
			expect((canvas.application.stage.hitArea as pixi.Rectangle).height).toBe(700);
			canvas.dispose();
		});

		it("sizes to the root's content box, so its own padding and border can't grow it, and leaves resize() on the border box", async () => {
			const canvas = await load();
			const renderer = jest.spyOn(canvas.application.renderer, "resize");
			Object.assign((document.querySelector("[data-shotstack-studio]") as HTMLElement).style, { padding: "12px", border: "3px solid" });

			size = { width: 800, height: 600 };
			fire();
			frame();
			expect(renderer).toHaveBeenLastCalledWith(770, 570);

			fire();
			frame();
			expect(renderer).toHaveBeenCalledTimes(1);

			size = { width: 600, height: 800 };
			fire();
			frame();
			expect(renderer).toHaveBeenLastCalledWith(570, 770);
			expect(canvas.getZoom()).toBeCloseTo(fitZoom(570, 770));

			canvas.resize();
			expect(renderer).toHaveBeenLastCalledWith(600, 800);
			canvas.dispose();
		});

		it("keeps a zoom the user chose when only the height of a padded root that a host measured with resize() changes", async () => {
			Object.assign((document.querySelector("[data-shotstack-studio]") as HTMLElement).style, { paddingLeft: "20px", paddingRight: "20px" });
			const canvas = await load();
			canvas.resize();
			canvas.setZoom(1);

			size = { width: 800, height: 700 };
			fire();
			frame();

			expect(canvas.getZoom()).toBe(1);
			canvas.dispose();
		});

		it("refits a chosen zoom when the width changes", async () => {
			const canvas = await load();
			canvas.setZoom(1);

			size = { width: 600, height: 800 };
			fire();
			frame();

			expect(canvas.getZoom()).toBeCloseTo(fitZoom(600, 800));
			canvas.dispose();
		});

		describe("with a pane docked over the right edge", () => {
			const root = (): HTMLElement => document.querySelector<HTMLElement>("[data-shotstack-studio]")!;
			const inset = (): string => root().style.getPropertyValue("--ss-stage-inset");

			it.each([
				[1180, 370],
				[820, 296]
			])("narrows the stage of a %i px root by %i px and fits the edit in what is left", async (width, right) => {
				size = { width, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				canvas.setStageInset(true);

				expect(renderer).toHaveBeenLastCalledWith(width - right, 820);
				expect((canvas.application.stage.hitArea as pixi.Rectangle).width).toBe(width - right);
				expect(canvas.getZoom()).toBeCloseTo(fitZoom(width - right, 820));
				expect(inset()).toBe(`${right}px`);
				canvas.dispose();
			});

			it("follows the root's width with no other event, leaves the view alone while the root keeps its size, and clears the property on dispose", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");
				canvas.setStageInset(true);
				renderer.mockClear();

				fire();
				frame();
				expect(renderer).not.toHaveBeenCalled();

				size = { width: 820, height: 820 };
				fire();
				frame();

				expect(inset()).toBe("296px");
				expect(renderer).toHaveBeenLastCalledWith(524, 820);
				canvas.resize();
				expect(renderer).toHaveBeenLastCalledWith(524, 820);

				canvas.dispose();
				expect(inset()).toBe("");
			});

			it("tells the overlays each time the stage refits under a finger, but not when a host resizes it", async () => {
				size = { width: 764, height: 443 };
				const emit = jest.fn();
				const canvas = await load(true, makeEdit(0, emit));
				const refits = (): number => emit.mock.calls.filter(([name]) => name === InternalEvent.CanvasRefitted).length;

				canvas.setStageInset(true);
				expect(refits()).toBe(1);

				size = { width: 443, height: 764 };
				fire();
				frame();
				expect(refits()).toBe(2);

				canvas.resize();
				expect(refits()).toBe(2);
				canvas.dispose();
			});

			it("gives the stage back and drops the property when the pane goes", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");
				canvas.setStageInset(true);

				canvas.setStageInset(false);

				expect(renderer).toHaveBeenLastCalledWith(1180, 820);
				expect(canvas.getZoom()).toBeCloseTo(fitZoom(1180, 820));
				expect(inset()).toBe("");
				canvas.dispose();
			});

			it("leaves the wheel to a plugin's panel, so its body scrolls", async () => {
				const canvas = await load(false);
				const body = document.createElement("div");
				const dock = document.createElement("div");
				dock.className = "ss-panel";
				dock.append(body);
				root().append(dock);
				const stage = canvas.getViewportContainer();
				const before = stage.position.y;
				const wheel = (target: Element): boolean => !target.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true }));

				expect([wheel(body), stage.position.y, wheel(root())]).toEqual([false, before, true]);
				canvas.dispose();
			});

			it("narrows the stage from the left for a pane docked there, measuring the content from the root's edge", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				canvas.setStageInset(true, "left");
				const left = [root().style.getPropertyValue("--ss-stage-inset-left"), inset()];
				const shift = canvas.getContentBounds().left - canvas.getViewportContainer().position.x;
				canvas.setStageInset(true, "right");

				expect([renderer.mock.calls.at(-2), left, shift, root().style.getPropertyValue("--ss-stage-inset-left"), inset()]).toEqual([
					[810, 820],
					["370px", ""],
					370,
					"",
					"370px"
				]);
				canvas.dispose();
			});

			it("keeps the buffering notice on the stage while the video runs under a pane docked on the left", async () => {
				size = { width: 1180, height: 820 };
				const playing = { update: () => {}, isPlaying: true, getPendingCaptures: () => ({ pending: 1 }), isPlaybackBuffering: () => true };
				const canvas = await load(true, Object.assign(makeEdit(0), playing));
				canvas.setStageInset(true, "left");
				canvas.getViewportContainer().position.x = -200;
				const tick = (canvas as unknown as { onTick(ticker: { deltaTime: number; deltaMS: number }): void }).onTick.bind(canvas);

				for (let ms = 0; ms <= 600; ms += 50) {
					jest.advanceTimersByTime(50);
					tick({ deltaTime: 3, deltaMS: 50 });
				}
				const notice = root().querySelector<HTMLElement>(".ss-buffering-notice")!;

				expect([notice.hidden, notice.style.left]).toEqual([false, "382px"]);
				canvas.dispose();
			});

			it("keeps a zoom and pan the user chose as the pane comes and goes", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");
				const stage = canvas.getViewportContainer();
				canvas.setZoom(1);
				stage.position.set(40, 50);

				canvas.setStageInset(true);
				expect(renderer).toHaveBeenLastCalledWith(810, 820);
				expect([canvas.getZoom(), stage.position.x, stage.position.y]).toEqual([1, 40, 50]);

				canvas.setStageInset(false);
				expect([canvas.getZoom(), stage.position.x, stage.position.y]).toEqual([1, 40, 50]);
				canvas.dispose();
			});
		});

		describe("with the canvas strip along an edge", () => {
			// The strip is 54px thick and sits 8px in from the edge; the fit leaves 16px more
			const STRIP = 62;
			const root = (): HTMLElement => document.querySelector<HTMLElement>("[data-shotstack-studio]")!;
			const property = (name: string): string => root().style.getPropertyValue(name);
			// A 9:16 edit is limited by the stage's height, which is what the strip takes from
			const tall = (): Edit => Object.assign(makeEdit(0), { size: { width: 720, height: 1280 } });
			const fitTall = (width: number, height: number): number => Math.min((width - 32) / 720, (height - 32) / 1280);
			const editBottom = (canvas: Canvas): number => canvas.getViewportContainer().position.y + 1280 * canvas.getZoom();
			const editRight = (canvas: Canvas): number => canvas.getViewportContainer().position.x + 720 * canvas.getZoom();

			it("refits a zoom the user chose when the root was turned before the layout asked for the reserve", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				canvas.setZoom(1);

				// A rotation's orientation change reaches the layout before the root's own refit frame does
				size = { width: 820, height: 1180 };
				canvas.setStageReserve("right");

				expect(canvas.getZoom()).toBeCloseTo(fitZoom(820 - STRIP, 1180));
				canvas.dispose();
			});

			it("refits a zoom the user chose when the root was turned before the pane docked", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				canvas.setZoom(1);

				size = { width: 820, height: 1180 };
				canvas.setStageInset(true);

				expect(canvas.getZoom()).toBeCloseTo(fitZoom(820 - 296, 1180));
				canvas.dispose();
			});

			it("keeps a zoom the user chose on a padded root that a host measured with resize()", async () => {
				size = { width: 1180, height: 820 };
				root().style.paddingLeft = "20px";
				root().style.paddingRight = "20px";
				const canvas = await load();
				canvas.resize();
				canvas.setZoom(1);

				canvas.setStageReserve("bottom");

				expect(canvas.getZoom()).toBe(1);
				canvas.dispose();
			});

			it("keeps a zoom the user chose when only the root's height changed before the reserve", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				canvas.setZoom(1);

				size = { width: 1180, height: 700 };
				canvas.setStageReserve("bottom");

				expect(canvas.getZoom()).toBe(1);
				canvas.dispose();
			});

			it("ends a landscape iPad's fitted 9:16 edit 16 px above the strip", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load(true, tall());
				expect(editBottom(canvas)).toBeGreaterThan(820 - STRIP);

				canvas.setStageReserve("bottom");

				expect(editBottom(canvas)).toBeLessThanOrEqual(820 - STRIP - 16 + 0.001);
				expect(canvas.getZoom()).toBeCloseTo(fitTall(1180, 820 - STRIP));
				canvas.dispose();
			});

			it("takes the bottom from the renderer, the hit area and the centring, and publishes it for the canvas's margin", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				canvas.setStageReserve("bottom");

				expect(renderer).toHaveBeenLastCalledWith(1180, 820 - STRIP);
				expect((canvas.application.stage.hitArea as pixi.Rectangle).height).toBe(820 - STRIP);
				expect(canvas.getViewportContainer().position.y + (720 * canvas.getZoom()) / 2).toBeCloseTo((820 - STRIP) / 2);
				expect([property("--ss-stage-reserve-bottom"), property("--ss-stage-reserve-right"), property("--ss-stage-inset")]).toEqual(["62px", "", ""]);
				canvas.dispose();
			});

			it("takes the right from a phone turned landscape, ending the fitted edit left of the vertical strip", async () => {
				size = { width: 844, height: 285 };
				const canvas = await load(true, tall());

				canvas.setStageReserve("right");

				expect((canvas.application.stage.hitArea as pixi.Rectangle).width).toBe(844 - STRIP);
				expect(editRight(canvas)).toBeLessThanOrEqual(844 - STRIP - 16 + 0.001);
				expect([property("--ss-stage-reserve-right"), property("--ss-stage-reserve-bottom"), property("--ss-stage-inset")]).toEqual(["62px", "", ""]);
				canvas.dispose();
			});

			it("adds the right to a docked pane's inset, which the strip's own position still reads alone", async () => {
				size = { width: 844, height: 285 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				canvas.setStageInset(true);
				canvas.setStageReserve("right");

				expect(renderer).toHaveBeenLastCalledWith(844 - 296 - STRIP, 285);
				expect([property("--ss-stage-inset"), property("--ss-stage-reserve-right")]).toEqual(["296px", "62px"]);
				canvas.dispose();
			});

			it("takes the bottom from a tablet's stage beside its pane", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				canvas.setStageInset(true);
				canvas.setStageReserve("bottom");

				expect(renderer).toHaveBeenLastCalledWith(1180 - 370, 820 - STRIP);
				expect([property("--ss-stage-inset"), property("--ss-stage-reserve-bottom")]).toEqual(["370px", "62px"]);
				canvas.dispose();
			});

			it.each<["bottom" | "right", [number, number]]>([
				["bottom", [1180, 700 - STRIP]],
				["right", [1180 - STRIP, 700]]
			])("keeps the %s reserve through a refit, and stays quiet while the root keeps its size", async (side, resized) => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				canvas.setStageReserve(side);
				const renderer = jest.spyOn(canvas.application.renderer, "resize");
				const fit = jest.spyOn(canvas, "zoomToFit");

				fire();
				frame();
				expect([renderer, fit].map(spy => spy.mock.calls.length)).toEqual([0, 0]);

				size = { width: 1180, height: 700 };
				fire();
				frame();
				expect(renderer).toHaveBeenCalledTimes(1);
				expect(renderer).toHaveBeenLastCalledWith(...resized);

				fire();
				frame();
				expect(renderer).toHaveBeenCalledTimes(1);
				canvas.dispose();
			});

			it("keeps a user's zoom through a refit that changes only the height, with the reserve in place", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				canvas.setStageReserve("right");
				canvas.setZoom(1);

				size = { width: 1180, height: 700 };
				fire();
				frame();

				expect(canvas.getZoom()).toBe(1);
				canvas.dispose();
			});

			it("keeps a zoom and pan the user chose as the reserve comes and goes", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const stage = canvas.getViewportContainer();
				canvas.setZoom(1);
				stage.position.set(40, 50);

				canvas.setStageReserve("bottom");
				expect([canvas.getZoom(), stage.position.x, stage.position.y]).toEqual([1, 40, 50]);

				canvas.setStageReserve("right");
				expect([canvas.getZoom(), stage.position.x, stage.position.y]).toEqual([1, 40, 50]);

				canvas.setStageReserve(null);
				expect([canvas.getZoom(), stage.position.x, stage.position.y]).toEqual([1, 40, 50]);
				canvas.dispose();
			});

			it("refits a view left at fit as the reserve changes, and gives the stage back with the properties gone", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");
				canvas.setStageReserve("bottom");

				canvas.setStageReserve(null);

				expect(renderer).toHaveBeenLastCalledWith(1180, 820);
				expect(canvas.getZoom()).toBeCloseTo(fitZoom(1180, 820));
				expect(root().getAttribute("style") ?? "").not.toContain("--ss-stage");
				canvas.dispose();
			});

			it("leaves a mouse's stage whole, with no property written", async () => {
				const canvas = await load(false);
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				canvas.resize();

				expect(renderer).toHaveBeenLastCalledWith(800, 600);
				expect(root().getAttribute("style") ?? "").not.toContain("--ss-stage");
				canvas.dispose();
			});

			it("clears what it wrote on dispose, and is not asked twice for the side it already has", async () => {
				size = { width: 1180, height: 820 };
				const canvas = await load();
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				canvas.setStageReserve("bottom");
				canvas.setStageReserve("bottom");
				expect(renderer).toHaveBeenCalledTimes(1);

				canvas.dispose();
				expect(root().getAttribute("style") ?? "").not.toContain("--ss-stage");
			});
		});

		it("keeps the selection and the toolbar mode", async () => {
			const edit = Object.assign(makeEdit(0), { selectClip: jest.fn(), clearSelection: jest.fn() });
			const canvas = await load(true, edit);
			const ui = UIController.minimal(edit as unknown as Edit, canvas);
			Object.assign(ui, { toolbarMode: "clip" });

			size = { width: 600, height: 800 };
			fire();
			frame();

			expect(canvas.getZoom()).toBeCloseTo(fitZoom(600, 800));
			expect(edit.selectClip).not.toHaveBeenCalled();
			expect(edit.clearSelection).not.toHaveBeenCalled();
			expect((ui as unknown as { toolbarMode: string }).toolbarMode).toBe("clip");
			ui.dispose();
			canvas.dispose();
		});

		it("disconnects its observers, removes its focusout listeners and cancels a queued frame on dispose", async () => {
			const add = jest.spyOn(document, "addEventListener");
			const remove = jest.spyOn(document, "removeEventListener");
			try {
				const canvas = await load();
				const requested = jest.spyOn(window, "requestAnimationFrame");
				const cancel = jest.spyOn(window, "cancelAnimationFrame");
				const renderer = jest.spyOn(canvas.application.renderer, "resize");

				size = { width: 600, height: 800 };
				fire();
				const queued = requested.mock.results.at(-1)?.value;
				canvas.dispose();
				frame();

				observers.forEach(({ disconnect }) => expect(disconnect).toHaveBeenCalled());
				const handlers = (spy: jest.SpyInstance): unknown[] => spy.mock.calls.filter(([type]) => type === "focusout").map(([, handler]) => handler);
				// The tier observer's listener and the refit's
				expect(handlers(add).length).toBeGreaterThan(1);
				handlers(add).forEach(handler => expect(handlers(remove)).toContain(handler));
				expect(cancel).toHaveBeenCalledWith(queued);
				expect(renderer).not.toHaveBeenCalled();
			} finally {
				add.mockRestore();
				remove.mockRestore();
			}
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
