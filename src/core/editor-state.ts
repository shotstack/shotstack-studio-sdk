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
	/**
	 * The selected clip's tool in the docked properties panel: `heldTool`, or else `picked.tool`, while the clip's row has it, otherwise the
	 * row's default. Its id in `properties.tools`, as `clip-toolbars:style` or `generation:prompt`. Null where no panel docks, with no clip selected, and
	 * under `UIController.minimal`, which has no properties panel. A plugin that draws the tools itself says which with `showing`.
	 */
	readonly tool: string | null;
	/**
	 * The selected clip's mode, on every tier, whether or not the desktop bar shows: `picked.mode` while the clip offers it, otherwise its first.
	 * `asset`, `clip`, `generate` or a plugin mode's id. Null with no clip selected, and without the `clip-toolbars` plugin,
	 * unless a plugin that draws the modes itself says which with `showing`.
	 */
	readonly mode: string | null;
	/** The mode and tool the user picked last. They outlast a clip that can't show them, so the next clip that can opens on them. */
	readonly picked: { readonly mode: string; readonly tool: string | null };
	/** A tool picked for the selection alone, shown over `picked.tool`. Selecting a clip, the same one included, or clearing the selection ends it. */
	readonly heldTool: string | null;
	/** The plugin canvas tool in use, as `name:id`. Null is the select tool. */
	readonly canvasTool: string | null;
	/** The clip `clip.focus` highlights without selecting it, until `clip.blur`, a load or the clip's deletion */
	readonly focusedClip: string | null;
	/** `properties` while the properties panel is open, or the open plugin panel's id, as `name:id`. A plugin that draws the properties panel itself says so with `showing`. */
	readonly panel: string | null;
	/** The canvas's layout tier, null without a canvas. */
	readonly tier: LayoutTier | null;
	/** The screen's, landscape without a canvas. While a field has focus it changes only with the width, so a keyboard doesn't turn it. */
	readonly orientation: "portrait" | "landscape";
	/** Where the timeline shows its touch action bar: in the transport's row, in a row of its own under the tracks, or nowhere. `hidden` without a timeline of ours. */
	readonly actionBar: "toolbar" | "bottom" | "hidden";
	/** Whether the timeline is too short for its header row, which it hides. False without a timeline of ours. */
	readonly folded: boolean;
	/** Whether a folded timeline is lending its tracks height, as its Tracks button does. */
	readonly tracksOpen: boolean;
	/** The clip whose mask target the user is choosing on the timeline, from `timeline.pickMask` until the pick ends. */
	readonly maskPick: string | null;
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
		tool: null,
		mode: null,
		picked: Object.freeze({ mode: "asset", tool: null }),
		heldTool: null,
		canvasTool: null,
		focusedClip: null,
		panel: null,
		tier: null,
		orientation: "landscape",
		actionBar: "hidden",
		folded: false,
		tracksOpen: false,
		maskPick: null,
		snapping: true
	});
	private readonly listeners = new Set<(state: EditorState) => void>();

	get(): EditorState {
		return this.state;
	}

	set(patch: Partial<EditorState>): void {
		const next = { ...this.state, ...patch };
		if (same(this.state, next)) return;
		this.state = Object.freeze({ ...next, selection: Object.freeze([...next.selection]), picked: Object.freeze({ ...next.picked }) });
		this.listeners.forEach(listener => listener(this.state));
	}

	on(listener: (state: EditorState) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}
