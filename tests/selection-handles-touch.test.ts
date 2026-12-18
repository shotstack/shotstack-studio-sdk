/**
 * @jest-environment jsdom
 */

import type { Edit } from "@core/edit-session";
import { EditorStateStore } from "@core/editor-state";
import { InternalEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { SelectionHandles } from "@core/ui/selection-handles";
import * as pixi from "pixi.js";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

// jsdom has no structuredClone, which the drag code uses.
if (typeof structuredClone === "undefined") {
	global.structuredClone = (value: unknown) => JSON.parse(JSON.stringify(value));
}

describe("SelectionHandles hit zones", () => {
	let handles: SelectionHandles;
	let state: Record<string, unknown>;
	let stage: pixi.Container;
	let dismissed: jest.Mock;
	let clicked: jest.Mock;

	// A clip at the origin with a player scale of 1, so a screen px is a local px times the zoom.
	const select = (width: number, height: number, zoom = 1, { active = true, exporting = false } = {}): void => {
		const internal = new EventEmitter();
		dismissed = jest.fn();
		clicked = jest.fn();
		internal.on(InternalEvent.CanvasBackgroundClicked, dismissed);
		internal.on(InternalEvent.CanvasClipClicked, clicked);
		const edit = {
			events: new EventEmitter(),
			getInternalEvents: () => internal,
			getCanvasZoom: () => zoom,
			getViewportContainer: () => ({}),
			getSelectedClipInfo: () => null,
			isInExportMode: () => exporting,
			editorState: new EditorStateStore()
		} as unknown as Edit;

		handles = new SelectionHandles(edit);
		stage = new pixi.Container();
		handles.mount(new pixi.Container(), { stage, canvas: new EventTarget() } as unknown as pixi.Application);
		state = handles as unknown as Record<string, unknown>;
		state["selectedPlayer"] = {
			clipConfiguration: { id: "clip-1", offset: { x: 0, y: 0 }, width, height, transform: { rotate: { angle: 0 } } },
			getContainer: () => ({ position: { x: 0, y: 0 } }),
			getContentContainer: () => ({ destroyed: false, getBounds: () => ({ x: 0, y: 0, width, height }) }),
			getSize: () => ({ width, height }),
			getScale: () => 1,
			getRotation: () => 0,
			isActive: () => active,
			supportsEdgeResize: () => true
		};
		state["selectedClipId"] = "clip-1";
		handles.draw();
	};

	// The stage as target is the strict case: Pixi calls its capture listeners, then its own, even after stopPropagation.
	const press = (pointerType: string, x: number, y: number): { propagationStopped: boolean } => {
		const event = {
			pointerType,
			button: 0,
			globalX: x,
			globalY: y,
			target: stage,
			propagationStopped: false,
			stopPropagation() {
				this.propagationStopped = true;
			},
			getLocalPosition: () => ({ x, y })
		};
		stage.emit("pointerdowncapture", event as unknown as pixi.FederatedPointerEvent);
		stage.emit("pointerdown", event as unknown as pixi.FederatedPointerEvent);
		return event;
	};

	const outcome = (): string => {
		if (state["scaleDirection"]) return `corner ${state["scaleDirection"]}`;
		if (state["edgeDragDirection"]) return `edge ${state["edgeDragDirection"]}`;
		if (state["isRotating"]) return "rotate";
		if (state["isDragging"]) return "move";
		return "none";
	};

	afterEach(() => handles.dispose());

	describe("for a touch", () => {
		it("catches a corner 20 px out, claims it before the background, and keeps the selection", () => {
			select(400, 300);
			const event = press("touch", -14.15, -14.15);

			expect(outcome()).toBe("corner topLeft");
			expect(event.propagationStopped).toBe(true);
			expect(dismissed).not.toHaveBeenCalled();
		});

		it("catches an edge 20 px inside it", () => {
			select(400, 300);
			press("touch", 20, 150);

			expect(outcome()).toBe("edge left");
		});

		it("starts a rotation in the band outside a corner, beyond the corner's own zone", () => {
			select(400, 300);
			press("touch", 424, 324);

			expect(outcome()).toBe("rotate");
			expect(dismissed).not.toHaveBeenCalled();
		});

		it.each([
			["off screen", { active: false }],
			["being exported", { exporting: true }]
		])("leaves a touch to whatever is under it when the selected clip is %s", (_why, clip) => {
			select(400, 300, 1, clip);
			const event = { pointerType: "touch", propagationStopped: false, stopPropagation: jest.fn(), getLocalPosition: () => ({ x: 200, y: 150 }) };

			stage.emit("pointerdowncapture", event as unknown as pixi.FederatedPointerEvent);

			expect(event.stopPropagation).not.toHaveBeenCalled();
			expect(outcome()).toBe("none");
		});

		// 3 px outside the left edge pill, 8 px from its top end, where the rotation band also reaches on a small clip.
		it.each([60, 80, 100])("resizes from just outside a %s px clip's edge pill", side => {
			select(side, side);
			press("touch", -3, side / 2 - 8);

			expect(outcome()).toBe("edge left");
		});

		it.each([60, 80, 100])("still rotates from beyond a %s px clip's corner", side => {
			select(side, side);
			press("touch", -20, -20);

			expect(outcome()).toBe("rotate");
		});

		it("moves the clip from its body with a single click", () => {
			select(400, 300);
			press("touch", 200, 150);

			expect(outcome()).toBe("move");
			expect(clicked).toHaveBeenCalledTimes(1);
		});

		it.each([
			["the centre", 30, 30, "move"],
			["20.5 px from a corner", 14.5, 14.5, "corner topLeft"],
			["21.5 px from a corner", 15.2, 15.2, "move"],
			["21.5 px inside an edge", 21.5, 30, "move"],
			["20.5 px inside an edge", 20.5, 30, "edge left"]
		])("keeps the middle of a 60 × 60 px clip draggable: %s", (_where, x, y, expected) => {
			select(60, 60);
			press("touch", x, y);

			expect(outcome()).toBe(expected);
		});

		it("moves a 20 × 20 px clip from its middle, where the desktop edge zone would reach", () => {
			select(20, 20);
			press("touch", 7.5, 10);

			expect(outcome()).toBe("move");
		});

		it.each([
			["20 px out from a corner", -7.07, -7.07, "corner topLeft"],
			["24 px out from a corner", -8.5, -8.5, "rotate"],
			["50 px out from a corner", -17.68, -17.68, "none"],
			["20 px inside an edge", 10, 150, "edge left"],
			["24 px inside an edge", 12, 150, "move"]
		])("sizes its zones in screen px at a zoom of 2: %s", (_where, x, y, expected) => {
			select(400, 300, 2);
			press("touch", x, y);

			expect(outcome()).toBe(expected);
		});
	});

	describe.each(["mouse", "pen"])("for a %s", pointerType => {
		it.each([
			["20 px out from a corner", -14.15, -14.15, "none"],
			["20 px inside an edge", 20, 150, "move"],
			["inside the 4 px corner handle", 3.9, 3.9, "corner topLeft"],
			["just past the corner handle", 4.1, 4.1, "move"],
			["inside the 8 px edge zone", 7.9, 150, "edge left"],
			["just past the edge zone", 8.1, 150, "move"],
			["inside the 15 px rotation band", -13, -13, "rotate"],
			["just past the rotation band", -13.5, -13.5, "none"]
		])("keeps the desktop zones: %s", (_where, x, y, expected) => {
			select(400, 300);
			const event = press(pointerType, x, y);

			expect(outcome()).toBe(expected);
			expect(event.propagationStopped).toBe(false);
		});
	});
});
