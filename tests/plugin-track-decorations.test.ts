/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { PluginTrackDecoration, StudioPlugin } from "@core/plugins";

import mountTimeline, { shape } from "./helpers/mount-timeline";

let edit: Edit;
let seen: Array<[number, number[]]>;

const plugin = (name: string, decoration: PluginTrackDecoration): StudioPlugin => ({
	name,
	setup: ({ unstable_registerTrackDecoration }) => unstable_registerTrackDecoration(decoration)
});

/** Puts a button after each track's last clip, as a design-first editor's add button */
const adding = plugin("acme-add", {
	render(track, layer) {
		seen.push([track.index, track.clips.map(clip => clip.start)]);
		const end = Math.max(0, ...track.clips.map(clip => clip.start + clip.length));
		const button = document.createElement("button");
		button.className = "acme-add";
		button.style.left = `calc(${end} * var(--ss-timeline-pixels-per-second) * 1px)`;
		layer.replaceChildren(button);
	},
	dispose: layer => layer.replaceChildren()
});

async function mount(before?: (made: Edit) => void): Promise<void> {
	seen = [];
	({ edit } = await mountTimeline([{ clips: [shape(0), shape(2)] }, { clips: [shape(1)] }], before));
}

const buttons = () =>
	[...document.querySelectorAll<HTMLElement>(".ss-track")].map(
		track => track.querySelector<HTMLElement>(".ss-track-decoration .acme-add")?.style.left
	);

/** jsdom has no PointerEvent */
const touch = (target: Element, ...types: string[]) =>
	types.forEach(type => {
		const event = new MouseEvent(type, { bubbles: true, cancelable: true });
		Object.defineProperties(event, { pointerType: { value: "touch" }, pointerId: { value: 1 } });
		target.dispatchEvent(event);
	});
const selected = () => edit.getSelectedClipInfo()?.clipIndex ?? null;

describe("track decorations", () => {
	it("draw on each track's row, with its clips", async () => {
		await mount(made => made.use(adding));

		expect(seen).toEqual([
			[0, [0, 2]],
			[1, [1]]
		]);
		expect(buttons()).toEqual(["calc(4 * var(--ss-timeline-pixels-per-second) * 1px)", "calc(3 * var(--ss-timeline-pixels-per-second) * 1px)"]);
	});

	it("draw again when their track changes", async () => {
		await mount(made => made.use(adding));
		await edit.addClip(1, shape(3));

		expect(buttons()[1]).toBe("calc(5 * var(--ss-timeline-pixels-per-second) * 1px)");
	});

	it("keep presses on what they draw from the timeline", async () => {
		await mount(made => made.use(adding));
		const pressed = jest.fn();
		document.querySelector(".ss-track")?.addEventListener("pointerdown", pressed);
		const add = document.querySelector(".acme-add");
		add?.dispatchEvent(new Event("pointerdown", { bubbles: true }));

		expect([add?.tagName, pressed.mock.calls.length]).toEqual(["BUTTON", 0]);
	});

	it("keep the selection when a tap lands on what they draw", async () => {
		await mount(made => made.use(adding));
		edit.selectClip(0, 1);
		touch(document.querySelector(".acme-add")!, "pointerdown", "pointerup");
		const onButton = selected();
		touch(document.querySelector(".ss-track")!, "pointerdown", "pointerup");

		expect([onButton, selected()]).toEqual([1, null]);
	});

	it.each(["pointerup", "pointercancel"])("keep it after the same pointer pressed the track and ended in %s", async end => {
		await mount(made => made.use(adding));
		touch(document.querySelector(".ss-track")!, "pointerdown", end);
		edit.selectClip(0, 1);
		touch(document.querySelector(".acme-add")!, "pointerdown", "pointerup");

		expect(selected()).toBe(1);
	});

	it("go with their plugin", async () => {
		await mount(made => made.use(adding));
		edit.removePlugin("acme-add");

		expect(document.querySelectorAll(".ss-track-decoration").length).toBe(0);
	});

	it("keep the timeline going when one throws, reporting it once", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const broken = plugin("acme-broken", {
			render: () => {
				throw new Error("broken");
			}
		});
		await mount(made => {
			made.use(broken);
			made.use(adding);
		});
		await edit.addClip(1, shape(3));

		expect([error.mock.calls.filter(([label]) => label === "[acme-broken]").length, buttons()[1]]).toEqual([
			1,
			"calc(5 * var(--ss-timeline-pixels-per-second) * 1px)"
		]);
		error.mockRestore();
	});
});
