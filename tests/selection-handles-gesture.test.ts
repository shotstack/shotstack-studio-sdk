/**
 * @jest-environment jsdom
 */

import type { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { SelectionHandles } from "@core/ui/selection-handles";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// jsdom has no structuredClone, which the drag code uses.
if (typeof structuredClone === "undefined") {
	global.structuredClone = (value: unknown) => JSON.parse(JSON.stringify(value));
}

const initial = { id: "clip-1", offset: { x: 0.1, y: 0.2 }, width: 400, height: 300, transform: { rotate: { angle: 10 } } };
const resized = { width: 500, height: 350, offset: { x: 0.3, y: 0.4 } };

// Each interaction, the flag that marks it, and what it writes to the document as it moves.
const INTERACTIONS: Array<[string, Record<string, unknown>, Record<string, unknown>, string[]]> = [
	["a drag", { isDragging: true }, { offset: { x: 0.4, y: 0.5 } }, ["offset"]],
	["a corner resize", { scaleDirection: "bottomRight" }, resized, ["width", "height", "offset"]],
	["an edge resize", { edgeDragDirection: "left" }, resized, ["width", "height", "offset"]],
	["a rotation", { isRotating: true }, { transform: { rotate: { angle: 30 } } }, ["transform"]]
];

describe("SelectionHandles when a second pointer lands", () => {
	let internal: EventEmitter;
	let edit: { [name: string]: jest.Mock };
	let handles: SelectionHandles;
	let state: Record<string, unknown>;
	let disposed = false;

	beforeEach(() => {
		disposed = false;
		internal = new EventEmitter();
		edit = {
			updateClipInDocument: jest.fn(),
			resolveClip: jest.fn(),
			commitClipUpdate: jest.fn(),
			clearAlignmentGuides: jest.fn()
		};
		const editStub = { ...edit, events: new EventEmitter(), getInternalEvents: () => internal } as unknown as Edit;
		handles = new SelectionHandles(editStub);
		state = handles as unknown as Record<string, unknown>;
		state["selectedPlayer"] = { clipConfiguration: initial, notifyDimensionsChanged: jest.fn() };
		state["selectedClipId"] = "clip-1";
		state["initialClipConfiguration"] = structuredClone(initial);
	});

	afterEach(() => {
		if (!disposed) handles.dispose();
	});

	const release = (): void => (state["onPointerUp"] as () => void)();
	const cancel = (): void => internal.emit(InternalEvent.CanvasGestureStarted, { claim: () => {} });

	it("commits a drag when the pointer lifts, if nothing interrupts it", () => {
		Object.assign(state, { isDragging: true, finalDragState: { offset: { x: 0.4, y: 0.5 } } });

		release();

		expect(edit["commitClipUpdate"]).toHaveBeenCalledTimes(1);
	});

	it.each(INTERACTIONS)("puts back only what %s moved, and leaves no edit behind", (_name, flag, moved, keys) => {
		Object.assign(state, flag, { finalDragState: moved });

		cancel();

		expect(edit["updateClipInDocument"]).toHaveBeenCalledTimes(1);
		const [clipId, restored] = edit["updateClipInDocument"].mock.calls[0];
		expect(clipId).toBe("clip-1");
		expect(Object.keys(restored).sort()).toEqual([...keys].sort());
		keys.forEach(key => expect(restored[key]).toEqual(initial[key as keyof typeof initial]));
		expect(edit["resolveClip"]).toHaveBeenCalledWith("clip-1");
		Object.keys(flag).forEach(name => expect([false, null]).toContain(state[name]));

		release();

		expect(edit["commitClipUpdate"]).not.toHaveBeenCalled();
		expect(edit["clearAlignmentGuides"]).toHaveBeenCalled();
	});

	it.each(INTERACTIONS)("leaves the document alone when the second pointer lands before %s has moved", (_name, flag) => {
		Object.assign(state, flag, { finalDragState: null });

		cancel();
		release();

		expect(edit["updateClipInDocument"]).not.toHaveBeenCalled();
		expect(edit["resolveClip"]).not.toHaveBeenCalled();
		expect(edit["commitClipUpdate"]).not.toHaveBeenCalled();
		Object.keys(flag).forEach(name => expect([false, null]).toContain(state[name]));
	});

	it("does nothing when no drag is in progress", () => {
		state["finalDragState"] = { offset: { x: 0.4, y: 0.5 } };

		cancel();

		expect(edit["updateClipInDocument"]).not.toHaveBeenCalled();
		expect(edit["resolveClip"]).not.toHaveBeenCalled();
	});

	it("stops listening when disposed", () => {
		handles.dispose();
		disposed = true;
		Object.assign(state, { isDragging: true, finalDragState: { offset: { x: 0.4, y: 0.5 } } });

		cancel();

		expect(edit["updateClipInDocument"]).not.toHaveBeenCalled();
	});
});
