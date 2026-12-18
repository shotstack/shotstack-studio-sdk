/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { Edit } from "@core/edit-session";
import { EditEvent, type EditEventMap } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { ShotstackEdit } from "@core/shotstack-edit";
import { CanvasToolbar, EDIT_SETTINGS_EVENTS } from "@core/ui/canvas-toolbar";
import type { EditConfig } from "@schemas";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: new (jest.requireActual("@core/events/asset-load-tracker").AssetLoadTracker)()
	}))
}));

const clip = (name: string, extra: object = {}) => ({
	asset: { type: "image", src: `https://example.com/${name}.jpg` },
	start: 0,
	length: 1,
	...extra
});

const template = (fps: number, background: string, width: number, ...more: object[]) =>
	({
		timeline: { background, tracks: [{ clips: [clip("a"), ...more] }] },
		output: { size: { width, height: 720 }, format: "mp4", fps }
	}) as unknown as EditConfig;

describe("CanvasToolbar edit settings", () => {
	let host: HTMLDivElement;
	let toolbar: CanvasToolbar;

	const input = (selector: string) => host.querySelector<HTMLInputElement>(selector)!.value;
	const shown = () => {
		const preset = host.querySelector<HTMLElement>("[data-width].active");
		return {
			fps: host.querySelector("[data-fps-label]")?.textContent,
			dot: host.querySelector<HTMLElement>("[data-bg-preview]")!.style.backgroundColor,
			colour: input("[data-color-input]"),
			size: `${input("[data-custom-width]")}x${input("[data-custom-height]")}`,
			preset: preset && `${preset.dataset["width"]}x${preset.dataset["height"]}`
		};
	};

	beforeEach(() => {
		host = document.createElement("div");
		document.body.appendChild(host);
	});

	afterEach(() => {
		toolbar.dispose();
		host.remove();
	});

	describe("with a stand-in edit", () => {
		let events: EventEmitter<EditEventMap>;
		let edit: {
			events: EventEmitter<EditEventMap>;
			size: { width: number; height: number };
			getOutputFps: jest.Mock;
			getTimelineBackground: jest.Mock;
		};

		beforeEach(() => {
			events = new EventEmitter<EditEventMap>();
			edit = { events, size: { width: 1280, height: 720 }, getOutputFps: jest.fn(() => 25), getTimelineBackground: jest.fn(() => "#ff0000") };
			toolbar = new CanvasToolbar(edit as never);
		});

		it("mounts showing an edit at 25 fps with a red background", () => {
			toolbar.mount(host);

			expect(shown()).toEqual({ fps: "25 fps", dot: "rgb(255, 0, 0)", colour: "#ff0000", size: "1280x720", preset: "1280x720" });
		});

		it.each([EditEvent.OutputResized, EditEvent.OutputFpsChanged, EditEvent.TimelineBackgroundChanged, EditEvent.TimelineUpdated])(
			"re-reads all three settings on %s",
			name => {
				toolbar.mount(host);
				edit.size = { width: 1080, height: 1080 };
				edit.getOutputFps.mockReturnValue(24);
				edit.getTimelineBackground.mockReturnValue("#0000ff");

				events.emit(name, {} as never);

				expect(shown()).toEqual({ fps: "24 fps", dot: "rgb(0, 0, 255)", colour: "#0000ff", size: "1080x1080", preset: "1080x1080" });
			}
		);

		it("removes every listener it added when disposed", () => {
			const on = jest.spyOn(events, "on");
			const off = jest.spyOn(events, "off");
			toolbar.mount(host);
			toolbar.dispose();

			const added = on.mock.calls.map(([name, listener]) => [name, listener] as const);
			expect(added.map(([name]) => name)).toEqual([...EDIT_SETTINGS_EVENTS]);
			added.forEach(([name, listener]) => expect(off).toHaveBeenCalledWith(name, listener));
		});
	});

	describe("with a real edit", () => {
		let edit: Edit;

		afterEach(() => edit.dispose());

		it("shows the template's settings when it mounts before edit.load()", async () => {
			edit = new Edit(template(30, "#ff0000", 1280));
			toolbar = new CanvasToolbar(edit);
			toolbar.mount(host);
			await edit.load();

			expect(shown()).toMatchObject({ fps: "30 fps", colour: "#ff0000", size: "1280x720" });
		});

		it("follows a loadEdit that changes the track structure, which fires none of the output events", async () => {
			edit = new Edit(template(30, "#ff0000", 1280));
			toolbar = new CanvasToolbar(edit);
			toolbar.mount(host);
			await edit.load();

			await edit.loadEdit(template(24, "#00ff00", 1080, clip("b")));

			expect(shown()).toMatchObject({ fps: "24 fps", colour: "#00ff00", size: "1080x720" });
		});

		it("leaves an edit that cannot resolve to fail in edit.load(), not in mount", async () => {
			edit = new Edit(template(30, "#ff0000", 1280, clip("b", { alias: "x" }), clip("c", { alias: "x" })));
			toolbar = new CanvasToolbar(edit);

			expect(() => toolbar.mount(host)).not.toThrow();
			await expect(edit.load()).rejects.toThrow('Duplicate alias "x"');
		});

		it("adds a merge field from its form as a change plugins can refuse", async () => {
			edit = new ShotstackEdit(template(30, "#ff0000", 1280));
			edit.use({
				name: "fixed",
				setup: ({ unstable_onTransaction }) => unstable_onTransaction({ veto: change => (change.merge ? "merge values are fixed" : undefined) })
			});
			toolbar = new CanvasToolbar(edit, { mergeFields: true });
			toolbar.mount(host);
			await edit.load();

			host.querySelector<HTMLButtonElement>('[data-action="add-variable"]')!.click();
			host.querySelector<HTMLInputElement>("[data-variables-add-input]")!.value = "title";
			host.querySelector<HTMLButtonElement>('[data-action="confirm-add-variable"]')!.click();

			expect(edit.getEdit().merge).toBeUndefined();
		});
	});
});
