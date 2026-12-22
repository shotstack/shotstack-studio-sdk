/**
 * @jest-environment jsdom
 */

import { EditorStateStore } from "@core/editor-state";
import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import type { CommandResult } from "@core/commands/types";
import { ACTION_BAR_BUTTON_COUNT, ActionBar, fitsToolbar } from "@timeline/components/action-bar/action-bar";
import { Timeline, type TimelineOptions } from "@timeline/timeline";

import { AssetLoadTracker } from "@core/events/asset-load-tracker";
import { EditEvent } from "@core/events/edit-events";
import { EventEmitter } from "@core/events/event-emitter";
import { sec } from "@core/timing/types";
import { addEditActions, DELETE_DISABLED_REASON } from "@core/edit-actions";

// @ts-expect-error - Jest transforms this via moduleNameMapper to css-inline.js mock
import styles from "../src/styles/index.css?inline";
import contextOf from "./helpers/plugin-context";
import pluginRegistries, { withPluginHost } from "./helpers/plugin-registries";

jest.mock("@core/clipboard/paste-from-clipboard", () => ({ pasteFromClipboard: jest.fn() }));
const mockPaste = jest.mocked(pasteFromClipboard);

type Tier = "compact" | "touch-wide" | "desktop";

const WIDTHS: Record<Tier, number> = { compact: 390, "touch-wide": 1100, desktop: 1280 };

function createEdit() {
	const events = new EventEmitter();
	const config = { timeline: { tracks: [] } };
	const editorState = new EditorStateStore();
	let selected: { trackIndex: number; clipIndex: number } | null = null;
	const edit = {
		events,
		canUndo: false,
		canRedo: false,
		undo: jest.fn().mockResolvedValue({ status: "success" }),
		redo: jest.fn().mockResolvedValue({ status: "success" }),
		/** As the edit keeps it, with the clip's id in the editor state */
		get selected() {
			return selected;
		},
		set selected(place) {
			selected = place;
			editorState.set({ selection: place ? ["clip-1"] : [] });
		},
		player: {},
		getSelectedClipInfo() {
			return this.selected && { ...this.selected, player: this.player };
		},
		duplicateClip: jest.fn().mockResolvedValue(undefined),
		getMoveRefusal: jest.fn().mockReturnValue(null),
		moveClipWithMatte: jest.fn().mockResolvedValue({ status: "success" }),
		splitClip: jest.fn().mockResolvedValue({ status: "success" }),
		getSplitRefusal: jest.fn().mockReturnValue(null),
		trimClipToPlayhead: jest.fn().mockResolvedValue({ status: "success" }),
		getTrimRefusal: jest.fn().mockReturnValue(null),
		deleteClipById: jest.fn().mockResolvedValue({ status: "success" }),
		canDeleteClip: jest.fn().mockReturnValue(true),
		assetLoader: { loadTracker: new AssetLoadTracker() },
		editorState,
		life: new AbortController(),
		...pluginRegistries(),
		getInternalEvents: () => events,
		getResolvedEdit: () => config,
		getEdit: () => config,
		getClipId: () => "clip-1",
		getClipPositionById() {
			return selected && selected.clipIndex >= 0 ? selected : null;
		},
		isClipSelected: () => false,
		selectClip: jest.fn(),
		clearSelection: jest.fn(),
		getClipGenerationState: () => undefined,
		getClipError: () => null,
		getPendingCaptures: () => ({ pending: 0, total: 0, progress: 1 }),
		getClipCaptureProgress: () => null,
		playbackTime: sec(0),
		totalDuration: sec(5),
		isPlaying: false,
		play: jest.fn(),
		pause: jest.fn()
	};
	addEditActions(edit as never);
	return withPluginHost(edit);
}

const changed = (edit: ReturnType<typeof createEdit>) => edit.events.emit(EditEvent.EditChanged, { source: "test", timestamp: 0 });
const buttons = (bar: HTMLElement) => ({
	undo: bar.querySelector<HTMLButtonElement>('[data-action="undo"]')!,
	redo: bar.querySelector<HTMLButtonElement>('[data-action="redo"]')!
});
const status = (bar: HTMLElement) => bar.querySelector<HTMLElement>('[role="status"]')!;

describe("ActionBar", () => {
	let edit: ReturnType<typeof createEdit>;
	let bar: ActionBar;

	beforeEach(() => {
		edit = createEdit();
		bar = new ActionBar(edit as never, contextOf(edit));
		document.body.append(bar.element);
	});

	afterEach(() => {
		bar.dispose();
		jest.useRealTimers();
	});

	it("has Undo and Redo as labelled buttons", () => {
		const { undo, redo } = buttons(bar.element);

		expect([undo.tagName, redo.tagName]).toEqual(["BUTTON", "BUTTON"]);
		expect([undo.type, redo.type]).toEqual(["button", "button"]);
		expect([undo.getAttribute("aria-label"), redo.getAttribute("aria-label")]).toEqual(["Undo", "Redo"]);
		expect(undo.querySelector("svg")).not.toBeNull();
	});

	it("follows the history on every edit change", () => {
		const { undo, redo } = buttons(bar.element);
		expect([undo.getAttribute("aria-disabled"), redo.getAttribute("aria-disabled")]).toEqual(["true", "true"]);

		edit.canUndo = true;
		changed(edit);
		expect([undo.getAttribute("aria-disabled"), redo.getAttribute("aria-disabled")]).toEqual(["false", "true"]);

		edit.canUndo = false;
		edit.canRedo = true;
		changed(edit);
		expect([undo.getAttribute("aria-disabled"), redo.getAttribute("aria-disabled")]).toEqual(["true", "false"]);
	});

	it("reads the history it is created into", () => {
		edit.canUndo = true;
		const late = new ActionBar(edit as never, contextOf(edit));

		expect(buttons(late.element).undo.getAttribute("aria-disabled")).toBe("false");
		late.dispose();
	});

	it("undoes and redoes on a tap when the history allows it", () => {
		const { undo, redo } = buttons(bar.element);
		edit.canUndo = true;
		edit.canRedo = true;
		changed(edit);

		undo.click();
		expect([edit.undo.mock.calls.length, edit.redo.mock.calls.length]).toEqual([1, 0]);
		redo.click();
		expect([edit.undo.mock.calls.length, edit.redo.mock.calls.length]).toEqual([1, 1]);
	});

	it("takes a tap on a disabled button without calling the edit, and keeps the button a real, focusable one", () => {
		const { undo, redo } = buttons(bar.element);
		const registered = jest.fn();
		[undo, redo].forEach(button => button.addEventListener("click", registered));

		undo.click();
		redo.click();

		expect(registered).toHaveBeenCalledTimes(2);
		expect(edit.undo).not.toHaveBeenCalled();
		expect(edit.redo).not.toHaveBeenCalled();
		expect([undo.disabled, redo.disabled]).toEqual([false, false]);
	});

	it("sends Undo, Redo and Play through the actions", () => {
		const heard: string[] = [];
		["edit.undo", "edit.redo", "playback.toggle"].forEach(name =>
			edit.actions.wrap(name, inner => ({
				...inner,
				run: payload => {
					heard.push(name);
					return inner.run(payload);
				}
			}))
		);
		edit.canUndo = true;
		edit.canRedo = true;
		changed(edit);
		const { undo, redo } = buttons(bar.element);

		undo.click();
		redo.click();
		bar.element.querySelector<HTMLButtonElement>('[data-action="play"]')!.click();

		expect(heard).toEqual(["edit.undo", "edit.redo", "playback.toggle"]);
	});

	it("warns, rather than throwing, when an undo fails", async () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		edit.undo.mockRejectedValue(new Error("boom"));
		edit.canUndo = true;
		changed(edit);

		buttons(bar.element).undo.click();
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});

		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it("marks its placement, and leaves the document when hidden", () => {
		bar.setPlacement("bottom");
		expect(bar.element.dataset["placement"]).toBe("bottom");
		expect(bar.element.isConnected).toBe(true);

		bar.setPlacement("hidden");
		expect(bar.element.isConnected).toBe(false);
	});

	describe("announce", () => {
		beforeEach(() => jest.useFakeTimers());

		it("keeps an empty live region rendered while idle", () => {
			expect(status(bar.element)).not.toBeNull();
			expect(status(bar.element).textContent).toBe("");
		});

		it("shows the message for 4 seconds", () => {
			bar.announce("Split the clip");
			expect(status(bar.element).textContent).toBe("Split the clip");

			jest.advanceTimersByTime(3999);
			expect(status(bar.element).textContent).toBe("Split the clip");
			jest.advanceTimersByTime(1);
			expect(status(bar.element).textContent).toBe("");
		});

		it("lets the latest message win and gives it a full 4 seconds", () => {
			bar.announce("first");
			jest.advanceTimersByTime(3000);
			bar.announce("second");

			jest.advanceTimersByTime(1000);
			expect(status(bar.element).textContent).toBe("second");
			jest.advanceTimersByTime(2999);
			expect(status(bar.element).textContent).toBe("second");
			jest.advanceTimersByTime(1);
			expect(status(bar.element).textContent).toBe("");
		});

		it("leaves no timer behind when disposed mid-announcement, and ignores a late one", () => {
			bar.announce("first");
			bar.dispose();

			expect(jest.getTimerCount()).toBe(0);
			expect(bar.element.isConnected).toBe(false);
			expect(status(bar.element).textContent).toBe("");

			bar.announce("late");
			expect(jest.getTimerCount()).toBe(0);
			expect(status(bar.element).textContent).toBe("");
		});
	});

	it("stops following the history once disposed", () => {
		const { undo } = buttons(bar.element);
		bar.dispose();

		edit.canUndo = true;
		changed(edit);

		expect(undo.getAttribute("aria-disabled")).toBe("true");
	});
});

