import type { Player } from "@canvas/players/player";
import { Edit } from "@core/edit-session";
import { SelectionHandles } from "@core/ui/selection-handles";
import * as pixi from "pixi.js";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// Every image loads as a blank texture, so the edit needs no network.
jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: { on: jest.fn(), off: jest.fn() }
	}))
}));

type Pointer = { pointerType?: string; pointerId?: number; target?: unknown };

const image = (src: string): { type: "image"; src: string } => ({ type: "image", src });

/** A real edit whose first clip, 400 × 300 at the origin of its own pixels, is selected under mounted SelectionHandles. */
export default async function selectOnEdit(clip: Record<string, unknown> = {}, later: Record<string, unknown>[] = []) {
	const edit = new Edit({
		timeline: {
			tracks: [
				{
					clips: [
						{ asset: image("https://example.com/a.jpg"), start: 0, length: 1, width: 400, height: 300, offset: { x: 0.1, y: -0.1 }, ...clip },
						...later.map(next => ({ asset: image("https://example.com/b.jpg"), start: 1, length: 1, ...next }))
					]
				}
			]
		},
		output: { size: { width: 1920, height: 1080 }, format: "mp4" }
	});
	await edit.load();
	jest.spyOn(edit, "getViewportContainer").mockReturnValue(new pixi.Container());
	// Measuring the dimension label needs a DOM canvas; its size doesn't matter here.
	jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);

	const handles = new SelectionHandles(edit);
	const stage = new pixi.Container();
	const canvas = new EventTarget();
	handles.mount(new pixi.Container(), { stage, canvas } as unknown as pixi.Application);
	edit.selectClip(0, 0);

	/** A pointer at a point in the clip's own pixels; the stand-in clip sits at the origin, so it's the global point too. */
	const pointerEvent = (
		x: number,
		y: number,
		{ pointerType = "touch", pointerId = 1, target = stage as unknown }: Pointer = {}
	): pixi.FederatedPointerEvent => {
		const event = {
			pointerType,
			pointerId,
			button: 0,
			globalX: x,
			globalY: y,
			target,
			propagationStopped: false,
			stopPropagation: () => {
				event.propagationStopped = true;
			},
			getLocalPosition: () => ({ x, y })
		};
		return event as unknown as pixi.FederatedPointerEvent;
	};

	/** A press, as Pixi delivers it when the stage is the target. */
	const press = (x: number, y: number, pointer?: Pointer): void => {
		const event = pointerEvent(x, y, pointer);
		stage.emit("pointerdowncapture", event);
		stage.emit("pointerdown", event);
	};

	return {
		edit,
		handles,
		stage,
		canvas,
		player: edit.getPlayerClip(0, 0) as Player,
		touchEvent: (x: number, y: number, target?: unknown) => pointerEvent(x, y, { target }),
		press,
		/** A first finger landing. */
		touch: (x: number, y: number, target?: unknown): void => press(x, y, { target }),
		drag: (x: number, y: number, pointer?: Pointer): void => {
			stage.emit("globalpointermove", pointerEvent(x, y, pointer));
		},
		lift: (x: number, y: number, pointer?: Pointer): void => {
			stage.emit("pointerup", pointerEvent(x, y, pointer));
		},
		/** The browser giving up on a pointer: Pixi maps none, so it reaches the canvas element as a DOM event. */
		cancel: ({ pointerType = "touch", pointerId = 1 }: Pointer = {}): void => {
			canvas.dispatchEvent(Object.assign(new Event("pointercancel"), { pointerType, pointerId }));
		},
		history: (): number => (edit as unknown as { commandHistory: unknown[] }).commandHistory.length,
		dispose: (): void => {
			handles.dispose();
			edit.dispose();
		}
	};
}
