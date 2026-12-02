/**
 * @jest-environment node
 */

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
