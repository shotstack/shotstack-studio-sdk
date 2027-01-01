/**
 * @jest-environment node
 */

import type { Pair, PinchTarget } from "@canvas/canvas-gestures";
import type { Player } from "@canvas/players/player";
import type { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import type * as pixi from "pixi.js";

import selectOnEdit from "./helpers/selection-handles-edit";

describe("SelectionHandles two-finger pinch on the selected clip", () => {
	let harness: Awaited<ReturnType<typeof selectOnEdit>>;
	let edit: Edit;
	let player: Player;
	let stage: pixi.Container;

	const load = async (clip: Record<string, unknown> = {}, later: Record<string, unknown>[] = []): Promise<void> => {
		harness = await selectOnEdit(clip, later);
		({ edit, player, stage } = harness);
	};

	afterEach(() => harness.dispose());

	const touchEvent = (x: number, y: number): pixi.FederatedPointerEvent => harness.touchEvent(x, y);
	const touch = (x: number, y: number, target?: unknown): void => harness.touch(x, y, target);
	const history = (): number => harness.history();

	const secondFinger = (): PinchTarget | undefined => {
		let pinch: PinchTarget | undefined;
		edit.getInternalEvents().emit(InternalEvent.CanvasGestureStarted, {
			claim: target => {
				pinch = target;
			}
		});
		return pinch;
	};

	const fingers = (spread: number, degrees = 0): Pair => {
		const radians = (degrees * Math.PI) / 180;
		return [
			{ x: 300, y: 300 },
			{ x: 300 + spread * Math.cos(radians), y: 300 + spread * Math.sin(radians) }
		];
	};

	const centre = (): { x: number; y: number } => {
		const { x, y } = player.getPosition();
		const { width, height } = player.getSize();
		return { x: x + width / 2, y: y + height / 2 };
	};

	it.each(["center", "topLeft"])("doubles a %s-anchored image about its centre on a 100 to 200 px spread, in one history entry", async position => {
		await load({ position });
		const before = centre();
		const entries = history();

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(200));
		pinch?.end();

		expect(pinch).toBeDefined();
		expect(player.clipConfiguration).toMatchObject({ width: 800, height: 600, fit: "contain" });
		expect(player.clipConfiguration.scale).toBeUndefined();
		expect(centre().x).toBeCloseTo(before.x);
		expect(centre().y).toBeCloseTo(before.y);
		expect(history()).toBe(entries + 1);
	});

	it.each([
		["grows a 400 × 300 clip only as far as its height allows", {}, 2000, { width: 2880, height: 2160 }],
		["shrinks a 1000 × 80 clip only as far as its height allows", { width: 1000, height: 80 }, 50, { width: 625, height: 50 }]
	])("keeps the shape at the size limits: %s", async (_name, clip, spread, size) => {
		await load(clip);

		touch(10, 10);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(spread));
		pinch?.end();

		expect(player.clipConfiguration).toMatchObject(size);
	});

	it.each([
		["a 1000 × 40 clip pinched in stays as it is", { width: 1000, height: 40 }, 50, { width: 1000, height: 40 }, 0],
		["a 1000 × 4 line pinched in stays as it is", { width: 1000, height: 4 }, 50, { width: 1000, height: 4 }, 0],
		["a 1000 × 40 clip pinched out doubles", { width: 1000, height: 40 }, 200, { width: 2000, height: 80 }, 1]
	])("never grows a clip already under the minimum size on a pinch-in: %s", async (_name, clip, spread, size, added) => {
		await load(clip);
		const entries = history();
		const { width, height } = player.getSize();

		touch(width / 2, height / 2);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(spread));
		pinch?.end();

		expect(player.clipConfiguration).toMatchObject(size);
		expect(history()).toBe(entries + added);
	});

	it.each([
		[
			"records nothing for a pinch that ends where it started",
			[
				[200, 4],
				[100, 0]
			],
			0,
			400
		],
		["keeps the tilt through a resize with a small twist", [[200, 4]], 1, 800]
	])("leaves a clip tilted 3° alone: %s", async (_name, moves, entriesAdded, width) => {
		await load({ transform: { rotate: { angle: 3 } } });
		const entries = history();

		touch(200, 150);
		const pinch = secondFinger();
		moves.forEach(([spread, twist]) => pinch?.move(fingers(100), fingers(spread, twist)));
		pinch?.end();

		expect(player.getRotation()).toBe(3);
		expect(player.clipConfiguration.width).toBe(width);
		expect(history()).toBe(entries + entriesAdded);
	});

	it.each([
		["another clip is selected", (): void => edit.selectClip(0, 1)],
		["the selection clears", (): void => edit.clearSelection()]
	])("puts its clip back, with no history, when %s mid-pinch", async (_name, moveSelection) => {
		await load({}, [{ width: 200, height: 100 }]);
		const other = edit.getPlayerClip(0, 1) as Player;
		const before = structuredClone(player.clipConfiguration);
		const otherBefore = structuredClone(other.clipConfiguration);
		const entries = history();

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(200));
		moveSelection();
		pinch?.move(fingers(100), fingers(300));
		pinch?.end();

		expect(player.clipConfiguration).toEqual(before);
		expect(other.clipConfiguration).toEqual(otherBefore);
		expect(history()).toBe(entries);
	});

	it.each(["pinch", "rotation handle"])("preserves skew tokens across a %s and undo", async gesture => {
		const skew = { x: [{ from: "{{ FROM }}", to: 1, easing: "{{ EASE }}" }] };
		await load({ transform: { skew } });
		// eslint-disable-next-line @typescript-eslint/dot-notation -- Set a preview default without replacing the selected player.
		edit["mergeFieldService"].register({ name: "FROM", defaultValue: "0" });
		edit.resolve();
		if (gesture === "pinch") {
			touch(200, 150);
			const pinch = secondFinger();
			pinch?.move(fingers(100), fingers(150, 30));
			pinch?.end();
		} else {
			touch(-24, -24);
			harness.drag(60, -60);
			harness.lift(60, -60);
		}
		expect(player.getRotation()).not.toBe(0);
		expect(edit.getDocumentClip(0, 0)?.transform?.skew).toEqual(skew);
		await edit.undo();
		expect(player.getRotation()).toBe(0);
		expect(edit.getDocumentClip(0, 0)?.transform?.skew).toEqual(skew);
	});

	it("adds a twist, less the 5° dead zone, to the rotation, and one undo puts back both the size and the angle", async () => {
		await load();
		const entries = history();

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(150, 30));
		pinch?.end();

		expect(player.clipConfiguration).toMatchObject({ width: 600, height: 450 });
		expect(player.getRotation()).toBeCloseTo(25);
		expect(history()).toBe(entries + 1);

		await edit.undo();

		expect(player.clipConfiguration).toMatchObject({ width: 400, height: 300 });
		expect(player.getRotation()).toBe(0);
	});

	it("snaps a twist as the rotation handle does, and leaves the fit alone when the size holds", async () => {
		await load();
		const { fit } = player.clipConfiguration;

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(100, 47));
		pinch?.end();

		expect(player.getRotation()).toBe(45);
		expect(player.clipConfiguration.fit).toBe(fit);
	});

	it("turns by the short way when the fingers cross from 170° to -170°", async () => {
		await load();

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100, 170), fingers(100, -170));
		pinch?.end();

		expect(player.getRotation()).toBeCloseTo(15);
	});

	it("turns a clip at 20° by 1° for a 6° twist", async () => {
		await load({ transform: { rotate: { angle: 20 } } });

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(100, 6));
		pinch?.end();

		expect(player.getRotation()).toBeCloseTo(21);
	});

	it("doesn't flip a clip at 20° as the twist wavers across the dead zone's edge", async () => {
		await load({ transform: { rotate: { angle: 20 } } });

		touch(200, 150);
		const pinch = secondFinger();
		const angles = [4.9, 5.1, 4.9, 5.1, 4.9].map(twist => {
			pinch?.move(fingers(100), fingers(100, twist));
			return player.getRotation();
		});
		pinch?.end();

		angles.slice(1).forEach((angle, i) => expect(Math.abs(angle - angles[i])).toBeLessThanOrEqual(0.1 + 1e-9));
	});

	it("puts its clip back, with no history, when the platform cancels the pinch", async () => {
		await load();
		const initial = structuredClone(player.clipConfiguration);
		const entries = history();

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(200, 30));
		pinch?.cancel();

		expect(player.clipConfiguration).toEqual(initial);
		expect(history()).toBe(entries);
	});

	it("keeps pinching when its own clip is selected again", async () => {
		await load();
		const entries = history();

		touch(200, 150);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(150));
		edit.selectClip(0, 0);
		pinch?.move(fingers(100), fingers(200));
		pinch?.end();

		expect(player.clipConfiguration).toMatchObject({ width: 800, height: 600 });
		expect(history()).toBe(entries + 1);
	});

	it("leaves the pinch to the canvas when the first finger landed off the clip, whatever an earlier touch hit", async () => {
		await load();
		touch(200, 150);
		stage.emit("pointerup", touchEvent(200, 150));

		touch(-300, -300, {});

		expect(secondFinger()).toBeUndefined();
		expect(player.clipConfiguration).toMatchObject({ width: 400, height: 300 });
	});

	it("puts back a drag the first finger started, then resizes from there, in one history entry", async () => {
		await load();
		const offset = { ...player.clipConfiguration.offset };
		const entries = history();

		touch(200, 150);
		stage.emit("globalpointermove", touchEvent(300, 250));
		expect(player.clipConfiguration.offset).not.toEqual(offset);

		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(200));
		pinch?.end();

		expect(player.clipConfiguration).toMatchObject({ width: 800, height: 600, offset });
		expect(history()).toBe(entries + 1);
	});

	it("leaves the pinch to the canvas over a selected clip that's off screen", async () => {
		await load({ start: 1 });

		touch(200, 150, {});

		expect(player.isActive()).toBe(false);
		expect(secondFinger()).toBeUndefined();
	});

	it("leaves the pinch to the canvas for a clip whose offset is keyframed", async () => {
		await load();
		player.clipConfiguration.offset = { x: [{ from: 0, to: 0.2, start: 0, length: 1, interpolation: "linear" }], y: 0 };

		touch(200, 150);

		expect(secondFinger()).toBeUndefined();
	});

	it.each([
		["with an explicit size", {}],
		["filling the edit", { width: undefined, height: undefined }]
	])("records nothing for a pinch that ends where it started, on a clip %s", async (_name, clip) => {
		await load(clip);
		const initial = structuredClone(player.clipConfiguration);
		const entries = history();
		const { width, height } = player.getSize();

		touch(width / 2, height / 2);
		const pinch = secondFinger();
		pinch?.move(fingers(100), fingers(200));
		pinch?.move(fingers(100), fingers(100));
		pinch?.end();

		expect(pinch).toBeDefined();
		expect(history()).toBe(entries);
		expect(player.clipConfiguration).toEqual(initial);
	});
});
