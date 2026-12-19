/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import type { PluginClipRow, StudioPlugin } from "@core/plugins";
import type { Clip, ResolvedClip } from "@schemas";
import { Timeline } from "@timeline/timeline";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

let edit: Edit;
let timeline: Timeline;
let log: string[];

const shape = (start: number): Clip => ({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 2 });

const plugin = (name: string, row: PluginClipRow): StudioPlugin => ({
	name,
	setup: ({ unstable_registerClipRow }) => unstable_registerClipRow(row)
});

/** A row named for its plugin, on the clips `shows` picks */
const lane = (name: string, height: number, shows?: PluginClipRow["shows"]) =>
	plugin(name, {
		height,
		shows,
		render: (clip, row) => {
			log.push(`${name} drew ${clip.id}`);
			row.setAttribute("data-lane", name);
		},
		dispose: () => log.push(`${name} let go`)
	});

async function mount(before?: (made: Edit) => void): Promise<void> {
	log = [];
	edit = new Edit({ timeline: { tracks: [{ clips: [shape(0), shape(2)] }] }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	before?.(edit);
	await edit.load();
	const container = document.createElement("div");
	document.body.append(container);
	timeline = new Timeline(edit, container, { actionBar: "never" });
	await timeline.load();
}

afterEach(() => {
	timeline.dispose();
	edit.dispose();
	document.body.replaceChildren();
});

const clips = () => [...document.querySelectorAll<HTMLElement>(".ss-clip")];
const track = () => document.querySelector<HTMLElement>(".ss-track")!;
/** Each clip's rows, top to bottom */
const lanes = () => clips().map(clip => [...clip.querySelectorAll<HTMLElement>("[data-lane]")].map(row => row.dataset["lane"]));
const trackHeight = () => parseFloat(track().style.height);
/** The room for rows the stylesheet lays the track and each clip out with, and each row's height */
const room = () => ({
	track: track().style.getPropertyValue("--ss-track-rows-height"),
	clips: clips().map(clip => ({
		room: clip.style.getPropertyValue("--ss-clip-rows-height"),
		rows: [...clip.querySelectorAll<HTMLElement>(".ss-clip-row")].map(row => row.style.height)
	}))
});
const second = (clip: ResolvedClip) => clip.id === edit.getClipId(0, 1);
const pointer = (type: string, pointerType: string) =>
	Object.defineProperties(new MouseEvent(type, { bubbles: true, button: 0 }), {
		pointerType: { value: pointerType },
		pointerId: { value: 1 },
		isPrimary: { value: true }
	});
const press = (target: Element) => target.dispatchEvent(pointer("pointerdown", "mouse"));
const tap = (target: Element) => ["pointerdown", "pointerup"].forEach(type => target.dispatchEvent(pointer(type, "touch")));

describe("clip rows", () => {
	it("go under the clips that show them, and the track grows to fit the tallest stack", async () => {
		await mount();
		const base = trackHeight();
		edit.use(lane("acme-opacity", 20, second));
		edit.use(lane("acme-scale", 12));

		expect([lanes(), trackHeight() - base, room()]).toEqual([
			[["acme-scale"], ["acme-opacity", "acme-scale"]],
			32,
			{
				track: "32px",
				clips: [
					{ room: "12px", rows: ["12px"] },
					{ room: "32px", rows: ["20px", "12px"] }
				]
			}
		]);
	});

	it("go with their plugin, and the track shrinks back", async () => {
		await mount();
		const base = trackHeight();
		edit.use(lane("acme-opacity", 20));
		edit.removePlugin("acme-opacity");

		expect([lanes(), trackHeight(), log.filter(entry => entry.endsWith("let go")).length]).toEqual([[[], []], base, 2]);
	});

	it("go with their clip", async () => {
		await mount(made => made.use(lane("acme-opacity", 20)));
		log = [];
		await edit.deleteClip(0, 0);

		expect(log.filter(entry => entry.endsWith("let go"))).toEqual(["acme-opacity let go"]);
	});

	it("follow the selection when the selection decides, keeping their order", async () => {
		await mount(made => {
			made.use(lane("acme-opacity", 20, clip => made.editorState.get().selection.includes(clip.id!)));
			made.use(lane("acme-scale", 12));
		});
		const none = lanes();
		edit.selectClip(0, 0);
		const onFirst = lanes();
		log = [];
		edit.selectClip(0, 1);

		expect([none, onFirst, lanes(), log.filter(entry => entry.endsWith("let go"))]).toEqual([
			[["acme-scale"], ["acme-scale"]],
			[["acme-opacity", "acme-scale"], ["acme-scale"]],
			[["acme-scale"], ["acme-opacity", "acme-scale"]],
			["acme-opacity let go"]
		]);
	});

	it("keep a press or a tap in a row from selecting the clip or starting a drag", async () => {
		await mount(made => made.use(lane("acme-opacity", 20)));
		const tracks: EventTarget[] = [];
		document.querySelector(".ss-timeline-tracks")!.addEventListener("pointerdown", event => tracks.push(event.target!));
		const row = clips()[0].querySelector("[data-lane]")!;
		press(row);
		tap(row);
		const inRow = [edit.getSelectedClipInfo()?.clipIndex ?? null, tracks.length];
		press(clips()[0]);

		expect([inRow, edit.getSelectedClipInfo()?.clipIndex, tracks.length]).toEqual([[null, 0], 0, 1]);
	});

	it("keep the focus in a row through a redraw", async () => {
		await mount(made =>
			made.use(
				plugin("acme-values", {
					height: 20,
					render: (clip, row) => {
						if (!row.firstChild) row.append(document.createElement("input"));
					}
				})
			)
		);
		const input = clips()[0].querySelector("input")!;
		input.focus();
		edit.selectClip(0, 1);

		expect(document.activeElement).toBe(input);
	});

	it("sit under a height the user drags the track to", async () => {
		await mount(made => made.use(lane("acme-opacity", 20)));
		const before = trackHeight();
		Object.defineProperty(track(), "offsetHeight", { get: () => trackHeight() });
		const handle = track().querySelector<HTMLElement>(".ss-track-resize-handle")!;
		Object.assign(handle, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
		(
			[
				["pointerdown", 100],
				["pointermove", 110],
				["pointerup", 110]
			] as const
		).forEach(([type, clientY]) => handle.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientY })));

		expect(trackHeight() - before).toBe(10);
	});

	it("keep the timeline going when one throws, which then takes no room", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		await mount();
		const base = trackHeight();
		edit.use(
			plugin("acme-broken", {
				height: 20,
				render: () => {
					throw new Error("broken");
				}
			})
		);
		edit.use(lane("acme-scale", 12));
		edit.selectClip(0, 0);

		expect([error.mock.calls.filter(([label]) => label === "[acme-broken]").length, lanes(), trackHeight() - base]).toEqual([
			1,
			[["acme-scale"], ["acme-scale"]],
			12
		]);
		error.mockRestore();
	});
});
