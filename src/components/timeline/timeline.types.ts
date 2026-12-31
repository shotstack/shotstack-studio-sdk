import type { PluginTrackRows, TrackHeight } from "@core/plugins";
import type { Seconds } from "@core/timing/types";
import type { ResolvedClip } from "@schemas";

/** Visual state for clips */
export type ClipVisualState = "normal" | "selected" | "dragging" | "resizing";

/** Internal state for a clip */
export interface ClipState {
	/** Unique identifier for keyed updates */
	id: string;
	/** Track index */
	trackIndex: number;
	/** Clip index within track */
	clipIndex: number;
	/** Resolved clip configuration */
	config: ResolvedClip;
	/** Visual state */
	visualState: ClipVisualState;
	/** Whether this clip has visual focus */
	isFocused: boolean;
	/** Original timing intent before resolution */
	timingIntent: {
		start: "auto" | number;
		length: "auto" | "end" | number;
	};
}

/** Internal state for a track */
export interface TrackState {
	/** Track index */
	index: number;
	/** Clips in this track */
	clips: ClipState[];
	/** Primary asset type (from first clip, determines track height) */
	primaryAssetType: string;
}

/** Viewport state */
export interface ViewportState {
	/** Horizontal scroll position in pixels */
	scrollX: number;
	/** Vertical scroll position in pixels */
	scrollY: number;
	/** Zoom level (pixels per second) */
	pixelsPerSecond: number;
	/** Distance (px) from the scroller's left edge to time 0 */
	origin: number;
	/** Width of the column plugins head the tracks in. It covers the scroller's left edge, over what scrolls under it. */
	header: number;
	/** The playhead holds the origin and the content scrolls under it, so scrollLeft is the playback time */
	stationary: boolean;
	/** Viewport width */
	width: number;
	/** Viewport height */
	height: number;
}

/** Playback state */
export interface PlaybackState {
	/** Current playback time in seconds */
	time: Seconds;
	/** Whether playback is active */
	isPlaying: boolean;
	/** Total timeline duration in seconds */
	duration: Seconds;
}

/** Clip info for interactions */
export interface ClipInfo {
	trackIndex: number;
	clipIndex: number;
	config: ResolvedClip;
}

/** Custom clip renderer interface */
export interface ClipRenderer {
	/** Render custom content inside clip element */
	render(clip: ResolvedClip, element: HTMLElement): void;
	/** Optional cleanup when clip is removed */
	dispose?(element: HTMLElement): void;
	hideLabel?: boolean;
}

export interface InteractionQuery {
	isDragging(trackIndex: number, clipIndex: number): boolean;
	isResizing(trackIndex: number, clipIndex: number): boolean;
}

/** Default timeline settings */
export const DEFAULT_PIXELS_PER_SECOND = 50;

/** Horizontal padding (px) at the start and end of the timeline content area */
export const TIMELINE_PADDING = 16;

/** Track heights by asset type */
export const TRACK_HEIGHTS: Record<string, number> = {
	video: 72,
	image: 72,
	audio: 48,
	text: 36,
	"rich-text": 36,
	shape: 36,
	caption: 36,
	html: 48,
	luma: 72,
	svg: 72,
	default: 48
};

/** Track heights by asset type on touch layouts */
export const TOUCH_TRACK_HEIGHTS: Record<string, number> = {
	video: 72,
	image: 72,
	luma: 72,
	svg: 72,
	audio: 56,
	html: 56,
	text: 52,
	"rich-text": 52,
	shape: 52,
	caption: 52,
	default: 56
};

/** Track height constraints for per-track resize */
export const MIN_TRACK_HEIGHT = 20;
export const MAX_TRACK_HEIGHT = 200;

/** Smallest row on touch layouts, so a clip (row minus 8) keeps a 44px target */
export const TOUCH_MIN_TRACK_HEIGHT = 52;

export function limitTrackHeight(height: number, touch: boolean): number {
	return Math.max(touch ? TOUCH_MIN_TRACK_HEIGHT : MIN_TRACK_HEIGHT, Math.min(MAX_TRACK_HEIGHT, height));
}

export type TrackHeights = Partial<Record<string, TrackHeight>>;

/** The rows plugins set, a later one's over an earlier one's. A value no row can use leaves the earlier one. */
export const mergeTrackRows = (rows: readonly PluginTrackRows[]): Required<PluginTrackRows> => ({
	heights: Object.fromEntries(
		rows.flatMap(({ heights = {} }) => Object.entries(heights).filter(([, height]) => typeof height === "function" || Number.isFinite(height)))
	),
	align: rows.findLast(({ align }) => align === "start" || align === "center")?.align ?? "start",
	resizable: rows.findLast(({ resizable }) => typeof resizable === "boolean")?.resizable ?? true
});

/** Get track height for an asset type, with plugins' heights over ours */
export function getTrackHeight(
	assetType: string,
	touch = false,
	laid: TrackHeights = {},
	track: Pick<TrackState, "index" | "clips"> = { index: 0, clips: [] }
): number {
	const ours = touch ? TOUCH_TRACK_HEIGHTS : TRACK_HEIGHTS;
	const given = (type: string): number | undefined => {
		const height = laid[type];
		const made = typeof height === "function" ? height({ index: track.index, clips: track.clips.map(clip => clip.config) }) : height;
		return Number.isFinite(made) ? made : undefined;
	};
	return limitTrackHeight(given(assetType) ?? ours[assetType] ?? given("default") ?? ours["default"], touch);
}
