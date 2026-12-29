import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import type { CommandResult } from "@core/commands/types";
import type { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { isKeyframedValue } from "@core/shared/clip-utils";
import { sec } from "@core/timing/types";

import type { KeyBinding } from "./actions";

type Place = "start" | "end" | "clipStart" | "clipEnd";

const FRAME = 1 / 60;

export const DELETE_DISABLED_REASON = "Can't delete the only clip on the timeline";

/** @internal Our actions, keys and gestures, under any a plugin adds. */
export function addEditActions(edit: Edit): void {
	const { actions } = edit;
	const add = actions.add.bind(actions);
	const selected = () => edit.getSelectedClipInfo();
	const needsClip = () => (selected() ? undefined : "No clip is selected");
	const atClip = <T>(clipId: string, call: (trackIndex: number, clipIndex: number) => T): T | string => {
		const found = edit.getClipPositionById(clipId);
		return found ? call(found.trackIndex, found.clipIndex) : `No clip with id ${clipId}`;
	};

	add("playback.toggle", { run: () => (edit.isPlaying ? edit.pause() : edit.play()) });
	add("playback.play", { run: () => edit.play() });
	add("playback.pause", { run: () => edit.pause() });
	add("playback.stop", { run: () => edit.stop() });
	add<number>("playhead.step", { run: seconds => edit.seek(sec(edit.playbackTime + seconds)) });
	add<Place>("playhead.goTo", {
		can: place => (place === "clipStart" || place === "clipEnd" ? needsClip() : undefined),
		run: place => {
			const clip = selected()?.player;
			const time = { start: 0, end: edit.totalDuration, clipStart: clip?.getStart() ?? 0, clipEnd: clip?.getEnd() ?? 0 }[place];
			return edit.seek(sec(time));
		}
	});
	add<{ clipId: string; x: number; y: number }>("clip.move", {
		can: ({ clipId }) => {
			const offset = edit.getResolvedClipById(clipId)?.offset;
			// A move writes a plain position over an animated or bound one
			return isKeyframedValue(offset?.x) || isKeyframedValue(offset?.y) ? "Position is keyframed" : undefined;
		},
		run: ({ clipId, x, y }) => edit.moveOnCanvas(clipId, x, y)
	});
	add<{ x: number; y: number }>("clip.nudge", {
		can: needsClip,
		// A refused move still takes the key, so the arrows don't seek with a locked clip selected
		run: ({ x, y }) => {
			const clipId = selected()?.player.clipId;
			return clipId ? actions.run("clip.move", { clipId, x, y }) : undefined;
		}
	});
	add<{ clipId: string }>("clip.delete", {
		can: ({ clipId }) => atClip(clipId, (track, index) => (edit.canDeleteClip(track, index) ? undefined : DELETE_DISABLED_REASON)),
		run: ({ clipId }) => edit.deleteClipById(clipId)
	});
	add("selection.delete", {
		can: needsClip,
		run: () => {
			const clipId = selected()?.player.clipId;
			return clipId ? actions.run("clip.delete", { clipId }) : undefined;
		}
	});
	add("clip.copy", {
		// Text selected anywhere on the page is the browser's to copy
		can: () => (window.getSelection()?.isCollapsed === false ? "Text is selected" : needsClip()),
		run: () => {
			const clip = selected();
			if (clip) edit.copyClip(clip.trackIndex, clip.clipIndex);
		}
	});
	let reading: { signal?: AbortSignal; life: AbortSignal; paste: Promise<CommandResult | void> } | null = null;
	add<{ signal?: AbortSignal } | void>("clip.paste", {
		run: payload => {
			// A key held down pastes once, though not into an edit loaded again since
			if (reading && !reading.signal?.aborted && !reading.life.aborted) return reading.paste;
			const signal = payload?.signal;
			const life = edit.life.signal;
			const paste = pasteFromClipboard(edit, () => signal?.aborted ?? false);
			const mine = { signal, life, paste };
			reading = mine;
			return paste.finally(() => {
				if (reading === mine) reading = null;
			});
		}
	});
	add<{ clipIds: readonly string[] }>("selection.set", { run: ({ clipIds }) => edit.selectClips(clipIds) });
	add("edit.undo", { run: () => edit.undo() });
	add("edit.redo", { run: () => edit.redo() });
	add<{ clipId: string }>("clip.open", {
		run: ({ clipId }) => {
			const player = edit.getPlayerByClipId(clipId);
			if (player) edit.getInternalEvents().emit(InternalEvent.CanvasClipDoubleClicked, { player });
		}
	});
	add<{ clipId: string }>("clip.focus", {
		can: ({ clipId }) => atClip(clipId, () => undefined),
		run: ({ clipId }) => atClip(clipId, (track, index) => edit.focusClip(track, index))
	});
	add("clip.blur", { run: () => edit.blurClip() });
	add<{ clipId: string | null }>("canvas.click", {
		can: ({ clipId }) => (clipId === null ? undefined : atClip(clipId, () => undefined)),
		run: ({ clipId }) => {
			if (clipId === null) {
				edit.getInternalEvents().emit(InternalEvent.CanvasBackgroundClicked);
				return;
			}
			const player = edit.getPlayerByClipId(clipId);
			if (player) edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player });
		}
	});

	const bind = (key: string, ...bindings: KeyBinding[]) => actions.bindKey("", key, bindings);
	const shared = (action: string, payload?: unknown): KeyBinding => ({ action, payload, preventDefault: false });
	bind("Space", { action: "playback.toggle" });
	for (const [key, x, y, step, bigStep] of [
		["ArrowLeft", -1, 0, -0.05, -0.5],
		["ArrowRight", 1, 0, 0.05, 0.5],
		["ArrowUp", 0, -1, null, null],
		["ArrowDown", 0, 1, null, null]
	] as const) {
		bind(key, { action: "clip.nudge", payload: { x, y } }, ...(step ? [shared("playhead.step", step)] : []));
		bind(`Shift+${key}`, { action: "clip.nudge", payload: { x: x * 10, y: y * 10 } }, ...(bigStep ? [shared("playhead.step", bigStep)] : []));
	}
	bind("KeyJ", shared("playback.stop"));
	bind("KeyK", shared("playback.pause"));
	bind("KeyL", shared("playback.play"));
	bind("Comma", shared("playhead.step", -FRAME));
	bind("Period", shared("playhead.step", FRAME));
	bind("Home", { action: "playhead.goTo", payload: "start" });
	bind("Shift+Home", { action: "playhead.goTo", payload: "clipStart" }, { action: "playhead.goTo", payload: "start" });
	bind("End", { action: "playhead.goTo", payload: "end" });
	bind("Shift+End", { action: "playhead.goTo", payload: "clipEnd" }, { action: "playhead.goTo", payload: "end" });
	bind("Mod+KeyZ", { action: "edit.undo" });
	bind("Mod+Shift+KeyZ", { action: "edit.redo" });
	bind("Delete", { action: "selection.delete" });
	bind("Backspace", { action: "selection.delete" });
	bind("Mod+KeyC", { action: "clip.copy" });
	bind("Mod+KeyV", { action: "clip.paste" });
	actions.bindGesture("", "doubleTap", "clip.open");
}
