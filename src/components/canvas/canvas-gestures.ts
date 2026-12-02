export interface Point {
	x: number;
	y: number;
}

/** Where the edit sits in the canvas and how large it is drawn. */
export interface View {
	x: number;
	y: number;
	zoom: number;
}

export interface ZoomLimits {
	min: number;
	max: number;
}

const clamp = (value: number, { min, max }: ZoomLimits): number => Math.min(Math.max(value, min), max);

/** Zooms to `zoom`, within the limits, so the point under `anchor` stays under it. */
export function zoomAbout(view: View, anchor: Point, zoom: number, limits: ZoomLimits): View {
	const next = clamp(zoom, limits);
	const ratio = next / view.zoom;
	return { zoom: next, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}
