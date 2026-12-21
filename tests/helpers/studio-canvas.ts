import { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";

import installFakeWebGL from "./fake-webgl";

/** A real edit on a real canvas. A shape clip loads without the network. `during` runs while the canvas loads. */
export async function mountStudio(before?: (edit: Edit) => void, during?: (edit: Edit) => void): Promise<{ edit: Edit; canvas: Canvas }> {
	installFakeWebGL();
	document.body.innerHTML = "<div data-shotstack-studio></div>";
	const edit = new Edit({
		timeline: {
			tracks: [{ clips: [{ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start: 0, length: 2 }] }]
		},
		output: { format: "mp4", size: { width: 1280, height: 720 } }
	});
	before?.(edit);
	const canvas = new Canvas(edit);
	const loading = canvas.load();
	during?.(edit);
	await loading;
	await edit.load();
	canvas.application.stop();
	return { edit, canvas };
}

let now = 0;

/** The ticker skips a time at or before its last, and draws at most 60 frames a second */
export function frames(canvas: Canvas, count: number): void {
	for (let i = 0; i < count; i += 1) {
		now = Math.max(now, performance.now()) + 100;
		canvas.application.ticker.update(now);
	}
}
