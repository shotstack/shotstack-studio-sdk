import { same } from "./transactions";
import type { LayoutTier } from "./ui/layout-tier";

/** What the user sees and picks. None of it enters the edit or its history. */
export interface EditorState {
	/** Clip ids, the clip selected last at the end. */
	readonly selection: readonly string[];
	/** In seconds. */
	readonly playhead: number;
	/** 1 draws one output pixel per CSS pixel. */
	readonly canvasZoom: number;
	/** Pixels per second. */
	readonly timelineZoom: number;
	/** The properties panel's tool: ours by name, a plugin's as `name:id`. */
	readonly tool: string | null;
	/** The plugin canvas tool in use, as `name:id`. Null is the select tool. */
	readonly canvasTool: string | null;
	/** `properties` while the properties panel is open, or the open plugin panel's id, as `name:id`. */
	readonly panel: string | null;
	/** The canvas's layout tier, null without a canvas. */
	readonly tier: LayoutTier | null;
}

/** @internal */
export class EditorStateStore {
	private state: EditorState = Object.freeze({
		selection: Object.freeze([]),
		playhead: 0,
		canvasZoom: 1,
		timelineZoom: 50,
		tool: null,
		canvasTool: null,
		panel: null,
		tier: null
	});
	private readonly listeners = new Set<(state: EditorState) => void>();

	get(): EditorState {
		return this.state;
	}

	set(patch: Partial<EditorState>): void {
		const next = { ...this.state, ...patch };
		if (same(this.state, next)) return;
		this.state = Object.freeze({ ...next, selection: Object.freeze([...next.selection]) });
		this.listeners.forEach(listener => listener(this.state));
	}

	on(listener: (state: EditorState) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}
