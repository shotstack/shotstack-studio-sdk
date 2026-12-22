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
				const frame = { stage: { left: 0, top: 0, right: 443, bottom: 375 } };
				jest.spyOn(harness.edit, "getCanvas").mockReturnValue({ getFrame: () => frame, clearAlignmentGuides: () => {} } as never);
				internal.emit(InternalEvent.CanvasFrameChanged);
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

describe("SelectionHandles while a touch settles", () => {
	let harness: Awaited<ReturnType<typeof selectOnEdit>>;

	afterEach(() => harness.dispose());

	// Where the finger lands in the clip's own pixels for each gesture a touch can start.
	describe.each([
		["a move", 200, 150],
		["a corner resize", 2, 2],
		["an edge resize", 2, 150],
		["a rotation", -24, -24]
	])("%s", (_name, x, y) => {
		it.each([1, 8])("records nothing, and leaves fit alone, for a touch that wobbles %d px", async by => {
			harness = await selectOnEdit();
			const initial = structuredClone(harness.player.clipConfiguration);
			const entries = harness.history();

			harness.touch(x, y);
			harness.drag(x + by, y);
			harness.lift(x + by, y);

			expect(harness.player.clipConfiguration).toEqual(initial);
			expect(harness.history()).toBe(entries);
		});
	});

	it("moves the clip with the finger from the press once the touch leaves 8 px, back inside it too, as a pen does", async () => {
		const move = async (pointerType: string) => {
			harness = await selectOnEdit();
			const entries = harness.history();
			harness.press(200, 150, { pointerType });
			harness.drag(204, 150, { pointerType });
			harness.drag(220, 150, { pointerType });
			harness.drag(203, 150, { pointerType });
			harness.lift(203, 150, { pointerType });
			expect(harness.history()).toBe(entries + 1);
			const { offset } = harness.player.clipConfiguration;
			harness.dispose();
			return offset;
		};

		const pen = await move("pen");
		const touch = await move("touch");
		harness = await selectOnEdit();

		expect(touch).toEqual(pen);
		expect(touch).not.toEqual(harness.player.clipConfiguration.offset);
	});

	it.each(["mouse", "pen"])("still moves and records a %s's 1 px wobble, as before, even after a touch tap there", async pointerType => {
		harness = await selectOnEdit();
		const initial = structuredClone(harness.player.clipConfiguration);
		const entries = harness.history();

		harness.touch(200, 150);
		harness.lift(200, 150);
		harness.press(200, 150, { pointerType });
		harness.drag(201, 150, { pointerType });
		harness.lift(201, 150, { pointerType });

		expect(harness.player.clipConfiguration.offset).not.toEqual(initial.offset);
		expect(harness.history()).toBe(entries + 1);
	});

	// On a small clip the handles' touch zones are most of it, so a double tap there has to count.
	it.each([
		["a corner", 2, 2, 1],
		["an edge", 2, 150, 1],
		["the rotation band, which lies off the clip", -24, -24, 0]
	])("opens properties for a still double tap on %s %d time(s), changing and recording nothing", async (_name, x, y, times) => {
		harness = await selectOnEdit();
		let opened = 0;
		harness.edit.getInternalEvents().on(InternalEvent.CanvasClipDoubleClicked, () => {
			opened += 1;
		});
		const initial = structuredClone(harness.player.clipConfiguration);
		const entries = harness.history();

		harness.touch(x, y);
		harness.lift(x, y);
		harness.touch(x, y);
		harness.lift(x, y);

		expect(opened).toBe(times);
		expect(harness.player.clipConfiguration).toEqual(initial);
		expect(harness.history()).toBe(entries);
	});

	it("still resizes from a corner a touch drags 20 px", async () => {
		harness = await selectOnEdit();
		const { width } = harness.player.clipConfiguration;
		const entries = harness.history();

		harness.touch(2, 2);
		harness.drag(22, 22);
		harness.lift(22, 22);

		expect(harness.player.clipConfiguration.width).not.toBe(width);
		expect(harness.history()).toBe(entries + 1);
	});
});
