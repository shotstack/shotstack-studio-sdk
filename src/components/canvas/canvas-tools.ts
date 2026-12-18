import type { Edit } from "@core/edit-session";
import type { EditorState } from "@core/editor-state";
import { InternalEvent } from "@core/events/edit-events";
import { SELECTION_CONSTANTS } from "@core/interaction/selection-overlay";
import type { PluginCanvasTool } from "@core/plugins";
import type { Application, Container } from "pixi.js";

interface Press {
	readonly tool: Required<PluginCanvasTool>;
	readonly down: PointerEvent;
	// A touch waits to move past a tap's slop, so a second finger can still start a pinch
	reached: boolean;
}

/** Hands the canvas's presses to the plugin tool in use, and keeps them from everything on the stage */
export class CanvasTools {
	private press: Press | null = null;
	private inUse: string | null = null;
	private readonly stopState: () => void;

	constructor(
		private readonly edit: Edit,
		private readonly app: Application,
		private readonly viewport: Container
	) {
		app.canvas.addEventListener("pointerdown", this.onDown);
		document.addEventListener("pointermove", this.onMove);
		document.addEventListener("pointerup", this.onUp);
		document.addEventListener("pointercancel", this.onCancel);
		edit.getInternalEvents().on(InternalEvent.CanvasGestureStarted, this.cancel);
		this.stopState = edit.editorState.on(this.sync);
		this.sync(edit.editorState.get());
	}

	dispose(): void {
		this.app.canvas.removeEventListener("pointerdown", this.onDown);
		document.removeEventListener("pointermove", this.onMove);
		document.removeEventListener("pointerup", this.onUp);
		document.removeEventListener("pointercancel", this.onCancel);
		this.edit.getInternalEvents().off(InternalEvent.CanvasGestureStarted, this.cancel);
		this.stopState();
	}

	private sync = ({ canvasTool }: EditorState): void => {
		if (canvasTool === this.inUse) return;
		this.inUse = canvasTool;
		this.app.stage.eventMode = canvasTool === null ? "static" : "none";
		this.cancel();
	};

	private onDown = (event: PointerEvent): void => {
		if (this.inUse === null || this.press || event.button !== 0) return;
		const tool = this.edit.canvasTools.items().find(({ id }) => id === this.inUse);
		if (!tool) return;
		this.press = { tool, down: event, reached: event.pointerType !== "touch" };
		if (this.press.reached) tool.down(this.at(event), event);
	};

	private onMove = (event: PointerEvent): void => {
		const { press } = this;
		if (press?.down.pointerId !== event.pointerId) return;
		if (!press.reached) {
			if (Math.hypot(event.clientX - press.down.clientX, event.clientY - press.down.clientY) <= SELECTION_CONSTANTS.TOUCH_SLOP) return;
			press.reached = true;
			press.tool.down(this.at(press.down), press.down);
		}
		press.tool.move(this.at(event), event);
	};

	private onUp = (event: PointerEvent): void => {
		const { press } = this;
		if (press?.down.pointerId !== event.pointerId) return;
		this.press = null;
		if (!press.reached) press.tool.down(this.at(press.down), press.down);
		press.tool.up(this.at(event), event);
	};

	private onCancel = (event: PointerEvent): void => {
		if (this.press?.down.pointerId === event.pointerId) this.cancel();
	};

	private cancel = (): void => {
		const { press } = this;
		this.press = null;
		if (press?.reached) press.tool.cancel();
	};

	private at({ clientX, clientY }: PointerEvent): { x: number; y: number } {
		const global = { x: 0, y: 0 };
		this.app.renderer.events.mapPositionToPoint(global, clientX, clientY);
		const { x, y } = this.viewport.toLocal(global);
		return { x, y };
	}
}
