import { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";

let mounted: { dispose(): void }[] = [];

afterEach(() => {
	mounted.forEach(part => part.dispose());
	mounted = [];
	document.body.replaceChildren();
});

/** Loads without the network */
export const shape = (start: number): Clip => ({
	asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } },
	start,
	length: 2
});

/** A real edit under a real timeline, which go after each test. `before` runs ahead of the edit's load. */
export default async function mountTimeline(tracks: { clips: Clip[] }[], before?: (edit: Edit) => void): Promise<{ edit: Edit; timeline: Timeline }> {
	const edit = new Edit({ timeline: { tracks }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	before?.(edit);
	await edit.load();
	const timeline = new Timeline(edit, document.body.appendChild(document.createElement("div")), { actionBar: "never" });
	mounted = [timeline, edit];
	await timeline.load();
	return { edit, timeline };
}
