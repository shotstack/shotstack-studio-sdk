/**
 * @jest-environment node
 */

import { InternalEvent } from "@core/events/edit-events";

import selectOnEdit from "./helpers/selection-handles-edit";

// Where the finger lands in the clip's own pixels, the flag that marks the interaction it starts, and where the finger then moves.
const INTERACTIONS: Array<[string, [number, number], string, [number, number]]> = [
	["a drag", [200, 150], "isDragging", [300, 250]],
	["a corner resize", [2, 2], "scaleDirection", [40, 40]],
	["an edge resize", [2, 150], "edgeDragDirection", [40, 150]],
	["a rotation", [-24, -24], "isRotating", [60, -60]]
];

let harness: Awaited<ReturnType<typeof selectOnEdit>>;

afterEach(() => harness.dispose());

const flag = (name: string): unknown => (harness.handles as unknown as Record<string, unknown>)[name];
const secondFinger = (): void => harness.edit.getInternalEvents().emit(InternalEvent.CanvasGestureStarted, { claim: ask => ask() });

describe("SelectionHandles when a second pointer lands", () => {
	it("commits a drag when the pointer lifts, if nothing interrupts it, as one undo", async () => {
		harness = await selectOnEdit();
		const before = harness.edit.getEdit();
		const entries = harness.history();

		harness.touch(200, 150);
		harness.drag(300, 250);
		harness.lift(300, 250);

		expect(harness.edit.getEdit()).not.toEqual(before);
		expect(harness.history()).toBe(entries + 1);
		await harness.edit.undo();
		expect(harness.edit.getEdit()).toEqual(before);
	});

	it.each(INTERACTIONS)("puts back what %s moved, and leaves no edit behind", async (_name, [x, y], name, [toX, toY]) => {
		harness = await selectOnEdit();
		const before = harness.edit.getEdit();
		const shown = structuredClone(harness.player.clipConfiguration);
		const entries = harness.history();
		const clearGuides = jest.spyOn(harness.context.unstable_guides, "clear");

		harness.touch(x, y);
		harness.drag(toX, toY);
		expect(harness.edit.getEdit()).not.toEqual(before);

		secondFinger();

		expect(harness.edit.getEdit()).toEqual(before);
		expect(harness.player.clipConfiguration).toEqual(shown);
		expect([false, null]).toContain(flag(name));

		harness.lift(toX, toY);

		expect(harness.history()).toBe(entries);
		expect(clearGuides).toHaveBeenCalled();
	});

	it.each(INTERACTIONS)("leaves the document alone when the second pointer lands before %s has moved", async (_name, [x, y], name) => {
		harness = await selectOnEdit();
		const before = harness.edit.getEdit();
		const entries = harness.history();

		harness.touch(x, y);
		expect(flag(name)).toBeTruthy();
		secondFinger();
		harness.lift(x, y);

		expect(harness.edit.getEdit()).toEqual(before);
		expect(harness.history()).toBe(entries);
		expect([false, null]).toContain(flag(name));
	});

	it("does nothing when no drag is in progress", async () => {
		harness = await selectOnEdit();
		const pen = { pointerType: "pen" };
		harness.press(200, 150, pen);
		harness.drag(300, 250, pen);
		harness.lift(300, 250, pen);
		const after = harness.edit.getEdit();
		const entries = harness.history();

		secondFinger();

		expect(harness.edit.getEdit()).toEqual(after);
		expect(harness.history()).toBe(entries);
	});

	it("stops listening when disposed, keeping a drag in progress as one history entry", async () => {
		harness = await selectOnEdit();
		const { edit, handles } = harness;
		const entries = harness.history();
		harness.touch(200, 150);
		harness.drag(300, 250);
		const moved = edit.getEdit();

		handles.dispose();
		harness.dispose = (): void => edit.dispose();
		secondFinger();

		expect(edit.getEdit()).toEqual(moved);
		expect(harness.history()).toBe(entries + 1);
	});
});

describe("SelectionHandles settling a gesture", () => {
	it("lets a plugin refuse a drag as it settles, snapping the clip back with no history", async () => {
		harness = await selectOnEdit();
		harness.edit.use({
			name: "lock",
			setup: context => context.unstable_onTransaction({ veto: change => (change.phase === "commit" ? "locked" : undefined) })
		});
		const before = harness.edit.getEdit();
		const entries = harness.history();

		harness.touch(200, 150);
		harness.drag(300, 250);
		expect(harness.edit.getEdit()).not.toEqual(before);
		harness.lift(300, 250);
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});

		expect(harness.edit.getEdit()).toEqual(before);
		expect(harness.history()).toBe(entries);
	});

	it("puts back a drag, with no history, when the selection clears mid-drag", async () => {
		harness = await selectOnEdit();
		const before = harness.edit.getEdit();
		const entries = harness.history();

		harness.touch(200, 150);
		harness.drag(300, 250);
		harness.edit.clearSelection();
		harness.lift(300, 250);

		expect(harness.edit.getEdit()).toEqual(before);
		expect(harness.history()).toBe(entries);
	});

	it("leaves a clip with no size as it was after a still press on a corner", async () => {
		harness = await selectOnEdit({ width: undefined, height: undefined });
		const before = harness.edit.getEdit();
		const entries = harness.history();

		harness.touch(0, 0);
		expect(flag("scaleDirection")).toBe("topLeft");
		harness.lift(0, 0);

		expect(harness.edit.getEdit()).toEqual(before);
		expect(harness.history()).toBe(entries);
	});
});
