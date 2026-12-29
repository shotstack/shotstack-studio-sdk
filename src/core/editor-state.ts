import { same } from "./transactions";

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
	/** The plugin canvas tool in use, as `name:id`. Null is the select tool. */
	readonly canvasTool: string | null;
	/** The clip `clip.focus` highlights without selecting it, until `clip.blur`, a load or the clip's deletion */
	readonly focusedClip: string | null;
	/** Whether a clip moved or trimmed on the timeline snaps to the playhead and to other clips' edges, true until `timeline.snap` turns it off. The canvas has guides of its own. */
	readonly snapping: boolean;
}

/** @internal */
export class EditorStateStore {
	private state: EditorState = Object.freeze({
		selection: Object.freeze([]),
		playhead: 0,
		canvasZoom: 1,
		timelineZoom: 50,
		canvasTool: null,
		focusedClip: null,
		snapping: true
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
