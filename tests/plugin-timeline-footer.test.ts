/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";

import mountTimeline, { shape } from "./helpers/mount-timeline";

let edit: Edit;

const row = (name: string, text: string): StudioPlugin => ({
	name,
	setup: ({ unstable_areas }) =>
		unstable_areas.add("timeline.footer", {
			id: "row",
			mount: container => container.replaceChildren(Object.assign(document.createElement("button"), { textContent: text })),
			dispose: () => {}
		})
});

async function mount(): Promise<void> {
	({ edit } = await mountTimeline([{ clips: [shape(0)] }]));
}

/** The tracks and footer rows in the order they stack */
const stack = () =>
	[...document.querySelectorAll(".ss-tracks-content > *")].map(element =>
		element.classList.contains("ss-track") ? "track" : [...element.querySelectorAll("button")].map(button => button.textContent).join(" ")
	);

describe("the timeline.footer area", () => {
	it("stacks plugins' views below the last track, in order", async () => {
		await mount();
		edit.use(row("acme-audio", "Add audio"));
		edit.use(row("acme-voice", "Add voice"));

		expect(stack()).toEqual(["track", "Add audio Add voice"]);
	});

	it("stays below tracks added later", async () => {
		await mount();
		edit.use(row("acme-audio", "Add audio"));
		await edit.addTrack(1, { clips: [shape(0)] });

		expect(stack()).toEqual(["track", "track", "Add audio"]);
	});

	it("keeps presses on its views from the timeline", async () => {
		await mount();
		edit.use(row("acme-audio", "Add audio"));
		const pressed = jest.fn();
		document.querySelector(".ss-timeline-tracks")?.addEventListener("pointerdown", pressed);
		const add = document.querySelector(".ss-timeline-footer button");
		add?.dispatchEvent(new Event("pointerdown", { bubbles: true }));

		expect([add?.textContent, pressed.mock.calls.length]).toEqual(["Add audio", 0]);
	});

	it("keeps the selection when a tap lands on its views", async () => {
		await mount();
		edit.use(row("acme-audio", "Add audio"));
		edit.selectClip(0, 0);
		const add = document.querySelector(".ss-timeline-footer button")!;
		["pointerdown", "pointerup"].forEach(type => {
			const event = new MouseEvent(type, { bubbles: true, cancelable: true });
			Object.defineProperties(event, { pointerType: { value: "touch" }, pointerId: { value: 1 } });
			add.dispatchEvent(event);
		});

		expect(edit.getSelectedClipInfo()?.clipIndex).toBe(0);
	});

	it("takes a view down with its plugin", async () => {
		await mount();
		edit.use(row("acme-audio", "Add audio"));
		edit.use(row("acme-voice", "Add voice"));
		edit.removePlugin("acme-audio");

		expect(stack()).toEqual(["track", "Add voice"]);
	});
});
