/**
 * @jest-environment jsdom
 */
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { PluginCanvasOverlay } from "@core/plugins";
import type { Container } from "pixi.js";

import { frames as draw, mountStudio } from "./helpers/studio-canvas";

let edit: Edit;
let canvas: Canvas;
let canvasDisposed = false;

async function load(before?: () => void): Promise<void> {
	({ edit, canvas } = await mountStudio(made => {
		edit = made;
		before?.();
	}));
}

const frames = (count: number): void => draw(canvas, count);

interface Watched extends PluginCanvasOverlay {
	layer: Container | null;
	draws: number;
	disposals: number;
}

function watched(): Watched {
	return {
		layer: null,
		draws: 0,
		disposals: 0,
		mount(layer) {
			this.layer = layer;
		},
		draw() {
			this.draws += 1;
		},
		dispose() {
			this.disposals += 1;
		}
	};
}

const overlaid = (name: string, overlay: PluginCanvasOverlay) => ({
	name,
	setup: ({ unstable_registerCanvasOverlay }: { unstable_registerCanvasOverlay(overlay: PluginCanvasOverlay): void }) =>
		unstable_registerCanvasOverlay(overlay)
});

afterEach(() => {
	if (!canvasDisposed) canvas.dispose();
	canvasDisposed = false;
	edit.dispose();
});

describe("canvas overlays", () => {
	it("draw each frame, and stop once their plugin goes", async () => {
		const overlay = watched();
		await load(() => edit.use(overlaid("acme-guides", overlay)));
		frames(3);
		const { layer } = overlay;
		edit.removePlugin("acme-guides");
		frames(2);

		expect([overlay.draws, overlay.disposals, layer?.destroyed]).toEqual([3, 1, true]);
	});

	it("draw each frame with no `mount`", async () => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const drawn = jest.fn();
		await load(() => edit.use(overlaid("acme-follow", { draw: drawn })));
		frames(2);

		expect([drawn.mock.calls.length, logged.mock.calls]).toEqual([2, []]);
		logged.mockRestore();
	});

	it("read a clip's value as it is dragged, and as a cancelled drag puts it back", async () => {
		await load();
		const clipId = edit.getClipId(0, 0)!;
		const drawn: unknown[] = [];
		const drag = edit.use({
			name: "acme-follow",
			setup: ({ unstable_registerCanvasOverlay: register, unstable_getResolvedClip: read, unstable_beginTransaction: begin }) => {
				register({ mount: () => {}, draw: () => drawn.push(read(clipId)?.offset?.x) });
				return begin();
			}
		});
		frames(1);
		[0.1, 0.2].forEach(x => {
			drag.update(clipId, { offset: { x } });
			frames(1);
		});
		drag.cancel();
		frames(1);

		expect(drawn).toEqual([undefined, 0.1, 0.2, undefined]);
	});

	it("start drawing when their plugin is installed after the canvas loads", async () => {
		const overlay = watched();
		await load();
		edit.use(overlaid("acme-guides", overlay));
		frames(2);

		expect([overlay.layer?.destroyed, overlay.draws]).toEqual([false, 2]);
	});

	it("draw in the edit's pixels, wherever the canvas is zoomed or panned", async () => {
		const overlay = watched();
		await load(() => edit.use(overlaid("acme-guides", overlay)));
		canvas.setZoom(2);
		const point = { x: 640, y: 360 };

		expect(overlay.layer?.toGlobal(point)).toEqual(canvas.getViewportContainer().toGlobal(point));
	});

	it("sit above the frame, and frame captures leave them out", async () => {
		const overlay = watched();
		await load(() => edit.use(overlaid("acme-guides", overlay)));
		const frame = canvas.getViewportContainer();
		const shared = frame.parent as Container;
		let below = overlay.layer as Container;
		while (below.parent !== shared) below = below.parent as Container;

		expect(shared.getChildIndex(below)).toBeGreaterThan(shared.getChildIndex(frame));
		expect(
			frame.children.some(function holds(child): boolean {
				return child === overlay.layer || child.children.some(holds);
			})
		).toBe(false);
	});

	it("know the edit's size in pixels, which a resolution sets too", async () => {
		const sizes: { width: number; height: number }[] = [];
		await load(() =>
			edit.use({
				name: "acme-guides",
				setup: ({ edit: calls, unstable_registerCanvasOverlay }) => {
					unstable_registerCanvasOverlay({ mount: () => sizes.push(calls.getOutputSize()) });
					sizes[0] = calls.getOutputSize();
				}
			})
		);
		sizes[0].width = 1;
		await edit.setOutputResolution("sd");

		expect([...sizes, edit.getOutputSize()]).toEqual([
			{ width: 1, height: 720 },
			{ width: 1280, height: 720 },
			{ width: 1024, height: 576 }
		]);
	});

	it("each get their own layer", async () => {
		const [first, second] = [watched(), watched()];
		await load(() => {
			edit.use(overlaid("acme-guides", first));
			edit.use(overlaid("acme-grid", second));
		});

		expect(first.layer).not.toBe(second.layer);
	});

	it("go with the canvas, which mounts no overlay added later", async () => {
		const [overlay, later] = [watched(), watched()];
		await load(() => edit.use(overlaid("acme-guides", overlay)));
		canvas.dispose();
		canvasDisposed = true;
		edit.removePlugin("acme-guides");
		edit.use(overlaid("acme-grid", later));

		expect([overlay.disposals, later.layer]).toEqual([1, null]);
	});

	it("keep the canvas going when one throws, naming its plugin once a call", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const healthy = watched();
		const fail = (): never => {
			throw new Error("broken");
		};
		await load(() => {
			edit.use(overlaid("acme-broken", { mount: fail, draw: fail, dispose: fail }));
			edit.use(overlaid("acme-guides", healthy));
		});
		frames(3);
		edit.removePlugin("acme-broken");

		expect([healthy.draws, error.mock.calls.filter(([label]) => label === "[acme-broken]").length]).toEqual([3, 3]);
		error.mockRestore();
	});
});
