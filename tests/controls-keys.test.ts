/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import { Controls } from "@core/inputs/controls";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

type Call = [string, ...unknown[]];

// The playhead sits at 10 s of 30 s, and the selected clip runs from 2 s to 5 s
const selection = { trackIndex: 0, clipIndex: 0, player: { clipId: "clip", getStart: () => 2, getEnd: () => 5 } };

describe("Controls keys", () => {
	let edit: Edit;
	let controls: Controls;
	let calls: Call[];

	beforeEach(async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		controls = new Controls(edit);
		await controls.load();
		calls = [];
		const record =
			(name: string, result?: unknown) =>
			(...args: unknown[]) => {
				calls.push([name, ...args]);
				return result;
			};
		jest.spyOn(edit, "play").mockImplementation(record("play"));
		jest.spyOn(edit, "pause").mockImplementation(record("pause"));
		jest.spyOn(edit, "stop").mockImplementation(record("stop"));
		jest.spyOn(edit, "seek").mockImplementation(record("seek"));
		jest.spyOn(edit.actions, "run").mockImplementation(record("run", Promise.resolve()) as never);
		jest.spyOn(edit, "copyClip").mockImplementation(record("copyClip"));
		jest.spyOn(edit, "undo").mockImplementation(record("undo", Promise.resolve()) as never);
		jest.spyOn(edit, "redo").mockImplementation(record("redo", Promise.resolve()) as never);
		edit.playbackTime = 10;
		edit.totalDuration = 30;
	});

	afterEach(() => {
		controls.dispose();
		edit.dispose();
		jest.restoreAllMocks();
	});

	const press = (code: string, init: KeyboardEventInit, target: EventTarget = document): KeyboardEvent => {
		const event = new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init });
		target.dispatchEvent(event);
		return event;
	};

	it.each<[string, string, KeyboardEventInit, { selected?: boolean; playing?: boolean }, Call[], boolean]>([
		["plays", "Space", {}, {}, [["play"]], true],
		["pauses", "Space", {}, { playing: true }, [["pause"]], true],
		["plays with a modifier it doesn't name", "Space", { ctrlKey: true }, {}, [["play"]], true],
		["steps back", "ArrowLeft", {}, {}, [["seek", 10 - 0.05]], false],
		["steps back further", "ArrowLeft", { shiftKey: true }, {}, [["seek", 10 - 0.5]], false],
		["steps back with a modifier it doesn't name", "ArrowLeft", { altKey: true }, {}, [["seek", 10 - 0.05]], false],
		["steps forward", "ArrowRight", {}, {}, [["seek", 10 + 0.05]], false],
		["steps forward further", "ArrowRight", { shiftKey: true }, {}, [["seek", 10 + 0.5]], false],
		["nudges the clip left", "ArrowLeft", {}, { selected: true }, [["run", "clip.move", { clipId: "clip", x: -1, y: 0 }]], true],
		[
			"nudges the clip further left",
			"ArrowLeft",
			{ shiftKey: true },
			{ selected: true },
			[["run", "clip.move", { clipId: "clip", x: -10, y: 0 }]],
			true
		],
		["nudges the clip right", "ArrowRight", {}, { selected: true }, [["run", "clip.move", { clipId: "clip", x: 1, y: 0 }]], true],
		[
			"nudges the clip further right",
			"ArrowRight",
			{ shiftKey: true },
			{ selected: true },
			[["run", "clip.move", { clipId: "clip", x: 10, y: 0 }]],
			true
		],
		["nudges the clip up", "ArrowUp", {}, { selected: true }, [["run", "clip.move", { clipId: "clip", x: 0, y: -1 }]], true],
		["nudges the clip further up", "ArrowUp", { shiftKey: true }, { selected: true }, [["run", "clip.move", { clipId: "clip", x: 0, y: -10 }]], true],
		["nudges the clip down", "ArrowDown", {}, { selected: true }, [["run", "clip.move", { clipId: "clip", x: 0, y: 1 }]], true],
		[
			"nudges the clip further down",
			"ArrowDown",
			{ shiftKey: true },
			{ selected: true },
			[["run", "clip.move", { clipId: "clip", x: 0, y: 10 }]],
			true
		],
		["leaves up to the browser with no clip", "ArrowUp", {}, {}, [], false],
		["leaves down to the browser with no clip", "ArrowDown", {}, {}, [], false],
		["stops", "KeyJ", {}, {}, [["stop"]], false],
		["pauses on K", "KeyK", {}, {}, [["pause"]], false],
		["plays on L", "KeyL", {}, {}, [["play"]], false],
		["plays on L with a modifier it doesn't name", "KeyL", { metaKey: true }, {}, [["play"]], false],
		["steps a frame back", "Comma", {}, {}, [["seek", 10 - 1 / 60]], false],
		["steps a frame forward", "Period", {}, {}, [["seek", 10 + 1 / 60]], false],
		["goes to the start", "Home", {}, {}, [["seek", 0]], true],
		["goes to the start with a clip but no Shift", "Home", {}, { selected: true }, [["seek", 0]], true],
		["goes to the clip's start", "Home", { shiftKey: true }, { selected: true }, [["seek", 2]], true],
		["goes to the start with Shift but no clip", "Home", { shiftKey: true }, {}, [["seek", 0]], true],
		["goes to the end", "End", {}, {}, [["seek", 30]], true],
		["goes to the clip's end", "End", { shiftKey: true }, { selected: true }, [["seek", 5]], true],
		["goes to the end with Shift but no clip", "End", { shiftKey: true }, {}, [["seek", 30]], true],
		["undoes", "KeyZ", { metaKey: true }, {}, [["undo"]], true],
		["undoes with Ctrl", "KeyZ", { ctrlKey: true }, {}, [["undo"]], true],
		["redoes", "KeyZ", { metaKey: true, shiftKey: true }, {}, [["redo"]], true],
		["leaves Z to the browser", "KeyZ", {}, {}, [], false],
		["deletes the clip", "Delete", {}, { selected: true }, [["run", "clip.delete", { clipId: "clip" }]], true],
		["deletes the clip on Backspace", "Backspace", {}, { selected: true }, [["run", "clip.delete", { clipId: "clip" }]], true],
		["leaves Delete to the browser with no clip", "Delete", {}, {}, [], false],
		["copies the clip", "KeyC", { metaKey: true }, { selected: true }, [["copyClip", 0, 0]], true],
		["leaves copy to the browser with no clip", "KeyC", { metaKey: true }, {}, [], false]
	])("%s", (_, code, init, { selected = false, playing = false }, expected, prevented) => {
		jest.spyOn(edit, "getSelectedClipInfo").mockReturnValue(selected ? (selection as never) : null);
		edit.isPlaying = playing;

		const event = press(code, init);

		expect([calls, event.defaultPrevented]).toEqual([expected, prevented]);
	});

	it("leaves Space to a button reached with the keyboard, and plays from one clicked", () => {
		const [reached, clicked] = [true, false].map(focusVisible => {
			const button = document.body.appendChild(document.createElement("button"));
			// jsdom can't tell a click from a key
			button.matches = () => focusVisible;
			button.focus();
			const event = press("Space", {}, button);
			button.remove();
			return event.defaultPrevented;
		});

		expect([reached, clicked, calls]).toEqual([false, true, [["play"]]]);
	});

	it("plays from a clicked button after a switch to another window and back", () => {
		const button = document.body.appendChild(document.createElement("button"));
		const matches = jest.spyOn(button, "matches").mockReturnValue(false);
		button.focus();
		// A key makes a clicked button show its focus, and coming back focuses it again
		matches.mockReturnValue(true);
		window.dispatchEvent(new Event("blur"));
		button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
		press("Space", {}, button);
		button.remove();

		expect(calls).toEqual([["play"]]);
	});

	it("leaves keys typed into a field alone", () => {
		const field = document.body.appendChild(document.createElement("input"));

		const event = press("Space", {}, field);

		expect([calls, event.defaultPrevented]).toEqual([[], false]);
		field.remove();
	});
});
