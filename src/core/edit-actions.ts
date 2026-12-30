import { pasteFromClipboard } from "@core/clipboard/paste-from-clipboard";
import { AddClipCommand } from "@core/commands/add-clip-command";
import { DeleteTrackCommand } from "@core/commands/delete-track-command";
import { SetTimelineBackgroundCommand } from "@core/commands/set-timeline-background-command";
import type { CommandResult } from "@core/commands/types";
import type { ClipMove, Edit, Layer, OutputChange, TimelineZoom } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { fromSerialized } from "@core/merge/types";
import { isKeyframedValue } from "@core/shared/clip-utils";
import { deepMerge, getNestedValue, setNestedValue } from "@core/shared/utils";
import { sec } from "@core/timing/types";
import {
	ClipSchema,
	FontSchema,
	HexColorSchema,
	OutputAspectRatioSchema,
	OutputChangeSchema,
	OutputFormatSchema,
	OutputFpsSchema,
	OutputResolutionSchema,
	ResolvedClipSchema,
	TrackSchema,
	type Clip,
	type ResolvedClip,
	type Track
} from "@schemas";
import type { ZodType } from "zod";

import {
	anyOf,
	choice,
	CLIP,
	flag,
	ID,
	IN_VIDEO,
	list,
	NEW_ID,
	NO_GAPS,
	number,
	object,
	orNull,
	PATH,
	START,
	takes,
	text,
	UNITS
} from "./action-input";
import type { Action, KeyBinding } from "./actions";
import { captionAction } from "./editing/captions";
import { type ClipChanges, clipChanges } from "./editing/clip-changes";
import { cutAction, insertAction } from "./editing/cuts";
import { closedTrackOf, secondsFrom0 } from "./editing/main-track";
import { motionOf } from "./editing/motion";
import { type Edge, EDGES, isAcross, isSeen, toEdge } from "./editing/picture";
import { isInsideClip } from "./editing/split-plan";
import { lumasOf } from "./editing/timing";
import type { StudioActions } from "./plugins";

const PLACES = ["start", "end", "clipStart", "clipEnd"] as const;
type Place = (typeof PLACES)[number];

const FRAME = 1 / 60;
const ZOOM_STEP = 1.2;
const LAYERS: readonly Layer[] = ["forward", "backward", "front", "back"];
const ZOOMS = ["in", "out", "fit"] as const;

const SAME_PATH = "A path as in clip.set, such as asset.text";
const FIELD = "The field's name, without braces";
const TOP = "0 is the top track, which shows over the others";
const COLOR = "As #rrggbb";

const panOf = (clip: ResolvedClip) => motionOf(clip)?.slow?.way;

export const DELETE_DISABLED_REASON = "Can't delete the only clip on the timeline";

/** @internal An update to the whole top field, so a value inside a list changes that item and keeps the rest */
export function changeAt(edit: Edit, clipId: string, path: string, value: unknown): Partial<Clip> {
	const [field = "", ...rest] = path.split(".");
	if (!rest.length) return { [field]: value };
	const update = structuredClone(getNestedValue(edit.getDocumentClipById(clipId), field) ?? {});
	setNestedValue(update, rest.join("."), value);
	return { [field]: update };
}

/** @internal Why the clip's property can't be set, as a locked field shows it */
export function lockReason(actions: Pick<StudioActions, "can">, clipId: string, path: string): string | null {
	return actions.can("clip.set", { clipId, path }) ?? null;
}

const ALIAS_REFUSAL = "Set alias with clip.set: other clips find this one by name, which a merge field can't hold";

/** Why the clip's property can't take the text, checked with its merge fields' values in place as the clip would hold it */
function templateRefusal(edit: Edit, clipId: string, path: string, template: string): string | undefined {
	if (path === "start" || path === "length") return `Set ${path} with clip.timing`;
	if (path === "alias") return ALIAS_REFUSAL;
	const clip = edit.getDocumentClipById(clipId);
	const changed = deepMerge({ ...clip }, changeAt(edit, clipId, path, edit.resolveMergeFields(template)));
	const { success, data, error } = ResolvedClipSchema.safeParse(changed);
	if (!success) return `${path} can't take this text: ${error.issues[0]?.message}`;
	return typeof getNestedValue(data, path) === "string"
		? undefined
		: `${path} can't take text. Set a value with clip.set, or a merge field with merge.bind`;
}

/** Why the edit format refuses what is given */
function formatRefusal(schema: ZodType, given: unknown): string | undefined {
	const issue = schema.safeParse(given).error?.issues[0];
	return issue && (issue.path.length ? `${issue.path.join(".")} can't take this: ${issue.message}` : issue.message);
}

