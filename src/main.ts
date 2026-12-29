import { type Edit as EditSchema } from "@schemas";
import { Timeline } from "@timeline/index";

import template from "./templates/prompt-assets.json";

import { Edit, Canvas, Controls } from "./index";

/**
 * Simple example implementing the README quick start guide.
 * Run with `npm run dev` to see it in action.
 */
async function main() {
	try {
		// 1. Create core components
		const edit = new Edit(template as EditSchema);
		const canvas = new Canvas(edit);

		// 2. Load canvas and edit
		await canvas.load();
		await edit.load();

		// 3. Initialize the Timeline
		const timelineContainer = document.querySelector("[data-shotstack-timeline]") as HTMLElement;
		const timeline = new Timeline(edit, timelineContainer);
		await timeline.load();

		// 4. Add keyboard controls
		const controls = new Controls(edit);
		await controls.load();

		// 5. Add event handlers
		edit.events.on("clip:selected", data => {
			console.log("Clip selected:", data);
		});

		edit.events.on("clip:updated", data => {
			console.log("Clip updated:", data);
		});
	} catch (error) {
		console.error("Error in Shotstack Studio demo:", error);
	}
}

main();
