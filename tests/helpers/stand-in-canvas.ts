import type { Canvas } from "@canvas/shotstack-canvas";

/** A canvas that shows nothing, for a UI to be built over. `parts` go in place of its own. */
export default function standInCanvas<Parts extends object>(parts?: Parts): Parts & Canvas {
	return {
		setUIController: () => {},
		setStageInset: () => {},
		setStageReserve: () => {},
		getContentBounds: () => ({ left: 100, right: 500, top: 50, bottom: 350 }),
		getLayoutTier: () => undefined,
		zoomBy: () => {},
		zoomToFit: () => {},
		overlayContainer: {},
		...parts
	} as unknown as Parts & Canvas;
}
