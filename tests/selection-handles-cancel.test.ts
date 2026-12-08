/**
 * @jest-environment node
 */

import { InternalEvent } from "@core/events/edit-events";
import selectOnEdit from "./helpers/selection-handles-edit";

describe("SelectionHandles when the browser cancels a pointer", () => {
	let harness: Awaited<ReturnType<typeof selectOnEdit>>;

	afterEach(() => harness.dispose());

	// Where the finger lands in the clip's own pixels, the interaction that starts, and where the finger then moves.
	it.each([
		["a corner resize", [2, 2], "scaleDirection", [40, 40]],
		["an edge resize", [2, 150], "edgeDragDirection", [40, 150]],
		["a rotation", [-24, -24], "isRotating", [60, -60]],
		["a move", [200, 150], "isDragging", [300, 250]]
	])("puts back %s and records nothing", async (_name, [x, y], flag, [toX, toY]) => {
		harness = await selectOnEdit();
		const initial = structuredClone(harness.player.clipConfiguration);
		const entries = harness.history();

		harness.touch(x, y);
		harness.drag(toX, toY);
		expect((harness.handles as unknown as Record<string, unknown>)[flag]).toBeTruthy();
		expect(harness.player.clipConfiguration).not.toEqual(initial);

		harness.cancel({ pointerType: "touch", pointerId: 1 });
		harness.lift(toX, toY);

		expect(harness.player.clipConfiguration).toEqual(initial);
		expect(harness.history()).toBe(entries);
	});

	it.each(["mouse", "pen"])("leaves a %s drag running when a palm touch is cancelled, and commits it on its own lift", async pointerType => {
		harness = await selectOnEdit();
		const initial = structuredClone(harness.player.clipConfiguration);
		const entries = harness.history();
		const drawing = { pointerType, pointerId: 1 };

		harness.press(200, 150, drawing);
		harness.drag(300, 250, drawing);
		const moved = structuredClone(harness.player.clipConfiguration);
		harness.cancel({ pointerType: "touch", pointerId: 2 });

		expect(harness.player.clipConfiguration).toEqual(moved);
		harness.drag(320, 260, drawing);
		harness.lift(320, 260, drawing);
		expect(harness.player.clipConfiguration.offset).not.toEqual(initial.offset);
		expect(harness.history()).toBe(entries + 1);
	});

	it.each(["touch", "pen"])(
		"drops the move a %s double tap's second press starts when the sheet it opens refits the stage, so a 1 px wobble records nothing",
		async pointerType => {
			harness = await selectOnEdit();
			const internal = harness.edit.getInternalEvents();
			const initial = structuredClone(harness.player.clipConfiguration);
			const entries = harness.history();
			const pointer = { pointerType };
			// A landscape phone docks the sheet beside the stage, which narrows and refits it mid-press, so the same finger maps to a new point
			let refit = 0;
			internal.on(InternalEvent.CanvasClipDoubleClicked, () => {
				refit = 120;
				internal.emit(InternalEvent.CanvasRefitted);
			});

			harness.press(200, 150, pointer);
			harness.lift(200, 150, pointer);
			harness.press(200, 150, pointer);
			harness.drag(201 + refit, 150, pointer);
			harness.lift(201 + refit, 150, pointer);

			expect(refit).toBe(120);
			expect(harness.player.clipConfiguration).toEqual(initial);
			expect(harness.history()).toBe(entries);
		}
	);

	it("clicks, double-clicks and drags with a mouse as it always has, as nothing refits under one", async () => {
		harness = await selectOnEdit();
		const internal = harness.edit.getInternalEvents();
		const initial = structuredClone(harness.player.clipConfiguration);
		const entries = harness.history();
		const mouse = { pointerType: "mouse" };
		const heard: string[] = [];
		internal.on(InternalEvent.CanvasClipClicked, () => heard.push("click"));
		internal.on(InternalEvent.CanvasClipDoubleClicked, () => heard.push("double"));

		harness.press(200, 150, mouse);
		harness.lift(200, 150, mouse);
		expect(harness.history()).toBe(entries);

		harness.press(200, 150, mouse);
		harness.drag(260, 190, mouse);
		harness.lift(260, 190, mouse);

		expect(heard).toEqual(["click", "double", "click"]);
		expect(harness.player.clipConfiguration.offset).not.toEqual(initial.offset);
		expect(harness.history()).toBe(entries + 1);
	});

	it("hears no cancel once disposed", async () => {
		harness = await selectOnEdit();
		const { edit, handles } = harness;
		harness.touch(200, 150);
		harness.drag(300, 250);
		const moved = structuredClone(harness.player.clipConfiguration);

		handles.dispose();
		harness.dispose = (): void => edit.dispose();
		harness.cancel();

		expect(harness.player.clipConfiguration).toEqual(moved);
	});
});
