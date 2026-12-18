import { same } from "./transactions";

/** What the user sees and picks. None of it enters the edit or its history. */
export interface EditorState {
	/** Clip ids, the clip selected last at the end. */
	readonly selection: readonly string[];
	/** In seconds. */
	readonly playhead: number;
}

/** @internal */
export class EditorStateStore {
	private state: EditorState = Object.freeze({ selection: Object.freeze([]), playhead: 0 });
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