describe("ActionBar clip actions", () => {
	let edit: ReturnType<typeof createEdit>;
	let bar: ActionBar;
	let onTracks: jest.Mock;
	let frames: Map<number, FrameRequestCallback>;
	let nextFrame: number;

	const flush = () => {
		const due = [...frames.values()];
		frames.clear();
		due.forEach(callback => callback(0));
	};
	const select = (trackIndex = 1, clipIndex = 2) => {
		edit.selected = { trackIndex, clipIndex };
		edit.events.emit(EditEvent.ClipSelected, { clip: {}, trackIndex, clipIndex });
		flush();
	};
	const clear = () => {
		edit.selected = null;
		edit.events.emit(EditEvent.SelectionCleared);
		flush();
	};
	const action = (name: string) => bar.element.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
	const shown = () =>
		Array.from(bar.element.querySelectorAll<HTMLButtonElement>("button"))
			.filter(button => !button.hidden)
			.map(button => button.dataset["action"]);
	const settle = () =>
		new Promise<void>(resolve => {
			setTimeout(resolve, 0);
		});

	beforeEach(() => {
		frames = new Map();
		nextFrame = 1;
		jest.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
			frames.set(nextFrame, callback);
			nextFrame += 1;
			return nextFrame - 1;
		});
		jest.spyOn(window, "cancelAnimationFrame").mockImplementation(id => {
			frames.delete(id);
		});
		edit = createEdit();
		edit.playbackTime = sec(4.2);
		onTracks = jest.fn();
		bar = new ActionBar(edit as never, contextOf(edit));
		edit.zoomTargets.add({ toggleTracks: onTracks, masks: () => null } as never);
		document.body.append(bar.element);
	});

	afterEach(() => {
		bar.dispose();
		jest.restoreAllMocks();
		jest.useRealTimers();
	});

	it("shows Undo, Redo and Paste until a clip is selected, and swaps the set as the selection changes", () => {
		expect(shown()).toEqual(["undo", "redo", "paste"]);

		select();
		expect(shown()).toEqual(["undo", "redo", "split", "trim-start", "trim-end", "delete", "more"]);

		clear();
		expect(shown()).toEqual(["undo", "redo", "paste"]);
	});

	it("counts the most buttons it shows at once toward where it fits", () => {
		const unselected = shown().length;
		select();

		expect(Math.max(unselected, shown().length)).toBe(ACTION_BAR_BUTTON_COUNT);
	});

	it("shows the clip actions at once for a bar built over a selection", () => {
		edit.selected = { trackIndex: 0, clipIndex: 0 };
		const late = new ActionBar(edit as never, contextOf(edit));

		expect(Array.from(late.element.querySelectorAll<HTMLButtonElement>("button")).filter(button => !button.hidden)).toHaveLength(
			ACTION_BAR_BUTTON_COUNT
		);
		late.dispose();
	});

	it("moves focus to Undo when a tapped Delete takes its own button away with the selection", () => {
		select();
		action("delete").focus();

		action("delete").click();
		clear();

		expect(document.activeElement).toBe(action("undo"));
	});

	it("leaves focus where it is when the button holding it stays", () => {
		select();
		action("redo").focus();

		clear();

		expect(document.activeElement).toBe(action("redo"));
	});

	it("keeps the status chip out of the row of buttons", () => {
		const row = bar.element.querySelector(".ss-action-buttons")!;

		expect(row.querySelectorAll("button")).toHaveLength(bar.element.querySelectorAll("button").length);
		expect(status(bar.element).parentElement).toBe(bar.element);
	});

	it("treats a selected clip that has left its track as no selection", () => {
		select(1, -1);

		expect(shown()).toEqual(["undo", "redo", "paste"]);
	});

	it.each([
		["split", "Split"],
		["trim-start", "Trim start"],
		["trim-end", "Trim end"],
		["delete", "Delete"],
		["more", "More"],
		["paste", "Paste"]
	])("labels %s", (name, label) => {
		expect(action(name).getAttribute("aria-label")).toBe(label);
		expect(action(name).querySelector(".ss-action-label")!.textContent).toBe(label);
		expect(action(name).querySelector("svg")).not.toBeNull();
	});

	it("labels Undo and Redo too, for the bottom row", () => {
		expect(action("undo").querySelector(".ss-action-label")!.textContent).toBe("Undo");
		expect(action("redo").querySelector(".ss-action-label")!.textContent).toBe("Redo");
	});

	it.each<[string, (target: typeof edit) => jest.Mock, unknown[]]>([
		["split", target => target.splitClip, [1, 2, 4.2]],
		["trim-start", target => target.trimClipToPlayhead, [1, 2, "start", 4.2]],
		["trim-end", target => target.trimClipToPlayhead, [1, 2, "end", 4.2]],
		["delete", target => target.deleteClipById, ["clip-1"]]
	])("%s calls the Edit with the selected clip and the playhead", (name, method, args) => {
		select();

		action(name).click();

		expect(method(edit)).toHaveBeenCalledTimes(1);
		expect(method(edit)).toHaveBeenCalledWith(...args);
	});

	it("acts on the clip selected when the tap lands, not the one selected when the bar last refreshed", () => {
		select(1, 2);
		edit.selected = { trackIndex: 0, clipIndex: 3 };

		action("split").click();

		expect(edit.splitClip).toHaveBeenCalledWith(0, 3, 4.2);
	});

	it("reads the playhead once per tap and uses that one time for the check and the action", () => {
		select();
		let reads = 0;
		Object.defineProperty(edit, "playbackTime", {
			get: () => {
				reads += 1;
				return reads;
			}
		});
		reads = 0;

		action("split").click();

		expect(reads).toBe(1);
		expect(edit.getSplitRefusal).toHaveBeenCalledWith(1, 2, 1);
		expect(edit.splitClip).toHaveBeenCalledWith(1, 2, 1);
	});

	it("sends its clip buttons through the actions, so a plugin that wraps one refuses it with its reason", () => {
		edit.actions.wrap("clip.split", inner => ({ ...inner, can: () => "Locked" }));
		select();

		action("split").click();

		expect([action("split").getAttribute("aria-disabled"), status(bar.element).textContent, edit.splitClip.mock.calls.length]).toEqual([
			"true",
			"Locked",
			0
		]);
	});

	it("announces the planner's reason for a refused Split, and leaves the edit alone", () => {
		edit.getSplitRefusal.mockReturnValue("Split after the text animation finishes");
		select();

		action("split").click();

		expect(status(bar.element).textContent).toBe("Split after the text animation finishes");
		expect(edit.getSplitRefusal).toHaveBeenLastCalledWith(1, 2, 4.2);
		expect(edit.splitClip).not.toHaveBeenCalled();
	});

	it.each<["trim-start" | "trim-end", "start" | "end"]>([
		["trim-start", "start"],
		["trim-end", "end"]
	])("announces the reason for a refused %s, and leaves the edit alone", (name, edge) => {
		edit.getTrimRefusal.mockImplementation((_track: number, _clip: number, requested: string) =>
			requested === edge ? "Move the playhead inside the clip" : null
		);
		select();

		action(name).click();

		expect(status(bar.element).textContent).toBe("Move the playhead inside the clip");
		expect(edit.getTrimRefusal).toHaveBeenLastCalledWith(1, 2, edge, 4.2);
		expect(edit.trimClipToPlayhead).not.toHaveBeenCalled();
	});

	it("announces why the last clip can't be deleted, and leaves the edit alone", () => {
		edit.canDeleteClip.mockReturnValue(false);
		select();

		action("delete").click();

		expect(status(bar.element).textContent).toBe("Can't delete the only clip on the timeline");
		expect(status(bar.element).textContent).toBe(DELETE_DISABLED_REASON);
		expect(edit.deleteClipById).not.toHaveBeenCalled();
	});

	it("announces the message of an action the Edit refused after the check passed, and nothing for one that worked", async () => {
		edit.deleteClipById.mockResolvedValue({ status: "noop", message: "Cannot delete the last clip" });
		select();

		action("split").click();
		await settle();
		expect(status(bar.element).textContent).toBe("");

		action("delete").click();
		await settle();
		expect(status(bar.element).textContent).toBe("Cannot delete the last clip");
	});

	it("warns, rather than throwing, when an action fails", async () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		edit.splitClip.mockRejectedValue(new Error("boom"));
		select();

		action("split").click();
		await settle();

		expect(warn).toHaveBeenCalledTimes(1);
	});

	describe("More", () => {
		const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]');
		const item = (name: string) => menu()!.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
		const open = () => {
			select();
			action("more").click();
		};
		const moves: [string, object][] = [
			["nudge-left", { kind: "nudge", direction: -1 }],
			["nudge-right", { kind: "nudge", direction: 1 }],
			["move-up", { kind: "track", direction: -1 }],
			["move-down", { kind: "track", direction: 1 }]
		];

		afterEach(() => {
			mockPaste.mockReset();
			document.body.innerHTML = "";
		});

		it("opens a menu of its items when tapped, and closes it when tapped again", () => {
			open();

			expect(Array.from(menu()!.querySelectorAll("[data-action]")).map(el => [(el as HTMLElement).dataset["action"], el.textContent])).toEqual([
				["duplicate", "Duplicate"],
				["paste", "Paste"],
				["nudge-left", "Nudge left"],
				["nudge-right", "Nudge right"],
				["move-up", "Move up a track"],
				["move-down", "Move down a track"]
			]);
			expect(action("more").getAttribute("aria-expanded")).toBe("true");

			action("more").click();
			expect(menu()).toBeNull();
		});

		it("duplicates the selected clip, and closes", () => {
			open();

			item("duplicate").click();

			expect(edit.duplicateClip).toHaveBeenCalledWith(1, 2);
			expect(menu()).toBeNull();
		});

		it.each(moves)("asks the Edit whether %s is possible, then makes the move, for the selected clip", (name, move) => {
			open();

			item(name).click();

			expect(edit.getMoveRefusal).toHaveBeenLastCalledWith(1, 2, move);
			expect(edit.moveClipWithMatte).toHaveBeenCalledWith(1, 2, move);
		});

		it.each(["duplicate", "paste", "move-up", "move-down", "nudge-left", "nudge-right"])(
			"after choosing %s the menu stays open only for a nudge",
			name => {
				mockPaste.mockResolvedValue({ status: "success" });
				open();

				item(name).click();

				expect(menu() !== null).toBe(name.startsWith("nudge"));
			}
		);

		it("announces why a move can't be made, keeps the menu open for a nudge, and leaves the edit alone", () => {
			edit.getMoveRefusal.mockReturnValue("This clip is already at the start");
			open();

			item("nudge-left").click();

			expect(status(bar.element).textContent).toBe("This clip is already at the start");
			expect(edit.moveClipWithMatte).not.toHaveBeenCalled();
			expect(menu()).not.toBeNull();
		});

		it("announces what the Edit refused after the check passed", async () => {
			edit.moveClipWithMatte.mockResolvedValue({ status: "noop", message: "There's no room to move this clip" });
			open();

			item("move-up").click();
			await settle();

			expect(status(bar.element).textContent).toBe("There's no room to move this clip");
		});

		it("sends Duplicate and the moves through the actions, so a plugin that wraps one dims it", () => {
			["clip.duplicate", "clip.stepTrack"].forEach(name => edit.actions.wrap(name, inner => ({ ...inner, can: () => "Locked" })));
			open();

			expect(["duplicate", ...moves.map(([name]) => name)].filter(name => item(name).getAttribute("aria-disabled") === "true")).toEqual([
				"duplicate",
				"move-up",
				"move-down"
			]);
		});

		it("dims the moves the Edit refuses as it opens, and follows them while it is open", () => {
			edit.getMoveRefusal.mockImplementation((_t: number, _c: number, move: { kind: string; direction: number }) =>
				move.kind === "nudge" && move.direction < 0 ? "This clip is already at the start" : null
			);
			open();
			const dimmed = () => ["duplicate", "paste", ...moves.map(([name]) => name)].filter(name => item(name).getAttribute("aria-disabled") === "true");
			expect(dimmed()).toEqual(["nudge-left"]);

			edit.getMoveRefusal.mockReturnValue("There's no room to move this clip");
			edit.events.emit(EditEvent.EditChanged, { source: "test", timestamp: 0 });
			flush();
			expect(dimmed()).toEqual(moves.map(([name]) => name));
		});

		it("acts on a dimmed item once its move has become possible", () => {
			edit.getMoveRefusal.mockReturnValue("There's no room to move this clip");
			open();
			edit.getMoveRefusal.mockReturnValue(null);

			item("move-down").click();

			expect(edit.moveClipWithMatte).toHaveBeenCalledTimes(1);
		});

		it("stays open across two nudges with a matte selected, as each move reselects the matte", async () => {
			edit.player = { playerType: "luma" };
			edit.moveClipWithMatte.mockImplementation(async () => {
				edit.events.emit(EditEvent.ClipSelected, { clip: {}, trackIndex: 1, clipIndex: 2 });
				return { status: "success" };
			});
			open();

			item("nudge-right").click();
			await settle();
			flush();
			item("nudge-right").click();
			await settle();
			flush();

			expect(edit.moveClipWithMatte).toHaveBeenCalledTimes(2);
			expect(menu()).not.toBeNull();
		});

		it("stays open while the clip it was opened for is reselected, as a move does, and closes for another clip or none", () => {
			open();
			edit.events.emit(EditEvent.ClipSelected, { clip: {}, trackIndex: 1, clipIndex: 0 });
			flush();
			expect(menu()).not.toBeNull();

			edit.editorState.set({ selection: ["clip-2"] });
			edit.events.emit(EditEvent.ClipSelected, { clip: {}, trackIndex: 1, clipIndex: 0 });
			flush();
			expect(menu()).toBeNull();

			open();
			clear();
			expect(menu()).toBeNull();
		});

		it("closes when its placement changes or it is disposed", () => {
			open();
			bar.setPlacement("toolbar");
			expect(menu()).toBeNull();

			open();
			bar.dispose();
			expect(menu()).toBeNull();
		});
	});

	describe("Use as mask", () => {
		let masks: { getMaskRefusal: jest.Mock; pickMask: jest.Mock };
		const menuItems = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="menu"] [data-action]'), el => el.dataset["action"]);
		const choose = () => {
			select();
			action("more").click();
			document.body.querySelector<HTMLButtonElement>('[role="menu"] [data-action="use-as-mask"]')!.click();
		};
		const prompt = () => bar.element.querySelector(".ss-action-prompt")!;

		beforeEach(() => {
			masks = {
				getMaskRefusal: jest.fn(),
				pickMask: jest.fn((clipId: string | null) => edit.editorState.set({ maskPick: clipId }))
			};
			edit.zoomTargets.add({ masks: () => masks } as never);
		});

		afterEach(() => {
			document.body.innerHTML = "";
		});

		it("is offered last, only when the controller has a clip for the selected one to mask, asked as More opens", () => {
			select();
			expect(masks.getMaskRefusal).not.toHaveBeenCalled();

			action("more").click();
			expect(masks.getMaskRefusal).toHaveBeenCalledWith("clip-1");
			expect(menuItems().pop()).toBe("use-as-mask");

			action("more").click();
			masks.getMaskRefusal.mockReturnValue("No clip here can take a mask");
			action("more").click();
			expect(menuItems()).not.toContain("use-as-mask");
		});

		it("swaps the buttons for the prompt and a focused Cancel while picking, and puts them back when the pick ends", () => {
			choose();

			expect(masks.pickMask).toHaveBeenCalledWith("clip-1");
			expect(bar.element.hasAttribute("data-picking")).toBe(true);
			expect([prompt().textContent, prompt().getAttribute("role")]).toEqual(["Choose the clip to mask", "status"]);
			expect(shown()).toContain("cancel");
			expect(document.activeElement).toBe(action("cancel"));
			expect(document.getElementById(action("cancel").getAttribute("aria-describedby")!)).toBe(prompt());

			edit.editorState.set({ maskPick: null });

			expect(bar.element.hasAttribute("data-picking")).toBe(false);
			expect(prompt().textContent).toBe("");
			expect(shown()).not.toContain("cancel");
		});

		it("ends the pick on Cancel, and when the bar is hidden", () => {
			choose();
			action("cancel").click();
			expect(masks.pickMask.mock.calls).toEqual([["clip-1"], [null]]);
			expect(bar.element.hasAttribute("data-picking")).toBe(false);

			choose();
			bar.setPlacement("hidden");
			expect(masks.pickMask.mock.calls).toEqual([["clip-1"], [null], ["clip-1"], [null]]);
		});
	});

	describe("Paste", () => {
		const fromMenu = () => {
			select();
			action("more").click();
			return document.body.querySelector<HTMLButtonElement>('[role="menu"] [data-action="paste"]')!;
		};
		const taps: [string, () => HTMLButtonElement][] = [
			["the button shown with nothing selected", () => action("paste")],
			["the More menu item", fromMenu]
		];

		afterEach(() => {
			mockPaste.mockReset();
			document.body.innerHTML = "";
		});

		it("closes the menu it was chosen from", () => {
			mockPaste.mockResolvedValue({ status: "success" });

			fromMenu().click();

			expect(document.body.querySelector('[role="menu"]')).toBeNull();
		});

		describe.each(taps)("from %s", (_label, target) => {
			it("reads the clipboard in the tap itself, and says nothing when something was pasted", async () => {
				mockPaste.mockResolvedValue({ status: "success" });

				target().click();

				expect(mockPaste).toHaveBeenCalledTimes(1);
				await settle();
				expect(status(bar.element).textContent).toBe("");
			});

			it("announces why nothing was pasted, and warns when pasting fails", async () => {
				const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
				mockPaste.mockResolvedValueOnce({ status: "noop", message: "Nothing to paste" });
				target().click();
				await settle();
				expect(status(bar.element).textContent).toBe("Nothing to paste");

				mockPaste.mockResolvedValueOnce({ status: "noop", message: "Locked by Acme" });
				target().click();
				await settle();
				expect(status(bar.element).textContent).toBe("Locked by Acme");

				mockPaste.mockRejectedValueOnce(new Error("denied"));
				target().click();
				await settle();
				expect(warn).toHaveBeenCalledTimes(1);
			});

			it("ignores a second Paste while one is still reading the clipboard", async () => {
				let finish!: (result: CommandResult) => void;
				mockPaste.mockResolvedValue({ status: "success" });
				mockPaste.mockReturnValueOnce(
					new Promise<CommandResult>(resolve => {
						finish = resolve;
					})
				);
				target().click();
				target().click();
				expect(mockPaste).toHaveBeenCalledTimes(1);

				finish({ status: "success" });
				await settle();
				target().click();
				expect(mockPaste).toHaveBeenCalledTimes(2);
			});

			it("stops a paste still reading once the bar is disposed", () => {
				mockPaste.mockResolvedValue({ status: "success" });
				target().click();
				const isCancelled = mockPaste.mock.calls[0][1];

				expect(isCancelled()).toBe(false);
				bar.dispose();
				expect(isCancelled()).toBe(true);
			});
		});
	});

	describe("which actions look available", () => {
		it("dims what the planners refuse at the next frame, and undims it when they stop", () => {
			select();
			expect(action("split").getAttribute("aria-disabled")).toBe("false");

			edit.getSplitRefusal.mockReturnValue("Move the playhead inside the clip");
			edit.canDeleteClip.mockReturnValue(false);
			edit.events.emit(EditEvent.EditChanged, { source: "test", timestamp: 0 });
			expect(action("split").getAttribute("aria-disabled")).toBe("false");
			flush();
			expect(["split", "trim-start", "trim-end", "delete"].map(name => action(name).getAttribute("aria-disabled"))).toEqual([
				"true",
				"false",
				"false",
				"true"
			]);

			edit.getSplitRefusal.mockReturnValue(null);
			edit.getTrimRefusal.mockReturnValue("Move the playhead inside the clip");
			edit.canDeleteClip.mockReturnValue(true);
			edit.events.emit(EditEvent.EditChanged, { source: "test", timestamp: 0 });
			flush();
			expect(["split", "trim-start", "trim-end", "delete"].map(name => action(name).getAttribute("aria-disabled"))).toEqual([
				"false",
				"true",
				"true",
				"false"
			]);
		});

		it("asks the planners about the playhead as it is at that frame", () => {
			select();
			edit.getSplitRefusal.mockClear();
			edit.getTrimRefusal.mockClear();
			edit.playbackTime = sec(7);

			edit.events.emit(EditEvent.PlaybackPause);
			flush();

			expect(edit.getSplitRefusal).toHaveBeenCalledWith(1, 2, 7);
			expect(edit.getTrimRefusal).toHaveBeenCalledWith(1, 2, "start", 7);
			expect(edit.getTrimRefusal).toHaveBeenCalledWith(1, 2, "end", 7);
		});

		it("acts on a dimmed button once its action has become valid", () => {
			edit.getSplitRefusal.mockReturnValue("Move the playhead inside the clip");
			select();
			expect(action("split").getAttribute("aria-disabled")).toBe("true");

			edit.getSplitRefusal.mockReturnValue(null);
			action("split").click();

			expect(edit.splitClip).toHaveBeenCalledWith(1, 2, 4.2);
			expect(status(bar.element).textContent).toBe("");
		});

		it("announces the reason as it is at the tap, not as it was when the button was dimmed", () => {
			edit.getSplitRefusal.mockReturnValue("Move the playhead inside the clip");
			select();

			edit.getSplitRefusal.mockReturnValue("Another clip is linked to this one");
			action("split").click();

			expect(status(bar.element).textContent).toBe("Another clip is linked to this one");
			expect(edit.splitClip).not.toHaveBeenCalled();
		});

		it.each([EditEvent.ClipSelected, EditEvent.SelectionCleared, EditEvent.EditChanged, EditEvent.PlaybackPause, EditEvent.PlaybackPlay])(
			"recomputes once, on the next frame, after %s",
			name => {
				select();
				edit.getSplitRefusal.mockClear();

				edit.events.emit(name as never);
				expect(edit.getSplitRefusal).not.toHaveBeenCalled();
				expect(frames.size).toBe(1);
				flush();

				expect(edit.getSplitRefusal).toHaveBeenCalledTimes(1);
			}
		);

		it("folds a burst of events, such as a scrub's seeks, into one recompute", () => {
			select();
			edit.getSplitRefusal.mockClear();

			for (let i = 0; i < 50; i += 1) edit.events.emit(EditEvent.PlaybackPause);
			edit.events.emit(EditEvent.EditChanged, { source: "test", timestamp: 0 });
			expect(frames.size).toBe(1);
			flush();

			expect(edit.getSplitRefusal).toHaveBeenCalledTimes(1);
		});

		it("does no planning, and schedules nothing, with no clip selected", () => {
			jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
			edit.isPlaying = true;

			[EditEvent.EditChanged, EditEvent.PlaybackPause, EditEvent.PlaybackPlay, EditEvent.SelectionCleared].forEach(name =>
				edit.events.emit(name as never)
			);
			flush();
			frames.clear();
			jest.advanceTimersByTime(2000);

			expect(frames.size).toBe(0);
			[edit.getSplitRefusal, edit.getTrimRefusal, edit.canDeleteClip].forEach(planner => expect(planner).not.toHaveBeenCalled());
		});

		describe("while playing", () => {
			beforeEach(() => {
				jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
				select();
				edit.getSplitRefusal.mockClear();
			});

			it("recomputes every 250 ms, and stops when playback does", () => {
				edit.isPlaying = true;
				edit.events.emit(EditEvent.PlaybackPlay);
				flush();
				edit.getSplitRefusal.mockClear();

				jest.advanceTimersByTime(249);
				expect(frames.size).toBe(0);
				jest.advanceTimersByTime(1);
				expect(frames.size).toBe(1);
				flush();
				jest.advanceTimersByTime(750);
				flush();
				expect(edit.getSplitRefusal).toHaveBeenCalledTimes(2);

				edit.isPlaying = false;
				edit.events.emit(EditEvent.PlaybackPause);
				flush();
				frames.clear();
				jest.advanceTimersByTime(2000);
				expect(frames.size).toBe(0);
				expect(jest.getTimerCount()).toBe(0);
			});

			it("keeps one timer through a repeated play", () => {
				edit.events.emit(EditEvent.PlaybackPlay);
				edit.events.emit(EditEvent.PlaybackPlay);

				expect(jest.getTimerCount()).toBe(1);
			});
		});
	});

	it("leaves no frame, timer or listener behind when disposed mid-playback", () => {
		jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
		select();
		edit.events.emit(EditEvent.PlaybackPlay);
		edit.events.emit(EditEvent.EditChanged, { source: "test", timestamp: 0 });
		expect(frames.size).toBe(1);

		bar.dispose();
		expect(frames.size).toBe(0);
		expect(jest.getTimerCount()).toBe(0);

		[EditEvent.ClipSelected, EditEvent.SelectionCleared, EditEvent.EditChanged, EditEvent.PlaybackPause, EditEvent.PlaybackPlay].forEach(name =>
			edit.events.emit(name as never)
		);
		expect(frames.size).toBe(0);
	});

	describe("folded", () => {
		const time = () => bar.element.querySelector(".ss-action-time")!.textContent;
		const tracks = () => action("tracks");

		it("shows Play and the time only while folded", () => {
			expect(shown()).toEqual(["undo", "redo", "paste"]);

			bar.setFolded(true);
			expect(shown()).toEqual(["undo", "redo", "play", "paste"]);
			expect(time()).toBe("00:04.2 / 00:05.0");

			bar.setFolded(false);
			expect(shown()).toEqual(["undo", "redo", "paste"]);
		});

		it("plays and pauses, and says which the button will do", () => {
			bar.setFolded(true);
			expect([action("play").getAttribute("aria-label"), action("play").querySelector(".ss-action-label")!.textContent]).toEqual(["Play", "Play"]);

			action("play").click();
			expect(edit.play).toHaveBeenCalledTimes(1);

			edit.isPlaying = true;
			edit.events.emit(EditEvent.PlaybackPlay);
			flush();
			expect(action("play").getAttribute("aria-label")).toBe("Pause");

			action("play").click();
			expect(edit.pause).toHaveBeenCalledTimes(1);
		});

		it("follows a seek, which pauses, and ticks the time while playing with nothing selected", () => {
			jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
			bar.setFolded(true);

			edit.playbackTime = sec(1);
			edit.events.emit(EditEvent.PlaybackPause);
			flush();
			expect(time()).toBe("00:01.0 / 00:05.0");

			edit.isPlaying = true;
			edit.events.emit(EditEvent.PlaybackPlay);
			edit.playbackTime = sec(2.5);
			jest.advanceTimersByTime(250);
			flush();
			expect(time()).toBe("00:02.5 / 00:05.0");
		});

		it("does not read the time while unfolded", () => {
			jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
			edit.events.emit(EditEvent.PlaybackPlay);
			edit.playbackTime = sec(3);
			jest.advanceTimersByTime(250);
			flush();

			expect(frames.size).toBe(0);
			expect(time()).toBe("");
		});

		it("moves focus to Undo when it takes away the button that held it", () => {
			bar.setFolded(true);
			bar.setTracksToggle("show");
			action("play").focus();
			bar.setFolded(false);
			expect(document.activeElement).toBe(action("undo"));

			tracks().focus();
			bar.setTracksToggle("hidden");
			expect(document.activeElement).toBe(action("undo"));
		});

		it("toggles Tracks between hidden, show and hide, calling its handler", () => {
			expect(tracks().hidden).toBe(true);

			bar.setTracksToggle("show");
			expect([tracks().hidden, tracks().getAttribute("aria-label"), tracks().getAttribute("aria-expanded")]).toEqual([false, "Show tracks", "false"]);
			expect(tracks().querySelector(".ss-action-label")!.textContent).toBe("Tracks");

			bar.setTracksToggle("hide");
			expect([tracks().hidden, tracks().getAttribute("aria-label"), tracks().getAttribute("aria-expanded")]).toEqual([false, "Hide tracks", "true"]);
			expect(tracks().querySelector(".ss-action-label")!.textContent).toBe("Hide tracks");

			edit.editorState.set({ folded: true });
			tracks().click();
			expect(onTracks).toHaveBeenCalledTimes(1);

			bar.setTracksToggle("hidden");
			expect(tracks().hidden).toBe(true);
		});

		it("adds no listener for any of it", () => {
			const subscribe = jest.spyOn(edit.events, "on");

			bar.setFolded(true);
			bar.setTracksToggle("show");
			bar.setFolded(false);

			expect(subscribe).not.toHaveBeenCalled();
		});
	});
});

