/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { sec } from "@core/timing/types";
import { Timeline } from "@timeline/timeline";

import mountTimeline, { shape } from "./helpers/mount-timeline";

let edit: Edit;
let timeline: Timeline;

async function mount(): Promise<void> {
	({ edit, timeline } = await mountTimeline([{ clips: [shape(0), shape(2)] }]));
}

const zoom = () => edit.editorState.get().timelineZoom;

describe("the timeline.zoom action", () => {
	it("sets pixels per second, from 10 to 200", async () => {
		await mount();
		const set = async (to: number) => {
			await edit.actions.run("timeline.zoom", to);
			return zoom();
		};

		expect([await set(24), await set(500), await set(1)]).toEqual([24, 200, 10]);
	});

	it("keeps the playhead with the tracks past those", async () => {
		await mount();
		await edit.seek(sec(1));
		await edit.actions.run("timeline.zoom", 500);

		// A second at the 200 the tracks keep, after the 16px padding
		expect(document.querySelector<HTMLElement>(".ss-playhead")?.style.left).toBe("216px");
	});

	it("steps in and out", async () => {
		await mount();
		await edit.actions.run("timeline.zoom", "in");
		const zoomed = zoom();
		await edit.actions.run("timeline.zoom", "out");

		expect([zoomed, zoom()]).toEqual([60, 50]);
	});

	it("fits the whole edit in the tracks' width", async () => {
		await mount();
		await edit.actions.run("timeline.zoom", "fit");

		// jsdom lays nothing out, so the timeline takes 800px, less its 16px padding each side, for the edit's 4 seconds
		expect(zoom()).toBe((800 - 32) / 4);
	});

	it("refuses what it can't read", async () => {
		await mount();

		expect(edit.actions.can("timeline.zoom", "closer")).toBe('The zoom is "in", "out", "fit" or pixels per second');
	});

	it("refuses while a plugin's timeline is shown", async () => {
		await mount();
		edit.use({
			name: "acme-timeline",
			setup: ({ unstable_areas: areas }) => areas.replace("timeline", "timeline", { mount: () => undefined, dispose: () => undefined })
		});

		expect(edit.actions.can("timeline.zoom", 24)).toBe("A plugin's timeline is shown");
	});

	it("goes with the timeline", async () => {
		await mount();
		timeline.dispose();

		expect(edit.actions.can("timeline.zoom", 24)).toBe("No timeline is loaded");
	});

	it("zooms the timeline loaded last, then the one before once it goes", async () => {
		await mount();
		await edit.seek(sec(1));
		const first = document.body.firstElementChild as HTMLElement;
		const second = document.body.appendChild(document.createElement("div"));
		const last = new Timeline(edit, second, { actionBar: "never" });
		await last.load();
		const left = (host: HTMLElement) => host.querySelector<HTMLElement>(".ss-playhead")?.style.left;
		await edit.actions.run("timeline.zoom", 24);
		const zoomed = [left(first), left(second)];
		last.dispose();
		await edit.actions.run("timeline.zoom", 100);

		expect([...zoomed, left(first)]).toEqual(["66px", "40px", "116px"]);
	});
});
