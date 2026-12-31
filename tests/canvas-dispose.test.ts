/**
 * @jest-environment jsdom
 *
 * Two canvases share one document and pixi's module-level pools, so disposing
 * one must leave the other able to draw. pixi is real here; only the WebGL
 * context underneath it is a stand-in, because jsdom has none.
 */

import type { Player } from "@canvas/players/player";
import { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { EditorStateStore } from "@core/editor-state";
import { InternalEvent } from "@core/events/edit-events";
import { Registry } from "@core/registry";
import { sec } from "@core/timing/types";
import * as pixi from "pixi.js";

import { resetStyleInjection } from "../src/styles/inject";
import installFakeWebGL from "./helpers/fake-webgl";
import dispatchPointer from "./helpers/pointer-event";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

/** A clip on its own blend mode, so each one draws as a separate batch. */
const makeClip = (index: number): Pick<Player, "getContainer" | "getStart"> => {
	const sprite = new pixi.Sprite(pixi.Texture.WHITE);
	sprite.blendMode = index % 2 ? "add" : "normal";
	return { getContainer: () => sprite, getStart: () => sec(index) };
};

const makeEdit = (clips: number, emit: (...args: unknown[]) => void = () => {}): Edit => {
	const events = { on: () => () => {}, off: () => {}, emit };
	let canvas: Canvas | null = null;
	return {
		canvasOverlays: new Registry(),
		dropTargets: new Registry(),
		editorState: new EditorStateStore(),
		setCanvas: (made: Canvas) => {
			canvas = made;
		},
		getCanvas: () => canvas,
		size: { width: 1280, height: 720 },
		events,
		getInternalEvents: () => events,
		getTimelineBackground: () => "#000000",
		getTracks: () => [Array.from({ length: clips }, (_, index) => makeClip(index))]
	} as unknown as Edit;
};

describe("Canvas dispose", () => {
	const lostContexts: HTMLCanvasElement[] = [];

	beforeAll(() => installFakeWebGL(canvas => lostContexts.push(canvas)));

	beforeEach(() => {
		lostContexts.length = 0;
		document.body.innerHTML = `<div data-shotstack-studio></div>`;
	});

	it("tells the editor state its zoom as it fits and zooms", async () => {
		const edit = makeEdit(0);
		const canvas = new Canvas(edit, { selectionHandles: false });
		await canvas.load();
		const fitted = [edit.editorState.get().canvasZoom, canvas.getZoom()];

		canvas.setZoom(2);

		expect([fitted[0], edit.editorState.get().canvasZoom]).toEqual([fitted[1], 2]);
		expect(fitted[1]).not.toBe(1);
		canvas.dispose();
	});

	it("draws the selection unless the host leaves the handles out", async () => {
		const layers = async (options?: { selectionHandles: boolean }): Promise<number> => {
			const canvas = new Canvas({ ...makeEdit(0), getPlayerClipByIds: () => null } as unknown as Edit, options);
			await canvas.load();
			const count = canvas.overlayContainer?.children.length ?? 0;
			canvas.dispose();
			return count;
		};

		expect((await layers()) - (await layers({ selectionHandles: false }))).toBe(1);
	});

	const mount = async (clips = 0): Promise<Canvas> => {
		const canvas = new Canvas(makeEdit(clips), { selectionHandles: false });
		await canvas.load();
		canvas.application.stop();
		// A redraw after a scene change cycles the batcher's batches through pixi's shared pool, as a live editor does on every edit.
		canvas.application.render();
		canvas.application.stage.addChild(new pixi.Container());
		canvas.application.render();
		return canvas;
	};

	it("brings its styles, so a page with no timeline has them too", async () => {
		resetStyleInjection();
		const canvas = await mount();

		expect(document.getElementById("shotstack-studio-styles")).not.toBeNull();
		canvas.dispose();
	});

	it("moves the video for a wheel over it, and leaves one over a host's own element in the root to scroll", async () => {
		const canvas = await mount();
		const list = document.querySelector("[data-shotstack-studio]")!.appendChild(document.createElement("ul"));
		const wheel = (target: Element): boolean => target.dispatchEvent(new WheelEvent("wheel", { deltaY: 30, bubbles: true, cancelable: true }));
		const top = (): number => canvas.getFrame()!.frame.top;
		const before = top();

		expect(wheel(list)).toBe(true);
		expect(top()).toBe(before);

		expect(wheel(canvas.application.canvas)).toBe(false);
		expect(top()).toBe(before - 30);
		canvas.dispose();
	});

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
			const canvas = new Canvas(makeEdit(0), { selectionHandles: false });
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
			expect(pointerListeners.size).toBe(1);

			await canvas.load();

			expect(pointerListeners.size).toBe(1);
			expect(root.dataset["ssTier"]).toBe("compact");
			canvas.dispose();
			expect(pointerListeners.size).toBe(0);
		});

		it("marks the root and fits with 16 px each side on a touch screen, until disposed", async () => {
			const { canvas, root } = await load(true);

			expect(root.dataset["ssTier"]).toBe("compact");
			expect(canvas.getZoom()).toBeCloseTo((800 - 32) / 1280);

			canvas.dispose();
			expect(root.dataset["ssTier"]).toBeUndefined();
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
			const canvas = new Canvas(edit, { selectionHandles: false });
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

		it("refits after it loads again with a refit waiting", async () => {
			const canvas = await load();
			size = { width: 600, height: 800 };
			fire();
			jest.useRealTimers();
			await canvas.load();
			canvas.application.stop();
			jest.useFakeTimers();

			size = { width: 800, height: 400 };
			fire();
			frame();

			expect(canvas.getZoom()).toBeCloseTo(fitZoom(800, 400));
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

		it("refits after a capture that the root changed size during", async () => {
			const canvas = await load();
			let finish!: (picture: string) => void;
			jest.spyOn(canvas.application.renderer.extract, "base64").mockReturnValue(
				new Promise(resolve => {
					finish = resolve;
				})
			);
			const capture = canvas.captureFrame();

			size = { width: 800, height: 400 };
			fire();
			frame();
			expect(canvas.getViewportContainer().scale.x).toBe(1);
			finish("data:");
			await capture;
			frame();

			expect(canvas.getZoom()).toBeCloseTo(fitZoom(800, 400));
			expect(canvas.getViewportContainer().scale.x).toBeCloseTo(fitZoom(800, 400));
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
			dispatchPointer(target, event);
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
			const canvas = new Canvas(makeEdit(0, emit), { selectionHandles: false });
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

		it("tracks pointers once, however many times the root is set up", async () => {
			const emit = jest.fn();
			const canvas = new Canvas(makeEdit(0, emit), { selectionHandles: false });
			await canvas.load();
			canvas.application.stop();
			const view = canvas.application.canvas;

			(canvas as unknown as { setupTouchHandling(root: HTMLElement): void }).setupTouchHandling(view.parentElement as HTMLElement);
			pinchOut(view);

			expect(started(emit)).toBe(1);
			canvas.dispose();
		});
	});

	describe("while it loads, and as it loads again", () => {
		const shape = { asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start: 0, length: 2 };
		let root: HTMLElement;
		let edit: Edit;
		let apps: pixi.Application[];
		let listening: Map<EventTarget, Set<unknown>>;

		const addRoot = (): HTMLElement => {
			const made = document.createElement("div");
			made.setAttribute("data-shotstack-studio", "");
			made.getBoundingClientRect = () => ({ width: 800, height: 600 }) as DOMRect;
			// A canvas leaves its root positioned
			made.style.position = "relative";
			document.body.prepend(made);
			return made;
		};
		const watch = (target: EventTarget): void => {
			const live = new Set<unknown>();
			listening.set(target, live);
			const { addEventListener, removeEventListener } = target;
			jest.spyOn(target, "addEventListener").mockImplementation((...args) => {
				live.add(args[1]);
				addEventListener.apply(target, args);
			});
			jest.spyOn(target, "removeEventListener").mockImplementation((...args) => {
				live.delete(args[1]);
				removeEventListener.apply(target, args);
			});
		};
		const sizes = (listeners: object): number[] => Object.values(listeners).map((set: Set<unknown>) => set.size);
		/** What a canvas adds to the page, a root, the edit and the graphics card */
		const held = (of = root) => {
			const { events } = edit.getInternalEvents() as unknown as { events: object };
			const registries = [edit.canvasOverlays, edit.dropTargets] as unknown as { listeners: Set<unknown> }[];
			return {
				markup: of.outerHTML,
				listeners: [of, document, window].map(target => listening.get(target)!.size),
				events: sizes(events),
				registries: sizes(registries.map(({ listeners }) => listeners)),
				drops: edit.dropTargets.items().length,
				canvas: edit.getCanvas() !== null,
				renderers: apps.filter(({ renderer }) => renderer).length
			};
		};
		const load = async (canvas: Canvas): Promise<void> => {
			await canvas.load();
			canvas.application.ticker?.stop();
		};

		beforeEach(() => {
			document.body.innerHTML = "";
			root = addRoot();
			edit = new Edit({ timeline: { tracks: [{ clips: [shape] }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } } as never);
			listening = new Map();
			[root, document, window].forEach(watch);
			apps = [];
			const { init } = pixi.Application.prototype;
			jest.spyOn(pixi.Application.prototype, "init").mockImplementation(function start(this: pixi.Application, options) {
				apps.push(this);
				return init.call(this, options);
			});
		});

		afterEach(() => {
			edit.dispose();
			[root, document, window].forEach(target => {
				jest.mocked(target.addEventListener).mockRestore();
				jest.mocked(target.removeEventListener).mockRestore();
			});
			jest.mocked(pixi.Application.prototype.init).mockRestore();
		});

		const stages: [string, (canvas: Canvas) => Promise<void>][] = [
			["before its load", async canvas => canvas.dispose()],
			[
				"as its load begins",
				async canvas => {
					const loading = load(canvas);
					canvas.dispose();
					await loading;
				}
			],
			[
				"as its renderer starts",
				async canvas => {
					const loading = load(canvas);
					await Promise.resolve();
					await Promise.resolve();
					canvas.dispose();
					await loading;
				}
			],
			[
				"as it tells its zoom",
				async canvas => {
					const stop = edit.editorState.on(({ canvasZoom }) => canvasZoom !== 1 && canvas.dispose());
					await load(canvas);
					stop();
				}
			],
			[
				"as it tells its first frame",
				async canvas => {
					const go = (): void => canvas.dispose();
					edit.getInternalEvents().on(InternalEvent.CanvasFrameChanged, go);
					await load(canvas);
					edit.getInternalEvents().off(InternalEvent.CanvasFrameChanged, go);
				}
			],
			[
				"as the first of two overlays mounts",
				async canvas => {
					const mounted: string[] = [];
					const drop = ["first", "second"].map(name =>
						edit.canvasOverlays.add({ mount: () => [mounted.push(name), canvas.dispose()], dispose: () => mounted.push(`${name} goes`) })
					);
					await load(canvas);
					drop.forEach(remove => remove());
					expect(mounted).toEqual(["first", "first goes"]);
				}
			],
			[
				"once loaded",
				async canvas => {
					await load(canvas);
					canvas.dispose();
				}
			],
			[
				"twice, as the user pans",
				async canvas => {
					await load(canvas);
					root.dispatchEvent(Object.assign(new Event("pointerdown"), { button: 1 }));
					expect(root.className).toBe("ss-canvas-panning");
					canvas.dispose();
					canvas.dispose();
				}
			]
		];

		it.each(stages)("leaves nothing when disposed %s, and the next canvas loads", async (_, stage) => {
			root.className = "";
			const before = held();
			const canvas = new Canvas(edit);
			await stage(canvas);
			const after = held();

			const next = new Canvas(edit);
			await load(next);
			const shown = [root.querySelectorAll("canvas").length, next.getFrame()?.stage.left];
			next.dispose();

			expect(after).toEqual(before);
			expect([canvas.getFrame(), canvas.getRootElement(), shown]).toEqual([null, null, [1, 0]]);
			expect(held()).toEqual(before);
		});

		it.each<[string, (canvas: Canvas) => unknown]>([
			["disposed", canvas => canvas.dispose()],
			["loaded again", load]
		])("resolves its load, and leaves nothing, when %s after any step of it", async (_, act) => {
			const before = held();
			const from = async (steps: number): Promise<number> => {
				const canvas = new Canvas(edit);
				let loaded = false;
				const loading = load(canvas).then(() => {
					loaded = true;
				});
				await Array.from({ length: steps }).reduce<Promise<unknown>>(last => last.then(() => {}), Promise.resolve());
				const last = loaded;
				const result = await Promise.allSettled([act(canvas), loading]);
				canvas.dispose();
				expect({ steps, result: result.map(({ status }) => status), held: held() }).toEqual({
					steps,
					result: ["fulfilled", "fulfilled"],
					held: before
				});
				return last ? steps : from(steps + 1);
			};

			expect(await from(0)).toBeGreaterThan(9);
		});

		it("has no frame, and tells of none, until it loads", async () => {
			const canvas = new Canvas(edit);
			const told: boolean[] = [];
			edit.getInternalEvents().on(InternalEvent.CanvasFrameChanged, () => told.push(canvas.getFrame() !== null));
			const fit = (): void => edit.getInternalEvents().emit(InternalEvent.ViewportNeedsZoomToFit);

			const loading = load(canvas);
			fit();
			const starting = [canvas.getFrame(), [...told]];
			await loading;
			const loaded = [canvas.getFrame()?.stage, new Set(told)];
			told.length = 0;
			const again = load(canvas);
			fit();
			const reloading = [canvas.getFrame(), [...told]];
			await again;

			expect([starting, loaded, reloading]).toEqual([
				[null, []],
				[{ left: 0, top: 0, right: 800, bottom: 600 }, new Set([true])],
				[null, []]
			]);
			expect(canvas.getFrame()).not.toBeNull();
			canvas.dispose();
		});

		it("lets go of the root it had as it loads in another, and mounts its overlays there", async () => {
			const layers: pixi.Container[] = [];
			edit.canvasOverlays.add({ mount: layer => layers.push(layer) });
			const before = held();
			const canvas = new Canvas(edit);
			await load(canvas);
			const old = root;
			const view = canvas.application.canvas;
			root = addRoot();
			watch(root);

			await load(canvas);

			const left = held(old);
			expect([left.markup, left.listeners[0], left.renderers, lostContexts.includes(view)]).toEqual([before.markup, 0, 1, true]);
			expect([root.querySelectorAll("canvas").length, root.dataset["ssTier"]]).toEqual([1, "desktop"]);
			expect(layers.map(({ destroyed }) => destroyed)).toEqual([true, false]);
			canvas.dispose();
			expect(held()).toEqual(before);
		});

		it("gives the edit back to the canvas that has its overlays when a newer one goes part way through its load", async () => {
			const older = new Canvas(edit);
			await load(older);
			const state = edit.editorState.get();
			root = addRoot();
			root.getBoundingClientRect = () => ({ width: 400, height: 300 }) as DOMRect;
			watch(root);
			const newer = new Canvas(edit);
			const zooms: number[] = [];
			const go = (): void => {
				zooms.push(edit.editorState.get().canvasZoom);
				newer.dispose();
			};
			edit.getInternalEvents().on(InternalEvent.CanvasFrameChanged, go);
			await load(newer);
			edit.getInternalEvents().off(InternalEvent.CanvasFrameChanged, go);

			expect(zooms[0]).toBeLessThan(state.canvasZoom);
			expect([edit.getCanvas() === older, edit.editorState.get()]).toEqual([true, state]);
			older.dispose();
			expect(edit.getCanvas()).toBeNull();
		});

		it("lets go of a guide as it loads again", async () => {
			const canvas = new Canvas(edit, { selectionHandles: false });
			await load(canvas);
			const lit = (): number => canvas.overlayContainer.getLocalBounds().width;
			canvas.showAlignmentGuide("canvas", "x", 100);
			const before = lit();
			root = addRoot();
			watch(root);

			await load(canvas);

			expect([before, lit(), canvas.overlayContainer.children.length]).toEqual([2, 0, 1]);
			canvas.dispose();
		});

		it("draws once however its loads overlap, and both resolve", async () => {
			const before = held();
			const canvas = new Canvas(edit);

			await Promise.all([load(canvas), load(canvas)]);

			expect([root.querySelectorAll("canvas").length, held().renderers]).toEqual([1, 1]);
			canvas.dispose();
			expect(held()).toEqual(before);
		});

		it("keeps its application through its first load, for a host that made an exporter before it", async () => {
			const canvas = new Canvas(edit);
			const { application } = canvas;
			await load(canvas);
			expect(canvas.application).toBe(application);
			canvas.dispose();
		});

		it.each<[string, (canvas: Canvas) => Promise<Canvas>]>([
			[
				"it loads again",
				async canvas => {
					await load(canvas);
					await edit.load();
					await load(canvas);
					return canvas;
				}
			],
			[
				"another takes its place",
				async canvas => {
					await load(canvas);
					await edit.load();
					canvas.dispose();
					const next = new Canvas(edit);
					await load(next);
					return next;
				}
			],
			[
				"it loads after the edit",
				async canvas => {
					await edit.load();
					await load(canvas);
					return canvas;
				}
			]
		])("masks a clip with its matte as %s, before a frame is asked for", async (_, act) => {
			edit.dispose();
			const matte = { asset: { type: "luma", src: "https://example.com/matte.png" }, start: 0, length: 2 };
			edit = new Edit({ timeline: { tracks: [{ clips: [shape, matte] }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } } as never);
			const source = new pixi.ImageSource({ resource: document.createElement("canvas"), width: 100, height: 100 });
			jest.spyOn(edit.assetLoader, "load").mockResolvedValue(new pixi.Texture({ source }));
			const failed = jest.fn();
			edit.events.on("clip:loadFailed", failed);

			const draw = jest.spyOn(pixi.AbstractRenderer.prototype, "render");
			const canvas = await act(new Canvas(edit));
			const [content, luma] = edit.getTracks()[0];
			const { renderer } = canvas.application;
			const { texture } = (content.getLumaWrapper().mask ?? {}) as pixi.Sprite;
			const drawn = () =>
				draw.mock.calls.flatMap(([options], call) => ("target" in options && draw.mock.contexts[call] === renderer ? [options.target] : []));

			expect([drawn().length, drawn()[0] === texture, luma.getContainer().parent === null]).toEqual([1, true, true]);
			for (let frame = 0; frame < 4; frame += 1) edit.update(0, 0 as never);
			expect([drawn().length, texture.destroyed]).toEqual([1, false]);
			expect(() => canvas.application.render()).not.toThrow();
			expect(failed).not.toHaveBeenCalled();
			draw.mockRestore();
			canvas.dispose();
		});

		it.each<[string, (canvas: Canvas) => void]>([
			["the canvas is", canvas => canvas.dispose()],
			["the edit is", () => edit.dispose()]
		])("lets go of the renderer that drew its mattes once %s disposed", async (_, dispose) => {
			const canvas = new Canvas(edit);
			await load(canvas);
			edit.update(0, 0 as never);
			const kept = () => Reflect.get(Reflect.get(edit, "lumaMaskController"), "renderer");
			const before = kept();
			dispose(canvas);

			expect([before === null, kept()]).toEqual([false, null]);
			canvas.dispose();
		});

		it("does nothing when moved or zoomed once disposed, and its edit then goes without a warning", async () => {
			const canvas = new Canvas(edit);
			await load(canvas);
			await edit.load();
			const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			canvas.dispose();

			expect(() => {
				canvas.centerEdit();
				canvas.zoomToFit();
				canvas.setZoom(2);
				canvas.resize();
				edit.dispose();
			}).not.toThrow();
			expect(warn.mock.calls).toEqual([]);
			warn.mockRestore();
		});
	});
});
