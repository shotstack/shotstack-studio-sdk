/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { Controls } from "@core/inputs/controls";
import type { PluginActions, StudioPlugin } from "@core/plugins";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const plugin = (name: string, setup: (actions: PluginActions) => void): StudioPlugin => ({ name, setup: context => setup(context.unstable_actions) });

describe("actions", () => {
	let edit: Edit;
	let controls: Controls;

	beforeEach(async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		controls = new Controls(edit);
		await controls.load();
	});

	afterEach(() => {
		controls.dispose();
		edit.dispose();
		jest.restoreAllMocks();
	});

	describe("a double tap on a clip", () => {
		let opened: jest.Mock;

		const doubleTap = () => {
			const player = edit.getPlayerClip(0, 0)!;
			edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player });
			edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player });
		};

		beforeEach(() => {
			opened = jest.fn();
			edit.getInternalEvents().on(InternalEvent.CanvasClipDoubleClicked, opened);
			edit.selectClip(0, 0);
		});

		it("does nothing when bound to nothing", () => {
			edit.use(plugin("acme", actions => actions.bindGesture("doubleTap")));

			doubleTap();

			expect(opened).not.toHaveBeenCalled();
		});
	});
});
