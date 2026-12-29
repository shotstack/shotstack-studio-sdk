import { Edit, openStudio } from "@shotstack/shotstack-studio";

import smallLayout from "./layout";
import colour from "./plugin";

const photos = "https://shotstack-assets.s3.amazonaws.com/images";

// `npm run check:layout` reads both exports
export const edit = new Edit({
	timeline: {
		background: "#e9e4d8",
		tracks: [
			{
				clips: [
					{
						asset: { type: "rich-text", text: "Into the hills", font: { family: "Work Sans", size: 80, weight: 600, color: "#26382b" } },
						start: 0,
						length: 8,
						width: 460,
						height: 240,
						offset: { x: 0.25 }
					}
				]
			},
			{
				clips: [
					{ asset: { type: "image", src: `${photos}/mountain-mist-lrg.jpg` }, start: 0, length: 4, width: 640, height: 720, offset: { x: -0.25 } },
					{ asset: { type: "image", src: `${photos}/waterfall-square.jpg` }, start: 4, length: 4, width: 640, height: 720, offset: { x: -0.25 } }
				]
			}
		]
	},
	output: { format: "mp4", size: { width: 1280, height: 720 } }
});

export const editor = await openStudio(document.querySelector("#editor")!, { edit, layout: smallLayout, plugins: [colour] });
