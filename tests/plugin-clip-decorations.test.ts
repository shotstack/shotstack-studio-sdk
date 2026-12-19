/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import type { PluginClipDecoration, StudioPlugin } from "@core/plugins";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

let edit: Edit;
let timeline: Timeline;
let log: string[];

const shape = (start: number): Clip => ({ asset: { type: "shape", shape: "rectangle", rectangle: { width: 400, height: 200 } }, start, length: 2 });

const plugin = (name: string, decoration: PluginClipDecoration): StudioPlugin => ({
	name,
	setup: ({ unstable_registerClipDecoration }) => unstable_registerClipDecoration(decoration)
});

/** A button named for its plugin on each clip. Its dispose leaves the button, so only the core can take it away. */
const badge = (name: string) =>
	plugin(name, {
		render: (clip, layer) => {
			log.push(`${name} drew ${clip.id}`);
			if (layer.firstChild) return;
			const button = document.createElement("button");
			button.dataset["badge"] = name;
			layer.append(button);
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
const pointer = (type: string, pointerType: string) =>
	Object.defineProperties(new MouseEvent(type, { bubbles: true, button: 0 }), {
		pointerType: { value: pointerType },
		pointerId: { value: 1 },
		isPrimary: { value: true }
	});
const press = (target: Element) => target.dispatchEvent(pointer("pointerdown", "mouse"));
const tap = (target: Element) => ["pointerdown", "pointerup"].forEach(type => target.dispatchEvent(pointer(type, "touch")));
/** Each clip's badges, bottom to top */
const badges = () => clips().map(clip => [...clip.querySelectorAll<HTMLElement>("[data-badge]")].map(button => button.dataset["badge"]));

describe("clip decorations", () => {
	it("stack on each clip, the plugin installed last on top", async () => {
		await mount(made => made.use(badge("acme-lock")));
		edit.use(badge("acme-keys"));

		expect(badges()).toEqual([
			["acme-lock", "acme-keys"],
			["acme-lock", "acme-keys"]
		]);
		expect(log.slice(0, 2)).toEqual([`acme-lock drew ${edit.getClipId(0, 0)}`, `acme-lock drew ${edit.getClipId(0, 1)}`]);
	});

	it("keep a press or a tap on one from selecting the clip or starting a drag", async () => {
		await mount(made => made.use(badge("acme-lock")));
		const tracks: EventTarget[] = [];
		document.querySelector(".ss-timeline-tracks")!.addEventListener("pointerdown", event => tracks.push(event.target!));
		const button = clips()[0].querySelector("[data-badge]")!;
		press(button);
		tap(button);
		const onBadge = [edit.getSelectedClipInfo()?.clipIndex ?? null, tracks.length];
		press(clips()[0]);

		expect([onBadge, edit.getSelectedClipInfo()?.clipIndex, tracks.length]).toEqual([[null, 0], 0, 1]);
	});

	it("go with their plugin", async () => {
		await mount(made => {
			made.use(badge("acme-lock"));
			made.use(badge("acme-keys"));
		});
		log = [];
		edit.removePlugin("acme-lock");

		expect(badges()).toEqual([["acme-keys"], ["acme-keys"]]);
		expect(log.filter(entry => entry.startsWith("acme-lock"))).toEqual(["acme-lock let go", "acme-lock let go"]);
	});

	it("go with their clip", async () => {
		await mount(made => made.use(badge("acme-lock")));
		log = [];
		await edit.deleteClip(0, 0);

		expect(log.filter(entry => entry.endsWith("let go"))).toEqual(["acme-lock let go"]);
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
			made.use(badge("acme-keys"));
		});
		edit.selectClip(0, 0);

		expect([error.mock.calls.filter(([label]) => label === "[acme-broken]").length, badges()]).toEqual([1, [["acme-keys"], ["acme-keys"]]]);
		error.mockRestore();
	});
});