describe("fitsToolbar", () => {
	it.each([
		[true, 44],
		[false, 28]
	])("by default needs room for every button the bar can show (coarse %s)", (coarse, size) => {
		const bar = ACTION_BAR_BUTTON_COUNT * size + (ACTION_BAR_BUTTON_COUNT - 1) * 8;

		expect(fitsToolbar(2 * (bar + 160) - 1, coarse)).toBe(false);
		expect(fitsToolbar(2 * (bar + 160), coarse)).toBe(true);
	});

	// The numbers it works from are the stylesheet's: the toolbar's 12px padding, the 576px container query, the
	// left section's calc(50% - 160px) cap, the buttons' 8px gap and their 28px and 44px sizes.
	it("works from the stylesheet's own numbers", () => {
		expect(styles).toMatch(/@container ss-toolbar \(max-width: 576px\)/);
		expect(styles).toMatch(/\.ss-timeline-toolbar \{[^}]*padding: 12px;/);
		expect(styles).toMatch(/\.ss-toolbar-section:first-child \{[^}]*max-width: calc\(50% - 160px\);/);
		expect(styles).toMatch(/\.ss-action-buttons \{[^}]*gap: 8px;/);
		expect(styles).toMatch(/\.ss-toolbar-btn \{[^}]*width: 28px;/);
		expect(styles).toMatch(/@media \(pointer: coarse\) \{\s*\.ss-action-bar \.ss-toolbar-btn \{[^}]*width: 44px;/);
	});
});

describe("Timeline action bar", () => {
	let coarse: boolean;
	let width: number;
	let layoutHeight: number;
	let containerHeight: number;
	let pointerListeners: Set<() => void>;
	let landscapeListeners: Set<() => void>;
	let observers: { callback: ResizeObserverCallback; observe: jest.Mock; disconnect: jest.Mock }[];
	let mounted: { timeline: Timeline; container: HTMLElement }[];

	const resizeContainer = () => observers.forEach(({ callback }) => callback([], {} as ResizeObserver));

	beforeEach(() => {
		coarse = true;
		width = WIDTHS["touch-wide"];
		layoutHeight = 800;
		containerHeight = 300;
		pointerListeners = new Set();
		landscapeListeners = new Set();
		observers = [];
		mounted = [];

		// jsdom lays nothing out, so the toolbar is as wide as the container is told to be
		jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function toolbarRect(this: Element) {
			return (this.classList.contains("ss-timeline-header") ? { width, height: 64 } : { width: 0, height: 0 }) as DOMRect;
		});

		window.matchMedia = jest.fn(
			(media: string) =>
				({
					media,
					get matches() {
						return media === "(pointer: coarse)" && coarse;
					},
					addEventListener: (_: string, listener: () => void) =>
						(media === "(orientation: landscape)" ? landscapeListeners : pointerListeners).add(listener),
					removeEventListener: (_: string, listener: () => void) =>
						(media === "(orientation: landscape)" ? landscapeListeners : pointerListeners).delete(listener)
				}) as unknown as MediaQueryList
		);
		global.ResizeObserver = class {
			observe = jest.fn();

			unobserve = jest.fn();

			disconnect = jest.fn();

			constructor(callback: ResizeObserverCallback) {
				observers.push({ callback, observe: this.observe, disconnect: this.disconnect });
			}
		} as unknown as typeof ResizeObserver;
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => layoutHeight });
	});

	afterEach(() => {
		mounted.forEach(({ timeline, container }) => {
			if (timeline.element.isConnected) timeline.dispose();
			container.remove();
		});
		jest.restoreAllMocks();
	});

	async function mount(tier: Tier, options?: TimelineOptions, toolbarWidth = WIDTHS[tier]) {
		coarse = tier !== "desktop";
		width = toolbarWidth;
		const edit = createEdit();
		const container = document.createElement("div");
		// An inline height is what a host's own style or the timeline wrote, so it wins over the host's layout
		container.getBoundingClientRect = () => ({ width, height: parseFloat(container.style.height) || containerHeight }) as DOMRect;
		document.body.append(container);
		const timeline = new Timeline(edit as never, container, options);
		await timeline.load();
		mounted.push({ timeline, container });
		return { edit, timeline, container };
	}

	const setTier = (tier: Tier) => {
		coarse = tier !== "desktop";
		width = WIDTHS[tier];
		pointerListeners.forEach(listener => listener());
		resizeContainer();
	};

	/** Where the bar sits: the timeline's own bottom row, the toolbar's left section, or nowhere */
	function where(timeline: Timeline): "bottom" | "toolbar" | "none" {
		const bars = timeline.element.querySelectorAll(".ss-action-bar");
		if (bars.length === 0) return "none";
		const [bar] = Array.from(bars);
		if (bars.length === 1 && timeline.element.lastElementChild?.contains(bar)) return "bottom";
		if (bars.length === 1 && timeline.element.querySelector(".ss-timeline-toolbar .ss-toolbar-section:first-child")?.contains(bar)) return "toolbar";
		throw new Error(`Unexpected action bar position among ${bars.length}`);
	}

	it.each<[Tier, NonNullable<TimelineOptions["actionBar"]>, "bottom" | "toolbar" | "none"]>([
		["compact", "auto", "bottom"],
		["compact", "always", "bottom"],
		["compact", "never", "none"],
		["touch-wide", "auto", "toolbar"],
		["touch-wide", "always", "toolbar"],
		["touch-wide", "never", "none"],
		["desktop", "auto", "none"],
		["desktop", "always", "toolbar"],
		["desktop", "never", "none"]
	])("puts the bar for a %s layout with actionBar %s at: %s", async (tier, actionBar, expected) => {
		const { timeline } = await mount(tier, { actionBar });

		expect(where(timeline)).toBe(expected);
	});

	it("defaults to auto", async () => {
		const { timeline } = await mount("compact");

		expect(where(timeline)).toBe("bottom");
	});

	it("moves one element between tiers, without rebuilding it", async () => {
		const { timeline, container } = await mount("compact");
		const bar = timeline.element.querySelector(".ss-action-bar")!;

		setTier("touch-wide");
		expect(where(timeline)).toBe("toolbar");
		expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);

		setTier("desktop");
		expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(0);
		expect(bar.isConnected).toBe(false);

		setTier("compact");
		expect(where(timeline)).toBe("bottom");
		expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);
		expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(1);
	});

	describe("action bar mark", () => {
		const mark = (timeline: Timeline) => timeline.element.getAttribute("data-ss-action-bar");

		it("says where the bar sits, through every tier change", async () => {
			const { timeline } = await mount("compact");
			expect(mark(timeline)).toBe("bottom");

			setTier("touch-wide");
			expect(mark(timeline)).toBe("toolbar");

			setTier("desktop");
			expect(mark(timeline)).toBeNull();

			setTier("compact");
			expect(mark(timeline)).toBe("bottom");
		});

		it("marks a desktop timeline only when the bar is always shown", async () => {
			expect(mark((await mount("desktop", { actionBar: "always" })).timeline)).toBe("toolbar");
			expect(mark((await mount("desktop", { actionBar: "auto" })).timeline)).toBeNull();
		});

		it("is never written for never, whatever the tier", async () => {
			const { timeline } = await mount("compact", { actionBar: "never" });
			expect(mark(timeline)).toBeNull();

			(["touch-wide", "desktop", "compact"] as const).forEach(tier => {
				setTier(tier);
				expect(mark(timeline)).toBeNull();
			});
		});

		it("is cleared on dispose", async () => {
			const { timeline } = await mount("compact");

			timeline.dispose();

			expect(mark(timeline)).toBeNull();
		});
	});

	describe("toolbar fit", () => {
		it("puts a 640px touch-wide bar in the bottom row, where all its buttons fit", async () => {
			const { timeline } = await mount("touch-wide", undefined, 640);

			expect(where(timeline)).toBe("bottom");
		});

		it("moves one element as the toolbar crosses the threshold, leaving it be otherwise", async () => {
			const { timeline, container } = await mount("desktop", { actionBar: "always" }, 900);
			const bar = timeline.element.querySelector<HTMLElement>(".ss-action-bar")!;
			expect(where(timeline)).toBe("toolbar");

			width = 560;
			resizeContainer();
			expect(where(timeline)).toBe("bottom");
			expect(bar.dataset["placement"]).toBe("bottom");

			width = 900;
			resizeContainer();
			expect(where(timeline)).toBe("toolbar");
			expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);
			expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(1);
		});

		it("keeps a focused button focused through a resize that moves nothing", async () => {
			const { timeline } = await mount("touch-wide");
			const { undo } = buttons(timeline.element);
			undo.focus();

			width = 1101;
			resizeContainer();

			expect(document.activeElement).toBe(undo);
		});

		it("disconnects its toolbar observer on dispose", async () => {
			const { timeline } = await mount("touch-wide");
			const toolbar = timeline.element.querySelector(".ss-timeline-header");
			const observer = observers.find(({ observe }) => observe.mock.calls.some(([target]) => target === toolbar))!;
			expect(observer).toBeDefined();
			expect(observer.disconnect).not.toHaveBeenCalled();

			timeline.dispose();

			expect(observer.disconnect).toHaveBeenCalledTimes(1);
		});

		it("observes nothing for a desktop layout that shows no bar", async () => {
			await mount("desktop");

			expect(observers.flatMap(({ observe }) => observe.mock.calls.map(([target]) => (target as Element).className))).not.toContain(
				"ss-timeline-header"
			);
		});
	});

	it("builds the bar when a desktop layout turns touch, and not before", async () => {
		const { timeline, edit } = await mount("desktop");
		const subscribe = jest.spyOn(edit.events, "on");
		expect(where(timeline)).toBe("none");

		setTier("compact");

		expect(where(timeline)).toBe("bottom");
		expect(subscribe).toHaveBeenCalledWith(EditEvent.EditChanged, expect.any(Function));
	});

	it("leaves a desktop timeline exactly as it is without a bar: no element, and nothing listening", async () => {
		const withAuto = await mount("desktop", { actionBar: "auto" });
		const never = await mount("desktop", { actionBar: "never" });

		expect(withAuto.timeline.element.outerHTML).toBe(never.timeline.element.outerHTML);
		expect(withAuto.timeline.element.querySelector("[class*='ss-action']")).toBeNull();
	});

	it("builds no bar and adds no history listener of its own for never", async () => {
		const edit = createEdit();
		const subscribe = jest.spyOn(edit.events, "on");
		const container = document.createElement("div");
		container.getBoundingClientRect = () => ({ width: WIDTHS.compact, height: 300 }) as DOMRect;
		const timeline = new Timeline(edit as never, container, { actionBar: "never" });
		mounted.push({ timeline, container });
		await timeline.load();
		setTier("touch-wide");

		expect(container.querySelector("[class*='ss-action']")).toBeNull();
		// The timeline's own undo reveal listens once; a bar would add two more
		expect(subscribe.mock.calls.filter(([name]) => name === EditEvent.EditChanged)).toHaveLength(1);
	});

	it("follows the history through the timeline's own edit", async () => {
		const { timeline, edit } = await mount("compact");
		const { undo } = buttons(timeline.element);
		expect(undo.getAttribute("aria-disabled")).toBe("true");

		edit.canUndo = true;
		changed(edit);
		undo.click();

		expect(edit.undo).toHaveBeenCalledTimes(1);
	});

	it("leaves nothing mounted or listening after dispose", async () => {
		const { timeline, edit, container } = await mount("compact");
		const bar = timeline.element.querySelector<HTMLElement>(".ss-action-bar")!;
		const subscribe = jest.spyOn(edit.events, "on");

		timeline.dispose();
		setTier("touch-wide");
		edit.canUndo = true;
		changed(edit);

		expect(container.querySelector(".ss-action-bar")).toBeNull();
		expect(subscribe).not.toHaveBeenCalled();
		expect(buttons(bar).undo.getAttribute("aria-disabled")).toBe("true");
	});

	it("builds a fresh bar when loaded again after a dispose", async () => {
		const { timeline, container } = await mount("compact");
		const first = timeline.element.querySelector(".ss-action-bar");

		timeline.dispose();
		await timeline.load();

		expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(1);
		expect(container.querySelector(".ss-action-bar")).not.toBe(first);
	});

	describe("fold", () => {
		const folded = (timeline: Timeline) => timeline.element.hasAttribute("data-ss-folded");
		const control = (timeline: Timeline, name: string) =>
			timeline.element.querySelector<HTMLButtonElement>(`.ss-action-bar [data-action="${name}"]`)!;
		const visible = (timeline: Timeline) => ["play", "tracks"].filter(name => !control(timeline, name).hidden);
		const flipOrientation = () => landscapeListeners.forEach(listener => listener());
		const { innerHeight } = window;

		afterEach(() => {
			window.innerHeight = innerHeight;
		});

		it.each<[Tier, number, boolean]>([
			["compact", 105, true],
			["compact", 211, true],
			["compact", 212, false],
			["compact", 300, false],
			["touch-wide", 105, false],
			["desktop", 105, false]
		])("a %s timeline in a %ipx container folds: %s", async (tier, height, expected) => {
			containerHeight = height;

			expect((await mount(tier)).timeline.element.hasAttribute("data-ss-folded")).toBe(expected);
		});

		it("does not fold with no bar to carry the transport, or before the container has a height", async () => {
			containerHeight = 105;
			expect(folded((await mount("compact", { actionBar: "never" })).timeline)).toBe(false);

			containerHeight = 0;
			expect(folded((await mount("compact")).timeline)).toBe(false);
		});

		it("follows the container's height and the tier, and clears with the timeline", async () => {
			const { timeline } = await mount("compact");
			expect(folded(timeline)).toBe(false);

			containerHeight = 105;
			resizeContainer();
			expect(folded(timeline)).toBe(true);

			setTier("touch-wide");
			expect(folded(timeline)).toBe(false);
			setTier("compact");
			expect(folded(timeline)).toBe(true);

			containerHeight = 300;
			resizeContainer();
			expect(folded(timeline)).toBe(false);

			containerHeight = 105;
			resizeContainer();
			timeline.dispose();
			expect(folded(timeline)).toBe(false);
		});

		it("puts Play and Tracks in the bar while folded, and takes them out when it unfolds", async () => {
			containerHeight = 105;
			const { timeline } = await mount("compact");
			const tracks = control(timeline, "tracks");

			expect(visible(timeline)).toEqual(["play", "tracks"]);
			expect([tracks.getAttribute("aria-label"), tracks.getAttribute("aria-expanded")]).toEqual(["Show tracks", "false"]);

			containerHeight = 300;
			resizeContainer();
			expect(visible(timeline)).toEqual([]);
		});

		it("keeps one bar element through a fold and an unfold", async () => {
			const { timeline, container } = await mount("compact");
			const bar = timeline.element.querySelector(".ss-action-bar");

			containerHeight = 105;
			resizeContainer();
			expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);
			containerHeight = 300;
			resizeContainer();

			expect(timeline.element.querySelector(".ss-action-bar")).toBe(bar);
			expect(container.querySelectorAll(".ss-action-bar")).toHaveLength(1);
			expect(where(timeline)).toBe("bottom");
		});

		it("leaves a desktop timeline and a bar-less one with no fold listener", async () => {
			await mount("desktop");
			await mount("compact", { actionBar: "never" });

			expect(landscapeListeners.size).toBe(0);
		});

		describe("Tracks", () => {
			const open = async (inline: string) => {
				containerHeight = 105;
				const result = await mount("compact");
				result.container.style.height = inline;
				resizeContainer();
				return result;
			};

			it.each(["", "180px"])("writes 250px and stays folded, and Hide restores the inline height %p", async inline => {
				const { timeline, container } = await open(inline);
				expect(folded(timeline)).toBe(true);

				control(timeline, "tracks").click();
				const hide = control(timeline, "tracks");
				expect(container.style.height).toBe("250px");
				expect(folded(timeline)).toBe(true);
				expect([hide.hidden, hide.getAttribute("aria-label"), hide.getAttribute("aria-expanded")]).toEqual([false, "Hide tracks", "true"]);

				hide.click();
				expect(container.style.height).toBe(inline);
				expect(folded(timeline)).toBe(true);
				expect([hide.getAttribute("aria-label"), hide.getAttribute("aria-expanded")]).toEqual(["Show tracks", "false"]);
			});

			it.each([
				[900, 250],
				[320, 224],
				[280, 212]
			])("sizes Tracks for a %ipx viewport as %ipx, never under the fold's own height", async (viewport, expected) => {
				window.innerHeight = viewport;
				const { timeline, container } = await open("");

				control(timeline, "tracks").click();

				expect(parseFloat(container.style.height)).toBeCloseTo(expected);
			});

			it("emits timeline:resized with the height it wrote, for Tracks and for Hide", async () => {
				const { timeline, edit } = await open("");
				const resized = jest.fn();
				edit.events.on(EditEvent.TimelineResized, resized);

				control(timeline, "tracks").click();
				expect(resized).toHaveBeenLastCalledWith({ height: 250 });

				control(timeline, "tracks").click();
				expect(resized).toHaveBeenLastCalledWith({ height: 105 });
			});

			it("settles the fold before it emits timeline:resized, so a host's handler reads the new state", async () => {
				const { timeline, edit } = await open("");
				const seen: string[] = [];
				edit.events.on(EditEvent.TimelineResized, () => {
					seen.push(`${folded(timeline)} ${control(timeline, "tracks").getAttribute("aria-expanded")}`);
				});

				control(timeline, "tracks").click();
				control(timeline, "tracks").click();
				control(timeline, "tracks").click();
				flipOrientation();

				expect(seen).toEqual(["true true", "true false", "true true", "true false"]);
			});

			describe("a height written while Tracks is open", () => {
				const tracksOpen = async (inline = "") => {
					const result = await open(inline);
					control(result.timeline, "tracks").click();
					const resized = jest.fn();
					result.edit.events.on(EditEvent.TimelineResized, resized);
					return { ...result, resized };
				};

				it("stays when the orientation flips, with Tracks closed and nothing announced", async () => {
					const { timeline, container, resized } = await tracksOpen();
					container.style.height = "400px";

					flipOrientation();

					expect(container.style.height).toBe("400px");
					expect(control(timeline, "tracks").hidden).toBe(true);
					expect(resized).not.toHaveBeenCalled();
				});

				it("stays when Hide is tapped, which reads Show tracks afterwards", async () => {
					const { timeline, container, resized } = await tracksOpen();
					container.style.height = "150px";

					control(timeline, "tracks").click();

					expect(container.style.height).toBe("150px");
					expect(control(timeline, "tracks").getAttribute("aria-label")).toBe("Show tracks");
					expect(resized).not.toHaveBeenCalled();
				});

				it("closes Tracks as it lands, so the next tap opens them", async () => {
					const { timeline, container } = await tracksOpen();
					container.style.height = "150px";
					resizeContainer();
					expect(control(timeline, "tracks").getAttribute("aria-label")).toBe("Show tracks");

					control(timeline, "tracks").click();

					expect(container.style.height).toBe("250px");
				});
			});

			it.each(["", "180px"])("gives back the inline height %p when the orientation flips, and the fold re-evaluates", async inline => {
				const { timeline, container } = await open(inline);
				control(timeline, "tracks").click();

				containerHeight = 400;
				flipOrientation();

				// Back to the host's 400px, or to the 180px that was its own style, which is still too short
				expect(container.style.height).toBe(inline);
				expect(folded(timeline)).toBe(inline !== "");
				expect(control(timeline, "tracks").hidden).toBe(inline === "");

				containerHeight = 105;
				resizeContainer();
				expect(folded(timeline)).toBe(true);
			});

			it.each(["", "180px"])("gives back the inline height %p when the tier leaves compact, announcing once after the fold settles", async inline => {
				const { timeline, container, edit } = await open(inline);
				control(timeline, "tracks").click();
				const seen: boolean[] = [];
				edit.events.on(EditEvent.TimelineResized, () => seen.push(folded(timeline)));

				setTier("touch-wide");

				expect(container.style.height).toBe(inline);
				expect(folded(timeline)).toBe(false);
				expect(seen).toEqual([false]);
			});

			it("leaves a height it did not write alone when the orientation flips", async () => {
				const { container } = await open("180px");

				flipOrientation();

				expect(container.style.height).toBe("180px");
			});

			it("gives the height back silently, and drops its orientation listener, on dispose", async () => {
				const { timeline, container, edit } = await open("180px");
				control(timeline, "tracks").click();
				expect(landscapeListeners.size).toBe(1);
				const resized = jest.fn();
				edit.events.on(EditEvent.TimelineResized, resized);

				timeline.dispose();

				expect(container.style.height).toBe("180px");
				expect(resized).not.toHaveBeenCalled();
				expect(landscapeListeners.size).toBe(0);
			});
		});

		describe("selected span", () => {
			type Player = { getStart: () => number; getLength: () => number; clipConfiguration: { asset: { type: string } } };
			const span = (timeline: Timeline) => timeline.element.querySelector<HTMLElement>(".ss-ruler-span");
			const spans = (timeline: Timeline) => ["--ss-span-start", "--ss-span-length"].map(name => span(timeline)!.style.getPropertyValue(name));
			const clipAt = (edit: ReturnType<typeof createEdit>, start: number, length: number, type = "video") => {
				Object.assign(edit, { player: { getStart: () => start, getLength: () => length, clipConfiguration: { asset: { type } } } });
			};
			const select = (edit: ReturnType<typeof createEdit>, start: number, length: number) => {
				Object.assign(edit, { selected: { trackIndex: 0, clipIndex: 0 } });
				clipAt(edit, start, length);
				edit.events.emit(EditEvent.ClipSelected, { clip: {}, trackIndex: 0, clipIndex: 0 });
			};
			/** A trim or a type change commits as a clip update, with the selection untouched */
			const update = (edit: ReturnType<typeof createEdit>, start: number, length: number, type?: string) => {
				clipAt(edit, start, length, type);
				edit.events.emit(EditEvent.ClipUpdated, { current: { trackIndex: 0, clipIndex: 0 }, previous: { trackIndex: 0, clipIndex: 0 } } as never);
			};

			it("marks the selected clip's start and length on the ruler", async () => {
				containerHeight = 105;
				const { timeline, edit } = await mount("compact");
				expect(span(timeline)).toBeNull();

				select(edit, 2, 3);

				expect(span(timeline)!.hidden).toBe(false);
				expect(spans(timeline)).toEqual(["2", "3"]);
			});

			it("hides when the selection clears", async () => {
				containerHeight = 105;
				const { timeline, edit } = await mount("compact");
				select(edit, 2, 3);

				edit.selected = null;
				edit.events.emit(EditEvent.SelectionCleared);

				expect(span(timeline)!.hidden).toBe(true);
			});

			it("follows a trim, and picks the marker up as the timeline folds", async () => {
				const { timeline, edit } = await mount("compact");
				select(edit, 2, 3);
				expect(span(timeline)).toBeNull();

				containerHeight = 105;
				resizeContainer();
				expect(spans(timeline)).toEqual(["2", "3"]);

				update(edit, 3, 2);
				expect(spans(timeline)).toEqual(["3", "2"]);
			});

			it("takes the selected clip's own --clip-border, read again when its type changes", async () => {
				containerHeight = 105;
				const { timeline, edit } = await mount("compact");
				const clip = document.createElement("div");
				clip.className = "ss-clip selected";
				timeline.element.querySelector(".ss-timeline-tracks")!.append(clip);
				const colours: Record<string, string> = { video: "#7c4dff", audio: "#00897b" };
				jest
					.spyOn(window, "getComputedStyle")
					.mockImplementation(() => ({ getPropertyValue: () => colours[(edit.player as Player).clipConfiguration.asset.type] }) as never);

				select(edit, 2, 3);
				expect(span(timeline)!.style.getPropertyValue("--clip-border")).toBe("#7c4dff");

				update(edit, 2, 3, "audio");
				expect(span(timeline)!.style.getPropertyValue("--clip-border")).toBe("#00897b");
			});
		});
	});

	describe("resize minimum", () => {
		const drag = (container: HTMLElement, divider: Element, toY: number) => {
			const event = (type: string, clientY: number) => new MouseEvent(type, { bubbles: true, button: 0, clientY });
			divider.dispatchEvent(event("pointerdown", 400));
			document.dispatchEvent(event("pointermove", toY));
			document.dispatchEvent(event("pointerup", toY));
			return container.style.height;
		};

		it("leaves room for a track above the bottom row", async () => {
			const { timeline, container } = await mount("compact");
			timeline.element.querySelector<HTMLElement>(".ss-timeline-bottom")!.getBoundingClientRect = () => ({ height: 64 }) as DOMRect;

			expect(drag(container, timeline.element.querySelector(".ss-timeline-divider")!, 2000)).toBe("214px");
		});

		it.each<[Tier]>([["touch-wide"], ["desktop"]])("keeps the plain minimum when the bar is not at the bottom (%s)", async tier => {
			const { timeline, container } = await mount(tier);

			expect(drag(container, timeline.element.querySelector(".ss-timeline-divider")!, 2000)).toBe("150px");
		});
	});
});
