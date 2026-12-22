/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { PluginActions } from "@core/plugins";
import { sec } from "@core/timing/types";
import { UIController } from "@core/ui/ui-controller";
import type { Clip, Tween } from "@schemas";

import standInCanvas from "./helpers/stand-in-canvas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const canvas = standInCanvas();

const opacityTweens: Tween[] = [
	{ from: 0.2, to: 0.2, start: 0, length: 1, interpolation: "constant" },
	{ from: 0.2, to: 0.8, start: 1, length: 2, interpolation: "linear" },
	{ from: 0.8, to: 0.8, start: 3, length: 2, interpolation: "constant" }
];

let edit: Edit;
let ui: UIController;

/** Selects a five-second image clip with the playhead at `time` */
async function selectClip(clip: Record<string, unknown> = {}, time = 0, mergeFields = false, before?: (made: Edit) => void): Promise<void> {
	edit = new Edit({
		timeline: {
			tracks: [
				{
					clips: [
						{
							asset: { type: "image", src: "https://example.com/image.jpg" },
							start: 0,
							length: 5,
							fit: "crop",
							opacity: 1,
							scale: 1,
							...clip
						} as Clip
					]
				}
			]
		},
		output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 30 },
		merge: [
			{ find: "OPACITY", replace: "0.5" },
			{ find: "ALPHA", replace: "0.2" }
		]
	});
	await edit.load();
	before?.(edit);
	ui = UIController.create(edit, canvas, { selectionHandles: false, mergeFields });
	ui.mount(document.body);
	edit.playbackTime = time;
	edit.selectClip(0, 0);
}

const opacity = () => edit.getEdit().timeline.tracks[0].clips[0].opacity;
const find = <T extends Element>(selector: string): T => document.querySelector<T>(`.visible ${selector}`)!;
const keyframe = () => find<HTMLButtonElement>("[data-opacity-keyframe]");
const range = () => find<HTMLInputElement>("[data-opacity-slider-mount] input[type='range']");
// Commands resolve after the click that sent them
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve, 0);
	});

function drag(value: string): void {
	range().dispatchEvent(new Event("pointerdown", { bubbles: true }));
	range().value = value;
	range().dispatchEvent(new Event("input", { bubbles: true }));
	range().dispatchEvent(new Event("change", { bubbles: true }));
}

afterEach(() => {
	ui.dispose();
	edit.dispose();
	jest.restoreAllMocks();
	document.body.replaceChildren();
});