const TIMING_WORDS = { start: ["auto"], length: ["auto", "end"] };

function timingRefusal(path: "start" | "length", value: unknown): string | undefined {
	const words = TIMING_WORDS[path];
	if (typeof value === "number" ? Number.isFinite(value) && value >= 0 : words.some(word => word === value)) return undefined;
	return `${path} can't be ${value}: give seconds from 0, or ${words.map(word => `"${word}"`).join(" or ")}`;
}

/** One action for two payloads: `one` takes those that `fits`, and `other` the rest. What each says of itself is listed with its payload. */
function either<One extends object, Other extends object>(
	description: string,
	fits: (payload: One | Other) => boolean,
	one: Action<One>,
	other: Action<Other>
): Action<One | Other> {
	const of = (payload: One | Other) => (fits(payload) ? one : other) as Action<One | Other>;
	return {
		description,
		input: anyOf([other, one].map(form => ({ ...form.input, description: form.description }))),
		can: payload => of(payload).can?.(payload),
		run: payload => of(payload).run(payload)
	};
}

type Several = { clipIds: readonly string[] };
const isSeveral = (payload: object) => "clipIds" in payload;

const asSeconds = <T>(value: number | T) => (typeof value === "number" ? sec(value) : value);

/** @internal Our actions, keys and gestures, under any a plugin adds. Returns what has one that changes clips follow a control. */
export function addEditActions(edit: Edit): ClipChanges["live"] {
	const { actions } = edit;
	const add = actions.add.bind(actions);
	const changes = clipChanges(edit);
	const selected = () => edit.getSelectedClipInfo();
	const needsClip = () => (selected() ? undefined : "No clip is selected");
	const needsContent = () => (edit.isEmpty ? "Add a clip to play" : undefined);
	const mergeValue = (find: string) => {
		const field = edit
			.getDocument()
			?.getMergeFields()
			?.find(entry => entry.find === find);
		return field && fromSerialized(field).defaultValue;
	};
	const atClip = <T>(clipId: string, call: (trackIndex: number, clipIndex: number) => T): T | string => {
		const found = edit.getClipPositionById(clipId);
		return found ? call(found.trackIndex, found.clipIndex) : `No clip with id ${clipId}`;
	};

	const mattesOf = (clipIds: readonly string[]) => clipIds.flatMap(clipId => lumasOf(edit, clipId).map(({ id }) => id));
	/** The action for one clip, for each. A matte goes along with its clip. */
	const forEach = (action: string, clipIds: readonly string[], more: object = {}) => {
		const along = mattesOf(clipIds);
		return clipIds.filter(clipId => !along.includes(clipId)).map(clipId => ({ action, payload: { ...more, clipId } }));
	};
	const refusal = ({ action, payload }: { action: string; payload: object }) => actions.can(action, payload);

	add("playback.toggle", {
		description: "Plays the video, or pauses it if it's playing.",
		can: needsContent,
		run: () => (edit.isPlaying ? edit.pause() : edit.play())
	});
	add("playback.play", {
		description: "Plays the video from the playhead.",
		can: needsContent,
		run: () => edit.play()
	});
	add("playback.pause", {
		description: "Pauses the video.",
		run: () => edit.pause()
	});
	add("playback.stop", {
		description: "Pauses the video and puts the playhead at the start.",
		run: () => edit.stop()
	});
	add<{ from: number; to: number }>("playback.range", {
		description: "Plays a part of the video, then puts the playhead back where it was.",
		input: takes({ from: number(IN_VIDEO, 0), to: number(IN_VIDEO) }, { from: 2, to: 5 }),
		can: ({ from, to }) => needsContent() ?? (from < to ? undefined : "Choose a start before the end"),
		run: ({ from, to }) => edit.playRange(from, to)
	});
	add<number>("playhead.step", {
		description: "Moves the playhead from where it is, and pauses the video; for an exact time, first run playhead.goTo with start.",
		input: { ...number("Seconds, and below 0 to go back"), examples: [5] },
		run: seconds => edit.seek(sec(edit.playbackTime + seconds))
	});
	add<Place>("playhead.goTo", {
		description: "Moves the playhead and pauses the video.",
		input: { ...choice(PLACES, "The start or end of the video, or of the clip selected last"), examples: ["start"] },
		can: place => (place === "clipStart" || place === "clipEnd" ? needsClip() : undefined),
		run: place => {
			const clip = selected()?.player;
			const time = { start: 0, end: edit.totalDuration, clipStart: clip?.getStart() ?? 0, clipEnd: clip?.getEnd() ?? 0 }[place];
			return edit.seek(sec(time));
		}
	});
	add<{ clipId: string; x: number; y: number }>("clip.move", {
		description: "Moves a clip in the picture by a distance from where it is.",
		input: takes(
			{ clipId: ID, x: number("Pixels of the output, to the right"), y: number("Pixels of the output, down") },
			{ clipId: "title", x: 100, y: -50 }
		),
		can: ({ clipId }) => {
			const offset = edit.getResolvedClipById(clipId)?.offset;
			// A move writes a plain position over an animated or bound one
			return isKeyframedValue(offset?.x) || isKeyframedValue(offset?.y) ? "Position is keyframed" : undefined;
		},
		run: ({ clipId, x, y }) => edit.moveOnCanvas(clipId, () => ({ x, y }))
	});
	add<{ clipId: string; to: Edge }>("clip.align", {
		description: "Lines a clip up with an edge or the middle of the picture.",
		input: takes(
			{ clipId: ID, to: choice(EDGES, "center is the middle from left to right, and middle the one from top to bottom") },
			{ clipId: "title", to: "bottom" }
		),
		can: ({ clipId, to }) => {
			const clip = edit.getResolvedClipById(clipId);
			if (!clip) return "This clip isn't in the edit";
			if (!isSeen(clip)) return "Only what shows can be aligned";
			if (!EDGES.includes(to)) return 'Give to as "left", "center", "right", "top", "middle" or "bottom"';
			const pan = panOf(clip);
			if (pan && isAcross(pan) === isAcross(to)) return "This clip pans that way. Take its slow motion off to line it up";
			return actions.can("clip.move", { clipId, x: 0, y: 0 });
		},
		run: ({ clipId, to }) =>
			edit.moveOnCanvas(clipId, player => {
				// A pan sets the clip's scale for its whole length
				const { effect } = player.clipConfiguration;
				const frame = player.atRest(() => edit.getClipFrame(clipId)!, panOf(player.clipConfiguration) && effect);
				return toEdge(frame, edit.getOutputSize(), to);
			})
	});
	add<{ clipId: string; path: string; value?: unknown; template?: string }>("clip.set", {
		description: "Sets one property of a clip, in place of all it held, keyframes included.",
		input: takes(
			{ clipId: ID, path: text(PATH), "value?": { description: `${UNITS} Without a value the property is taken off.` } },
			{ clipId: "photo", path: "scale", value: 0.5 }
		),
		can: ({ clipId, path, template }) => {
			// Nothing is written at a path that leads out of the clip
			const written = {};
			setNestedValue(written, path, true);
			if (getNestedValue(written, path) !== true) return `${path} isn't a clip property`;
			// `clip.template` asks here too, and its text brings its own placeholders
			const name = template === undefined && edit.getMergeFieldForProperty(clipId, path);
			return name ? `Merge field: {{ ${name} }}` : undefined;
		},
		run: ({ clipId, path, value }) => {
			const given = structuredClone(deepMerge({}, { value }));
			return edit.updateClipAt(clipId, path, () => given.value);
		}
	});
	add<{ clipId: string; path: string; template: string }>("clip.template", {
		description: "Writes text with merge fields in it to a property that holds text.",
		input: takes(
			{ clipId: ID, path: text(SAME_PATH), template: text("With fields as {{ NAME }}, each added first with merge.set") },
			{ clipId: "title", path: "asset.text", template: "Hello {{ NAME }}" }
		),
		can: ({ clipId, path, template }) =>
			atClip(clipId, () => actions.can("clip.set", { clipId, path, template }) ?? templateRefusal(edit, clipId, path, template)),
		run: ({ clipId, path, template }) => atClip(clipId, (track, index) => edit.updateClipTemplate(track, index, path, template))
	});
	type Timing = { clipId: string; start?: number | "auto"; length?: number | "auto" | "end" };
	const retime: Action<Timing> = {
		description: "One clip: give a start, a length or both.",
		input: takes(
			{
				clipId: ID,
				"start?": anyOf([number(START, 0), choice(TIMING_WORDS.start, "Right after the clip before it on its track")]),
				"length?": anyOf([
					number("Seconds; without a start beside it, no longer than its file", 0),
					choice(TIMING_WORDS.length, "auto for as long as its file, end for up to the end of the video")
				])
			},
			{ clipId: "photo", start: 7, length: 5 }
		),
		can: ({ clipId, ...timing }) =>
			atClip(clipId, () => {
				const given = (["start", "length"] as const).filter(path => timing[path] !== undefined);
				if (!given.length) return "Give a start or length";
				return given.map(path => timingRefusal(path, timing[path]) ?? actions.can("clip.set", { clipId, path })).find(Boolean);
			}),
		run: ({ clipId, start, length }) =>
			atClip(clipId, (track, index) => edit.updateClipTiming(track, index, { start: asSeconds(start), length: asSeconds(length) }))
	};
	const onlySeconds = (payload: Partial<Timing>) => isSeveral(payload) || (payload.start === undefined && typeof payload.length === "number");
	add("clip.timing", either("Sets when clips start or how long they last.", onlySeconds, changes.action("clip.timing"), retime));
	add<{ x: number; y: number }>("clip.nudge", {
		description: "Moves the clip selected last in the picture, as clip.move does.",
		input: takes({ x: number("Pixels of the output, to the right"), y: number("Pixels of the output, down") }, { x: 10, y: 0 }),
		can: needsClip,
		// A refused move still takes the key, so the arrows don't seek with a locked clip selected
		run: ({ x, y }) => {
			const clipId = selected()?.player.clipId;
			return clipId ? actions.run("clip.move", { clipId, x, y }) : undefined;
		}
	});
	const deleteOne: Action<{ clipId: string }> = {
		description: "One clip.",
		input: takes({ clipId: ID }, { clipId: "photo" }),
		can: ({ clipId }) => atClip(clipId, (track, index) => (edit.canDeleteClip(track, index) ? undefined : DELETE_DISABLED_REASON)),
		run: ({ clipId }) => edit.deleteClipById(clipId)
	};
	const deleteSeveral: Action<Several> = {
		description: "Several, as one undo step.",
		input: takes({ clipIds: list(ID) }, { clipIds: ["title", "photo"] }),
		can: ({ clipIds }) => {
			const leaves = edit.allowEmpty || new Set([...clipIds, ...mattesOf(clipIds)]).size < edit.getDocument()!.getClipCount();
			return forEach("clip.delete", clipIds).map(refusal).find(Boolean) ?? (leaves ? undefined : "Can't delete every clip on the timeline");
		},
		run: ({ clipIds }) => edit.runGroup(forEach("clip.delete", clipIds))
	};
	add("clip.delete", either("Deletes clips and their luma mattes.", isSeveral, deleteSeveral, deleteOne));
	add("selection.delete", {
		description: "Deletes the selected clips and their luma mattes.",
		can: needsClip,
		run: () => {
			const { selection } = edit.editorState.get();
			if (selection.length > 1) return actions.run("clip.delete", { clipIds: selection });
			const clipId = selected()?.player.clipId;
			return clipId ? actions.run("clip.delete", { clipId }) : undefined;
		}
	});
	add<{ find: string; replace: string }>("merge.set", {
		description: "Adds a merge field, or changes its value wherever clips use it.",
		input: takes({ find: text(FIELD), replace: text("Its value, as text for a number too") }, { find: "NAME", replace: "Jane" }),
		can: ({ find, replace }) => edit.validateMergeFieldValue(find, replace) ?? undefined,
		run: ({ find, replace }) => edit.changeMergeValue(find, replace)
	});
	add<{ find: string }>("merge.remove", {
		description: "Takes a merge field out of the edit; clips that use it keep the value they show.",
		input: takes({ find: text(FIELD) }, { find: "NAME" }),
		can: ({ find }) => (mergeValue(find) === undefined ? `No merge field "${find}"` : undefined),
		run: ({ find }) => edit.changeMergeValue(find, null)
	});
	// Both are asked again when the change's turn comes, as the ones ahead of it can change the property or the field
	const bindRefusal = (clipId: string, path: string, find: string, value: string): string | undefined => {
		const clip = edit.getResolvedClipById(clipId);
		if (!clip) return `No clip with id ${clipId}`;
		if (path === "alias") return ALIAS_REFUSAL;
		if (Array.isArray(getNestedValue(clip, path))) return `${path} is keyframed`;
		return edit.isValueCompatibleWithClipProperty(clipId, path, value) ? undefined : `${path} can't take ${find}'s value`;
	};
	const unbindRefusal = (clipId: string, path: string) => (edit.getMergeFieldForProperty(clipId, path) ? undefined : `${path} holds no merge field`);
	add<{ clipId: string; path: string; find: string; replace?: string }>("merge.bind", {
		description: "Has a merge field fill a property of a clip, in place of what it holds.",
		input: takes(
			{
				clipId: ID,
				path: text(SAME_PATH),
				find: text(FIELD),
				"replace?": text("The value of a new field, as text; leave it out for a field the edit has")
			},
			{ clipId: "photo", path: "asset.src", find: "PHOTO", replace: "https://example.com/house.jpg" }
		),
		can: ({ clipId, path, find, replace }) => {
			const existing = mergeValue(find);
			const value = replace ?? existing;
			if (replace !== undefined && existing !== undefined) return `Merge field "${find}" exists`;
			return value === undefined ? `No merge field "${find}"` : bindRefusal(clipId, path, find, value);
		},
		run: ({ clipId, path, find, replace }) => {
			const given = replace ?? mergeValue(find);
			if (given === undefined) return undefined;
			return edit.changeMergeBinding(clipId, path, find, () => {
				const value = mergeValue(find) ?? given;
				return { value, refused: bindRefusal(clipId, path, find, value) };
			});
		}
	});
	add<{ clipId: string; path: string }>("merge.unbind", {
		description: "Takes the merge field off a property of a clip, which keeps the value it shows, and out of the edit if no other clip uses it.",
		input: takes({ clipId: ID, path: text(SAME_PATH) }, { clipId: "title", path: "asset.text" }),
		can: ({ clipId, path }) => unbindRefusal(clipId, path),
		run: ({ clipId, path }) =>
			edit.changeMergeBinding(clipId, path, null, () => ({
				// The property keeps the value it shows
				value: String(getNestedValue(edit.getResolvedClipById(clipId), path)),
				refused: unbindRefusal(clipId, path)
			}))
	});
	add<OutputChange>("output.set", {
		description: "Changes the settings of the output that are given, and leaves the others.",
		input: takes(
			{
				"size?": object({ width: number(), height: number() }, "In pixels, in place of a resolution: give one or the other"),
				"resolution?": choice(OutputResolutionSchema.unwrap().options, "In place of a size"),
				"aspectRatio?": choice(OutputAspectRatioSchema.unwrap().options, "The shape of a resolution; beside a size it changes nothing"),
				"format?": choice(OutputFormatSchema.options),
				"fps?": choice(OutputFpsSchema.options.map(({ value }) => value)),
				"destinations?": list({ type: "object" }, "Where renders are sent, as in Shotstack's edit format")
			},
			{ size: { width: 1080, height: 1920 } }
		),
		can: change => formatRefusal(OutputChangeSchema, change),
		run: change => edit.changeOutput(change)
	});
	add<{ color: string }>("timeline.background", {
		description: "Sets the colour behind all clips.",
		input: takes({ color: text(COLOR) }, { color: "#ff8800" }),
		can: ({ color }) => (HexColorSchema.safeParse(color).success ? undefined : 'Give color as hex, such as "#ff8800"'),
		run: ({ color }) => edit.executeEditCommand(new SetTimelineBackgroundCommand(color))
	});
	add<{ src: string }>("font.add", {
		description: "Adds a font to the edit, for text to use by its family name.",
		input: takes({ src: text("The URL of the font file") }, { src: "https://example.com/brand.ttf" }),
		can: ({ src }) => (src ? formatRefusal(FontSchema, { src }) : "Give the URL of a font file as src"),
		run: ({ src }) => edit.insertFont(src)
	});
	add("font.prune", {
		description: "Takes out the Google fonts that no clip uses, which edit.undo doesn't bring back.",
		run: () => edit.pruneUnusedFonts()
	});
	add<{ track: Track; trackIndex?: number }>("track.add", {
		description: "Adds a track of new clips.",
		input: takes(
			{
				track: object({ clips: list({ type: "object" }, "At least one, each as for clip.add") }),
				"trackIndex?": number(`${TOP}, and where it goes by default`)
			},
			{ track: { clips: [{ asset: { type: "image", src: "https://example.com/logo.png" }, start: 0, length: 5 }] }, trackIndex: 0 }
		),
		can: ({ track }) => formatRefusal(TrackSchema, track),
		run: ({ track, trackIndex = 0 }) => edit.insertTrack(trackIndex, track)
	});
	add<{ trackIndex: number }>("track.delete", {
		description: "Deletes a track and all its clips.",
		input: takes({ trackIndex: number(TOP) }, { trackIndex: 1 }),
		run: ({ trackIndex }) => edit.executeEditCommand(new DeleteTrackCommand(trackIndex))
	});
	add("clip.copy", {
		description: "Copies the clip selected last to the clipboard.",
		// Text selected anywhere on the page is the browser's to copy
		can: () => (window.getSelection()?.isCollapsed === false ? "Text is selected" : needsClip()),
		run: () => {
			const clip = selected();
			if (clip) edit.copyClip(clip.trackIndex, clip.clipIndex);
		}
	});
	let reading: { signal?: AbortSignal; life: AbortSignal; paste: Promise<CommandResult | void> } | null = null;
	add<{ signal?: AbortSignal } | void>("clip.paste", {
		description: "Pastes the clipboard at the playhead, which browsers allow only on a click or a key.",
		input: takes({ "signal?": { description: "An AbortSignal that stops it, from code only" } }, {}),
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
	add<{ clipIds: readonly string[] }>("selection.set", {
		description: "Selects these clips and no others.",
		input: takes({ clipIds: list(ID, "The last counts as the clip selected last, and an empty list selects none") }, { clipIds: ["film", "photo"] }),
		run: ({ clipIds }) => edit.selectClips(clipIds)
	});
	add<{ id: string | null }>("canvasTool.use", {
		description: "Switches what presses on the picture do.",
		input: takes({ id: orNull(text("A tool of a plugin, as plugin-name:tool-id, or null to select and move clips")) }, { id: null }),
		can: ({ id }) => (id === null || edit.canvasTools.items().some(tool => tool.id === id) ? undefined : `No canvas tool "${id}"`),
		run: ({ id }) => edit.editorState.set({ canvasTool: id })
	});
	add<TimelineZoom>("timeline.zoom", {
		description: "Zooms the view of the timeline.",
		input: { ...anyOf([choice(ZOOMS, "fit shows the whole video"), number("Pixels of the screen for each second", 10, 200)]), examples: ["fit"] },
		can: zoom => {
			const timeline = edit.zoomTargets.items().at(-1);
			return timeline ? timeline.can?.(zoom) : "No timeline is loaded";
		},
		run: zoom => edit.zoomTargets.items().at(-1)?.run(zoom)
	});
	add<{ on: boolean }>("timeline.snap", {
		description: "Sets whether clips snap to others as they're dragged on the timeline.",
		input: takes({ on: flag() }, { on: false }),
		can: snap => (typeof snap?.on === "boolean" ? undefined : "Give on as true or false"),
		run: ({ on }) => edit.editorState.set({ snapping: on })
	});
	add<"in" | "out" | "fit" | number>("canvas.zoom", {
		description: "Zooms the view of the picture, and nothing in the video.",
		input: { ...anyOf([choice(ZOOMS, "fit shows the whole picture"), number("1 is the output's own size", 0.1, 4)]), examples: ["fit"] },
		can: zoom => {
			// The edit keeps a canvas that is disposed, and that has no frame
			if (!edit.getCanvas()?.getFrame()) return "No canvas is loaded";
			if (!ZOOMS.some(word => word === zoom) && !Number.isFinite(zoom)) return 'The zoom is "in", "out", "fit" or a scale';
			return undefined;
		},
		run: zoom => {
			const canvas = edit.getCanvas();
			if (zoom === "fit") canvas?.zoomToFit();
			else if (typeof zoom === "number") {
				canvas?.setZoom(zoom);
				canvas?.centerEdit();
			} else canvas?.zoomBy(zoom === "in" ? ZOOM_STEP : 1 / ZOOM_STEP);
		}
	});
	add("edit.undo", {
		description: "Takes back the last change to the edit.",
		run: () => edit.undo()
	});
	add("edit.redo", {
		description: "Makes the change again that edit.undo took back last.",
		run: () => edit.redo()
	});
	add<{ clip: Clip; trackIndex?: number; start?: number; clipId?: string }>("clip.add", {
		description: "Adds a new clip, on a new track on top where its track has another clip at that time.",
		input: takes(
			{
				clip: { type: "object", description: CLIP },
				"trackIndex?": number(`${TOP}; by default the track of the clip selected last, or the top one`),
				"start?": number(`${IN_VIDEO}, in place of the clip's own, which it needs all the same`, 0),
				"clipId?": NEW_ID
			},
			{
				clip: { asset: { type: "rich-text", text: "Hello", font: { size: 80, color: "#ffffff" } }, start: 6, length: 5 },
				trackIndex: 0,
				clipId: "greeting"
			}
		),
		can: ({ clip, clipId }) => (ClipSchema.safeParse(clip).success ? edit.getNewIdRefusal(clipId) : "Not a clip"),
		run: ({ clip, trackIndex, start, clipId }) =>
			edit.addClipFromJsonAs(clipId, clip, { trackIndex, start: start === undefined ? undefined : sec(start) })
	});
	add("clip.insert", insertAction(edit));
	add("cut.set", cutAction(edit));
	type Placing = { clipId: string; start: number; trackIndex?: number };
	const place = ({ start, trackIndex }: Placing, from: number): ClipMove => ({ kind: "place", start, trackIndex: trackIndex ?? from });
	add<Placing>("clip.place", {
		description: "Moves a clip to another time, and to another track if one is given, unless another clip is in the way.",
		input: takes({ clipId: ID, start: number(START, 0), "trackIndex?": number(`${TOP}; the clip's own by default`) }, { clipId: "photo", start: 12 }),
		can: placing => atClip(placing.clipId, (track, index) => edit.getMoveRefusal(track, index, place(placing, track))) ?? undefined,
		run: placing => atClip(placing.clipId, (track, index) => edit.moveClipWithMatte(track, index, place(placing, track)))
	});
	const splitOne: Action<{ clipId: string; time?: number }> = {
		description: "One clip.",
		input: takes({ clipId: ID, "time?": number(`${IN_VIDEO}, within the clip; the playhead by default`) }, { clipId: "film", time: 3 }),
		can: ({ clipId, time }) => atClip(clipId, (track, index) => edit.getSplitRefusal(track, index, time)) ?? undefined,
		run: ({ clipId, time }) => atClip(clipId, (track, index) => edit.splitClip(track, index, time))
	};
	type Cuts = Several & { time?: number };
	const splitsUnder = ({ clipIds, time = edit.playbackTime }: Cuts) => {
		const under = clipIds.filter(clipId => {
			const clip = edit.getResolvedClipById(clipId);
			return clip && isInsideClip(clip.start, clip.length, time, 1 / edit.getOutputFps());
		});
		return forEach("clip.split", under, { time });
	};
	const splitSeveral: Action<Cuts> = {
		description: "Several, as one undo step: those that play at that time are cut, and the others stay whole.",
		input: takes({ clipIds: list(ID), "time?": number(`${IN_VIDEO}; the playhead by default`) }, { clipIds: ["film", "title"], time: 3 }),
		can: cuts => {
			const refused = splitsUnder(cuts).map(refusal);
			return refused.includes(undefined) ? undefined : (refused[0] ?? "Move the playhead over one of these clips");
		},
		run: cuts => edit.runGroup(splitsUnder(cuts).filter(split => refusal(split) === undefined))
	};
	add("clip.split", either("Cuts clips in two, of which the first keeps the id.", isSeveral, splitSeveral, splitOne));
	const trimTo: Action<{ clipId: string; edge: "start" | "end"; time?: number }> = {
		description: `To a time within the clip. Trimmed at its start, the clip then begins at that time, except ${NO_GAPS}.`,
		input: takes(
			{ clipId: ID, edge: choice(["start", "end"]), "time?": number(`${IN_VIDEO}; the playhead by default`) },
			{ clipId: "photo", edge: "end", time: 10 }
		),
		can: ({ clipId, edge, time }) => atClip(clipId, (track, index) => edit.getTrimRefusal(track, index, edge, time)) ?? undefined,
		run: ({ clipId, edge, time }) => atClip(clipId, (track, index) => edit.trimClipToPlayhead(track, index, edge, time))
	};
	add(
		"clip.trim",
		either(
			"Moves the start or the end of a clip, so that less of it plays, or more.",
			payload => "by" in payload,
			changes.action("clip.trim"),
			trimTo
		)
	);
	type Step = { clipId: string; direction: -1 | 1 };
	const stepping = (kind: "nudge" | "track", description: string, ways: string): Action<Step> => ({
		description,
		input: takes({ clipId: ID, direction: choice([-1, 1], ways) }, { clipId: "photo", direction: -1 }),
		can: ({ clipId, direction }: Step) => atClip(clipId, (track, index) => edit.getMoveRefusal(track, index, { kind, direction })) ?? undefined,
		run: ({ clipId, direction }: Step) => atClip(clipId, (track, index) => edit.moveClipWithMatte(track, index, { kind, direction }))
	});
	add<Step>("clip.stepFrame", stepping("nudge", "Moves a clip one frame along its track.", "-1 is earlier, and 1 later"));
	add<Step>(
		"clip.stepTrack",
		stepping("track", "Moves a clip to the next track, at the same time, unless another clip is in the way.", "-1 is up, and 1 down")
	);
	const layering = (track: number, { to, above }: { to: Layer; above?: number }): ClipMove => {
		const main = closedTrackOf(edit)?.index ?? 0;
		return { kind: "layer", to, above: above ?? (track < main ? main : undefined) };
	};
	add<{ clipId: string; to: Layer; above?: number }>("clip.layer", {
		description: "Takes a clip over or under others that show at the same time, and leaves when it plays.",
		input: takes(
			{
				clipId: ID,
				to: choice(LAYERS, "forward and backward pass the next one, front and back all of them"),
				"above?": number(
					"The index of a track to stay over, where 0 is the top one; by default the main track, if the clip is over it and the layout keeps it without gaps"
				)
			},
			{ clipId: "title", to: "back" }
		),
		can: ({ clipId, ...layer }) =>
			LAYERS.includes(layer.to)
				? (atClip(clipId, (track, index) => edit.getMoveRefusal(track, index, layering(track, layer))) ?? undefined)
				: 'Give to as "forward", "backward", "front" or "back"',
		run: ({ clipId, ...layer }) => atClip(clipId, (track, index) => edit.moveClipWithMatte(track, index, layering(track, layer)))
	});
	add("clip.change", changes.action("clip.change"));
	add("clip.flip", changes.action("clip.flip"));
	add("clip.crop", changes.action("clip.crop"));
	add("clip.replace", changes.action("clip.replace"));
	add("clip.slip", changes.action("clip.slip"));
	add("clip.speed", changes.action("clip.speed"));
	add("clip.volume", changes.action("clip.volume"));
	add("clip.mute", changes.action("clip.mute"));
	add("clip.fade", changes.action("clip.fade"));
	add("clip.duck", changes.action("clip.duck"));
	add("clip.motion", changes.action("clip.motion"));
	add("clip.filter", changes.action("clip.filter"));
	add("clip.adjust", changes.action("clip.adjust"));
	add("clip.color", changes.action("clip.color"));
	add("clip.style", changes.action("clip.style"));
	add("clip.copyLook", changes.action("clip.copyLook"));
	add("caption.add", captionAction(edit));
	add<{ clipId: string; newId?: string }>("clip.duplicate", {
		description: `Copies a clip to right after its end, on a new track on top where another clip is in the way, except ${NO_GAPS}, where the clips after it make room.`,
		input: takes({ clipId: ID, "newId?": NEW_ID }, { clipId: "photo", newId: "photo-2" }),
		can: ({ clipId, newId }) => atClip(clipId, () => edit.getNewIdRefusal(newId)),
		run: ({ clipId, newId }) =>
			atClip(clipId, (track, index) => {
				const onClosed = () => closedTrackOf(edit)?.clips.find(({ id }) => id === clipId);
				if (!onClosed()) return edit.duplicateClip(track, index, newId);
				return edit.addWith(() => {
					const clip = onClosed();
					const found = edit.getClipPositionById(clipId);
					if (!clip || !found) return "This clip isn't on the main track";
					const copy = { ...edit.asNewClip(clip as Clip), id: newId, start: sec(secondsFrom0(clip.start + clip.length)) } as ResolvedClip;
					return edit.getNewIdRefusal(newId) ?? { updates: [], adds: [new AddClipCommand(found.trackIndex, copy, found.clipIndex + 1)] };
				});
			})
	});
	add<{ clipId: string }>("clip.open", {
		description: "Does what a double-click on the clip does, which the layout and its plugins decide.",
		input: takes({ clipId: ID }, { clipId: "title" }),
		run: ({ clipId }) => {
			const player = edit.getPlayerByClipId(clipId);
			if (player) edit.getInternalEvents().emit(InternalEvent.CanvasClipDoubleClicked, { player });
		}
	});
	add<{ clipId: string }>("clip.focus", {
		description: "Highlights a clip on the timeline without selecting it.",
		input: takes({ clipId: ID }, { clipId: "photo" }),
		can: ({ clipId }) => atClip(clipId, () => undefined),
		run: ({ clipId }) => atClip(clipId, (track, index) => edit.focusClip(track, index))
	});
	add("clip.blur", {
		description: "Takes off the highlight of clip.focus.",
		run: () => edit.blurClip()
	});
	add<{ clipId: string | null }>("canvas.click", {
		description: "Does what a click on the picture does: selects a clip, or none.",
		input: takes({ clipId: orNull(text("Null for a click beside the clips, which clears the selection")) }, { clipId: "photo" }),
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
	return changes.live;
}
