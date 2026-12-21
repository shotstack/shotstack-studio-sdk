/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { PluginClipRenderer, StudioPlugin } from "@core/plugins";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";
import type { ClipRenderer } from "@timeline/timeline.types";

let edit: Edit;
let timeline: Timeline;
let log: unknown[][];

const shape = (start: number): Clip => ({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 2 });

/** Ours, kept where the timeline keeps its thumbnails */
const ours: ClipRenderer = {
	render: (_clip, element) => element.classList.add("drawn-by-ours"),
	dispose: element => element.classList.remove("drawn-by-ours")
};

const plugin = (name: string, type: string, renderer: PluginClipRenderer): StudioPlugin => ({
	name,
	setup: ({ unstable_registerClipRenderer }) => unstable_registerClipRenderer(type, renderer)
});

const drawing = (name: string, type = "shape") =>
	plugin(name, type, {
		render: (clip, element) => {
			log.push([name, clip.id]);
			element.classList.add(`drawn-by-${name}`);
		},
		dispose: element => element.classList.remove(`drawn-by-${name}`)
	});

async function mount(before?: (made: Edit) => void): Promise<void> {
	log = [];
	edit = new Edit({ timeline: { tracks: [{ clips: [shape(0), shape(2)] }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	before?.(edit);
	await edit.load();
	const container = document.createElement("div");
	document.body.append(container);
	timeline = new Timeline(edit, container, { actionBar: "never" });
	timeline.registerClipRenderer("shape", ours);
	await timeline.load();
}

afterEach(() => {
	timeline.dispose();
	edit.dispose();
	document.body.replaceChildren();
});

/** Each renderer marks a clip while it has it drawn, so one that never cleans up leaves its mark */
const marks = (clip: Element) => [...clip.classList].filter(name => name.startsWith("drawn-by-")).map(name => name.slice("drawn-by-".length));
const drawnBy = () => [...document.querySelectorAll(".ss-clip")].map(clip => marks(clip).join(" "));

describe("clip renderers", () => {
	it("draw their clip type in place of ours, and ours comes back once their plugin goes", async () => {
		await mount();
		const before = drawnBy();
		edit.use(drawing("acme-film"));
		const during = drawnBy();
		edit.removePlugin("acme-film");

		expect([before, during, drawnBy()]).toEqual([
			["ours", "ours"],
			["acme-film", "acme-film"],
			["ours", "ours"]
		]);
	});

	it("get each clip as the timeline shows it, from the start", async () => {
		await mount(made => made.use(drawing("acme-film")));

		expect(log).toEqual([
			["acme-film", edit.getClipId(0, 0)],
			["acme-film", edit.getClipId(0, 1)]
		]);
	});

	it("stack: the newest draws, and the one before it comes back when it goes", async () => {
		await mount(made => made.use(drawing("acme-film")));
		edit.use(drawing("acme-reel"));
		const newest = drawnBy();
		edit.removePlugin("acme-reel");

		expect([newest, drawnBy()]).toEqual([
			["acme-reel", "acme-reel"],
			["acme-film", "acme-film"]
		]);
	});

	it("that draw their own label hide ours from view, and it comes back once their plugin goes", async () => {
		await mount();
		const hidden = () => [...document.querySelectorAll(".ss-clip")].map(clip => clip.classList.contains("ss-clip--own-label"));
		edit.use(plugin("acme-labels", "shape", { hideLabel: true, render: () => {} }));
		const during = hidden();
		const labels = [...document.querySelectorAll(".ss-clip-label")].map(label => label.textContent);
		edit.removePlugin("acme-labels");

		expect([during, hidden()]).toEqual([
			[true, true],
			[false, false]
		]);
		// Screen readers still read it
		expect(labels.every(Boolean)).toBe(true);
	});

	it("leave other types to ours", async () => {
		await mount(made => made.use(drawing("acme-film", "video")));

		expect(drawnBy()).toEqual(["ours", "ours"]);
	});

	it("clean up after a clip that goes", async () => {
		await mount(made => made.use(drawing("acme-film")));
		const [first] = document.querySelectorAll<HTMLElement>(".ss-clip");
		await edit.deleteClip(0, 0);

		expect(marks(first)).toEqual([]);
	});

	it("keep the timeline going when one throws, reporting it once", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const broken = plugin("acme-broken", "shape", {
			render: () => {
				throw new Error("broken");
			}
		});
		await mount(made => made.use(broken));
		edit.selectClip(0, 0);

		expect([error.mock.calls.filter(([label]) => label === "[acme-broken]").length, drawnBy().length]).toEqual([1, 2]);
		error.mockRestore();
	});
});