describe("opacity keyframes", () => {
	it("exposes accessible three-state controls and keeps the first key session-only", async () => {
		await selectClip({}, 1);
		const before = [keyframe().dataset["state"], keyframe().getAttribute("aria-label")];
		keyframe().click();
		await settle();

		expect([before, opacity(), keyframe().dataset["state"], keyframe().getAttribute("aria-pressed")]).toEqual([
			["static", "Add opacity keyframe"],
			1,
			"keyframe",
			"true"
		]);
	});

	it("serialises the existing Tween array shape when a second key is added", async () => {
		await selectClip({}, 1);
		keyframe().click();
		edit.playbackTime = 3;
		keyframe().click();
		await settle();

		expect(opacity()).toEqual([
			{ from: 1, to: 1, start: 0, length: 1, interpolation: "constant" },
			{ from: 1, to: 1, start: 1, length: 2, interpolation: "linear" },
			{ from: 1, to: 1, start: 3, length: 2, interpolation: "constant" }
		]);
	});

	it("clears a pending first key when the edit is reloaded", async () => {
		await selectClip({}, 1);
		keyframe().click();
		const armed = keyframe().dataset["state"];
		await edit.loadEdit(edit.getEdit());

		expect([armed, keyframe().dataset["state"]]).toEqual(["keyframe", "static"]);
	});

	it("auto-keys an animated slider drag and commits one undo entry", async () => {
		await selectClip({ opacity: opacityTweens }, 2);
		const shown = range().value;
		drag("40");
		await settle();
		const dragged = opacity();
		await edit.undo();

		expect([shown, dragged, opacity()]).toEqual([
			"50",
			expect.arrayContaining([{ from: 0.2, to: 0.4, start: 1, length: 1, interpolation: "linear" }]),
			opacityTweens
		]);
	});

	it("keeps unsupported Tween arrays read-only while showing their evaluated value", async () => {
		const tweens: Tween[] = [{ from: 0, to: 1, start: 0, length: 5, interpolation: "bezier" }];
		await selectClip({ opacity: tweens }, 2.5);
		const shown = Number(range().value);
		range().value = "25";
		range().dispatchEvent(new Event("input", { bubbles: true }));
		await settle();

		expect([range().disabled, keyframe().disabled, shown > 50, opacity()]).toEqual([true, true, true, tweens]);
	});

	it("edits an eased animation, keeping its easing", async () => {
		await selectClip({ opacity: [{ from: 0.2, to: 0.8, start: 0, length: 5, interpolation: "bezier", easing: "easeIn" }] }, 0);
		drag("40");
		await settle();

		expect(opacity()).toEqual([{ from: 0.4, to: 0.8, start: 0, length: 5, interpolation: "bezier", easing: "easeIn" }]);
	});

	it("keeps Tween arrays with nested merge values read-only", async () => {
		await selectClip({ opacity: [{ from: "{{ ALPHA }}", to: 0.8, start: 0, length: 5, interpolation: "linear" }] });

		expect([keyframe().disabled, range().disabled]).toEqual([true, true]);
	});

	it("keeps an opacity animation outside 0 to 1 read-only", async () => {
		const tweens: Tween[] = [{ from: 0.5, to: 1.5, start: 0, length: 5, interpolation: "linear" }];
		await selectClip({ opacity: tweens }, 2.5);
		drag("25");
		await settle();

		expect([range().disabled, keyframe().disabled, opacity()]).toEqual([true, true, tweens]);
		edit.seek(sec(4));
		expect(find<HTMLInputElement>("[data-opacity-slider-mount] input[type='text']").value).toBe("100%");
	});

	it("does not write when the opacity input is blurred unchanged or cancelled", async () => {
		await selectClip({ opacity: opacityTweens }, 2);
		const input = find<HTMLInputElement>("[data-opacity-slider-mount] input[type='text']");
		input.focus();
		input.blur();
		input.focus();
		input.value = "25%";
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		await settle();

		expect(opacity()).toEqual(opacityTweens);
	});

	it("pauses playback before editing an opacity animation", async () => {
		const pause = jest.spyOn(Edit.prototype, "pause");
		await selectClip({ opacity: opacityTweens }, 2);
		edit.isPlaying = true;
		pause.mockClear();
		keyframe().click();

		expect(pause).toHaveBeenCalledTimes(1);
	});

	it("preserves a trimmed-out key when removing its only visible partner", async () => {
		const tweens: Tween[] = [
			{ from: 0.25, to: 0.25, start: 0, length: 1, interpolation: "constant" },
			{ from: 0.25, to: 0.75, start: 1, length: 7, interpolation: "linear" }
		];
		await selectClip({ opacity: tweens }, 1);
		const { disabled, title } = keyframe();
		keyframe().click();
		await settle();

		expect([disabled, title, opacity()]).toEqual([true, expect.stringContaining("Extend the clip"), tweens]);
	});

	it("collapses a two-key animation to a static value", async () => {
		await selectClip({ opacity: opacityTweens }, 1);
		keyframe().click();
		await settle();

		expect(opacity()).toBe(0.8);
	});

	it("navigates to adjacent opacity keys", async () => {
		const seek = jest.spyOn(Edit.prototype, "seek");
		await selectClip({ opacity: opacityTweens }, 2);
		seek.mockClear();
		find<HTMLButtonElement>("[data-opacity-keyframe-previous]").click();
		find<HTMLButtonElement>("[data-opacity-keyframe-next]").click();

		expect(seek.mock.calls).toEqual([[1], [3]]);
	});

	it("announces the animated-between-keys state", async () => {
		await selectClip({ opacity: opacityTweens }, 2);

		expect([keyframe().getAttribute("aria-pressed"), keyframe().getAttribute("aria-label")]).toEqual([
			"mixed",
			expect.stringContaining("opacity is animated")
		]);
	});

	it("leaves effects and transitions available after arming the first key", async () => {
		await selectClip({ opacity: 0.5 }, 1);
		keyframe().click();
		await settle();

		expect([
			opacity(),
			find<HTMLButtonElement>('[data-action="effect"]').disabled,
			find<HTMLButtonElement>('[data-action="transition"]').disabled
		]).toEqual([0.5, false, false]);
	});

	it("discards an armed key when the selection or the edit changes", async () => {
		await selectClip({ opacity: 0.5 }, 1);
		keyframe().click();
		const armed = keyframe().dataset["state"];
		edit.clearSelection();
		edit.selectClip(0, 0);
		const reselected = keyframe().dataset["state"];
		keyframe().click();
		await edit.loadEdit(edit.getEdit());

		expect([armed, reselected, keyframe().dataset["state"]]).toEqual(["keyframe", "static", "static"]);
	});

	it("keyframes opacity on a clip with an effect and a transition", async () => {
		await selectClip({ effect: "zoomIn", transition: { in: "fade" } }, 1);
		const { disabled } = keyframe();
		keyframe().click();
		edit.playbackTime = 3;
		keyframe().click();
		await settle();

		expect([disabled, opacity()]).toEqual([false, expect.arrayContaining([expect.objectContaining({ start: 1, length: 2 })])]);
	});

	it("auto-keys a slider drag on an animated clip with a transition", async () => {
		await selectClip({ opacity: opacityTweens, transition: { in: "fade" } }, 2);
		drag("40");
		await settle();

		expect(opacity()).toEqual(expect.arrayContaining([{ from: 0.2, to: 0.4, start: 1, length: 1, interpolation: "linear" }]));
	});

	it("shows the clip's opacity again when a plugin refuses the slider's drag as it settles", async () => {
		await selectClip();
		edit.use({
			name: "acme-lock",
			setup: context => context.unstable_onTransaction({ veto: ({ phase }) => (phase === "commit" ? "Locked" : undefined) })
		});
		drag("40");
		await settle();

		expect([opacity(), range().value]).toEqual([1, "100"]);
	});

	it("shows the clip's opacity again when a plugin's drag of it is refused as it settles", async () => {
		await selectClip();
		edit.use({
			name: "acme-lock",
			setup: context => context.unstable_onTransaction({ veto: ({ phase }) => (phase === "commit" ? "Locked" : undefined) })
		});
		const transaction = edit.beginTransaction();
		transaction.update(edit.getClipId(0, 0)!, { opacity: 0.4 });
		edit.pause();
		const previewed = range().value;
		await transaction.commit();

		expect([previewed, opacity(), range().value]).toEqual(["40", 1, "100"]);
	});

	it("blocks keyframe activation while opacity is merge-field bound", async () => {
		await selectClip({ opacity: "{{ OPACITY }}" }, 0, true);

		expect(keyframe().disabled).toBe(true);
	});

	it("cancels a pending first key when opacity becomes merge-field bound", async () => {
		await selectClip({}, 0, true);
		keyframe().click();
		const armed = keyframe().dataset["state"];
		await edit.actions.run("merge.bind", { clipId: edit.getClipId(0, 0), path: "opacity", find: "OPACITY" });

		expect([armed, keyframe().dataset["state"], keyframe().disabled]).toEqual(["keyframe", "static", true]);
	});
});

describe("the opacity keyframe controls", () => {
	it("show a first keyframe another plugin adds", async () => {
		await selectClip({}, 1);
		const actions = edit.use<PluginActions>({ name: "acme-timeline", setup: ({ unstable_actions }) => unstable_actions });
		await actions.run("keyframe.add", { clipId: edit.getClipId(0, 0), path: "opacity", time: 1 });

		expect(keyframe().dataset["state"]).toBe("keyframe");
	});

	it("ask the keyframe action, so a plugin that wraps it can refuse", async () => {
		await selectClip({}, 1, false, made =>
			made.use({
				name: "acme-lock",
				setup: ({ unstable_actions }) => unstable_actions.wrap("keyframe.add", action => ({ ...action, can: () => "Locked" }))
			})
		);

		expect([keyframe().disabled, keyframe().title]).toEqual([true, "Locked"]);
	});

	it("stop hearing keyframes when the UI goes", async () => {
		const listening = new Set<() => void>();
		await selectClip({}, 0, false, made => {
			const { on } = made.keyframes;
			jest.spyOn(made.keyframes, "on").mockImplementation(listener => {
				listening.add(listener);
				const off = on(listener);
				return () => {
					listening.delete(listener);
					off();
				};
			});
		});
		const heard = listening.size;
		ui.dispose();

		expect([heard > 0, listening.size]).toEqual([true, 0]);
	});
});
