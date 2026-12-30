import { ID, type Schema, takes } from "@core/action-input";
import { type Action, NOTHING_CHANGED, reasonOf } from "@core/actions";
import type { Edit, Transaction } from "@core/edit-session";
import { checkMerged, keepPlaceholders } from "@core/merge";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { freeAlias } from "@core/shared/source-clip-finder";
import { deepMerge, getNestedValue, isObject } from "@core/shared/utils";
import { type AudioAsset, ClipSchema, type Clip, type Crop, type ResolvedClip } from "@schemas";
import type { z } from "zod";

import { same } from "../transactions";

import { type Adjustment, type Filter, LOOK, type TextStyle } from "./look";
import { type Motion, MOTION, type SlowMotion, type WordMotion } from "./motion";
import { isCaptioned, PICTURE } from "./picture";
import { type Heard, SOUND } from "./sound";
import { lumaChanges, startOfNext, TIMING } from "./timing";

/** Some of it, at any depth. A list is given whole. */
export type Part<T> = T extends readonly unknown[] ? T : T extends object ? { [Key in keyof T]?: Part<T[Key]> } : T;

/** What each action that `live` takes is given */
export interface ClipActionPayloads {
	/** Lays `change` over the clip, key by key. A key set to undefined is taken off. */
	"clip.change": { clipId: string; change: Part<Clip> };
	/** Turns the clip over, or back */
	"clip.flip": { clipId: string; axis: "horizontal" | "vertical" };
	/** The share cut from each side, from 0 to 1. A side that isn't given stays, and null takes the crop off. */
	"clip.crop": { clipId: string; crop: Crop | null };
	/** Puts another file in the clip's place. The clip gets no longer, and ends with the file where that is shorter. */
	"clip.replace": { clipId: string; type: "image" | "video" | "audio"; src: string };
	/** `length` in seconds. Each clip takes it as far as its file lasts. */
	"clip.timing": { clipId: string; length: number } | { clipIds: readonly string[]; length: number };
	/** `by` in seconds of the clip, to the right. The clip keeps its start. */
	"clip.trim": { clipId: string; edge: "start" | "end"; by: number };
	/** Plays another part of the file, as long as the one before it. `by` in seconds of the clip, towards the end of the file. */
	"clip.slip": { clipId: string; by: number };
	/** Plays the same part of the file at this speed, or in this many seconds */
	"clip.speed": { clipId: string; speed: number } | { clipId: string; length: number };
	/** From 0 to 1. Its fades stay. */
	"clip.volume": { clipId: string; volume: number };
	/** Off gives each clip the volume it had. */
	"clip.mute": { clipIds: readonly string[]; on: boolean };
	/** In seconds, 0 for none. A side that isn't given stays. */
	"clip.fade": { clipId: string; in?: number; out?: number };
	/** Plays lower while the clips with these ids play. An empty list takes the duck off. `volume` is the level then, below the clip's own. */
	"clip.duck": { clipId: string; under?: readonly string[]; volume?: number };
	/** A part that isn't given stays, and null takes it off. `words` are a rich text's, and what isn't given of them stays too. */
	"clip.motion": { clipId: string; in?: Motion | null; out?: Motion | null; slow?: SlowMotion | null; words?: Partial<WordMotion> | null };
	/** Puts these before the clip's own filters, in place of the named look there. Null for none. */
	"clip.filter": { clipId: string; filters: readonly Filter[] | null };
	/** One of the clip's own filters, or several put back to where they change nothing. One that does nothing leaves, unless it `stays` for a keyframe. */
	"clip.adjust": ({ clipId: string; value: number; stays?: boolean } & Adjustment) | { clipId: string; reset: readonly Adjustment[] };
	/** Of words, or of a drawing that has only one */
	"clip.color": { clipId: string; color: string };
	/** One look of words in place of another. The font and size stay, unless the look has its own. */
	"clip.style": { clipId: string; style: TextStyle };
	/** All of a look, or `only` a part of it. `from` is a clip's id, or a clip as it once was. */
	"clip.copyLook": { clipIds: readonly string[]; from: string | Clip; only?: "text" | "motion" | "adjustments" };
}

/** What a layout knows of its clips and the edit format can't say */
export interface ClipRules {
	/** How many of a clip's first filters are a named look, which `clip.filter` replaces. None by default. */
	named?(filters: readonly Filter[]): number;
	/** Keeps the clips of the main track back to back from 0, whatever changes them */
	closed?: boolean;
	/** Whether a picture doesn't make its track the main one, such as a logo. None by default. */
	ignores?(clip: ResolvedClip): boolean;
	/** Whether what starts over a clip of a closed main track goes along when that clip moves. Asked at each change. */
	carries?(): boolean;
}

/** A change that follows a control, such as a slider, and settles as one undo step */
export interface Live<Payload> {
	/** Shows the action on the clip as it is without the `show` before, so give all of the change each time. A refused one leaves the last in place. */
	show(payload: Payload): void;
	/** Resolves to why nothing changed, as `run` does. The next `show` starts another change. */
	commit(): Promise<string | undefined>;
	cancel(): void;
}

/** @internal */
export interface Facts {
	/** The clip as the edit keeps it, with its merge fields and its words for times */
	kept: Clip;
	/** How long the file that the action `reads` is, in seconds. Undefined until something has read it, and where nothing can. */
	lasts?: number;
	/** When the next clip on its track starts that it doesn't play over, and that wouldn't move along with it */
	nextStart?: number;
	/** The clip's sound from before it was muted */
	heard?: Heard;
	/** What other clips name a clip by. Undefined for one that isn't in the edit. */
	aliasOf?(clipId: string): string | undefined;
	/** Whether captions are written from what is said in it */
	captioned?: boolean;
	/** Another clip, as the edit keeps it */
	other?(clipId: string): Clip | null | undefined;
	named?: ClipRules["named"];
}

/** How an action changes a clip */
interface ClipAction<Payload> {
	description: string;
	input: Schema;
	/** The file whose length it depends on */
	reads?(clip: ResolvedClip, payload: Payload): string | undefined;
	/** The clips it names by their aliases. One without an alias gets it in the same undo step, as a saved edit has no ids. */
	names?(payload: Payload): readonly string[];
	/** Why it can't, worded for people */
	refuses?(clip: ResolvedClip, payload: Payload, facts: Facts): string | undefined;
	/** What it gives takes the place of the clip's own fields, each with all that is in it. */
	whole?: true;
	/** Only what is new, which is laid over the clip key by key. `can` calls this too, with a payload that can lack what isn't chosen yet. */
	change(clip: ResolvedClip, payload: Payload, facts: Facts): Part<Clip>;
}

type Name = keyof ClipActionPayloads;
/** @internal */
export type ClipActions = { [Key in Name]: ClipAction<ClipActionPayloads[Key]> };

const CLIP_ACTIONS: ClipActions = {
	"clip.change": {
		description: "Changes some properties of a clip, and leaves the rest of it.",
		input: takes(
			{
				clipId: ID,
				change: {
					type: "object",
					description:
						"Only what is new, as a clip of Shotstack's edit format has it, in the units of clip.set. Give a list whole. To take a property off, run clip.set without a value."
				}
			},
			{ clipId: "photo", change: { opacity: 0.5, offset: { x: 0.2, y: -0.1 } } }
		),
		// A whole clip that was read has an id
		change: (_clip, { change = {} }) => stripInternalProperties(change as Clip)
	},
	...PICTURE,
	...TIMING,
	...SOUND,
	...MOTION,
	...LOOK
};

/** What to lay over `was`, key by key, to be left with `next` alone */
const instead = (was: unknown, next: unknown): unknown =>
	isObject(was) && isObject(next) ? Object.fromEntries(Object.keys({ ...was, ...next }).map(key => [key, instead(was[key], next[key])])) : next;

/** The clip without the fields that a change left nothing in */
const withoutEmpty = (clip: Record<string, unknown>): Record<string, unknown> =>
	Object.fromEntries(
		Object.entries(clip).map(([field, value]) => [
			field,
			isObject(value) && Object.values(value).every(part => part === undefined) ? undefined : value
		])
	);

/** What an action does to one clip, or why it can't. `unread` is a file it depends on whose length isn't known yet. */
type Step = { clipId: string; unread?: string } & ({ refused: string } | { refused?: undefined; change: Part<Clip>; next: Record<string, unknown> });

/** The paths of all that a change writes, such as "asset.volume" */
const written = (change: object, under = ""): string[] =>
	Object.entries(change).flatMap(([key, value]) =>
		isObject(value) && Object.keys(value).length ? written(value, `${under}${key}.`) : [`${under}${key}`]
	);

/** A value of several kinds fails as each of them, and the one it got furthest into says the most. */
const deepest = (issue: z.core.$ZodIssue): z.core.$ZodIssue =>
	issue.code === "invalid_union" && issue.errors.length
		? issue.errors
				.flat()
				.map(deepest)
				.map(within => ({ ...within, path: [...issue.path, ...within.path] }))
				.reduce((first, next) => (next.path.length > first.path.length ? next : first))
		: issue;

const OR = new Intl.ListFormat("en-AU", { type: "disjunction" });
/** What the place takes, where a few words say it */
function wanted(issue: z.core.$ZodIssue): string | undefined {
	if (issue.code === "too_big" && issue.origin === "number") return `${issue.maximum} at most`;
	if (issue.code === "too_big" && issue.origin === "string") return `${issue.maximum} characters at most`;
	if (issue.code === "too_small" && issue.origin !== "string") return `${issue.minimum} at least`;
	// One value alone is only the first of those it takes
	if (issue.code === "invalid_value" && issue.values.length > 1 && issue.values.length <= 5) return `choose ${OR.format(issue.values.map(String))}`;
	if (issue.code !== "invalid_format") return undefined;
	// A number can also be a merge field, so the schema takes any text for a misspelt one
	if (issue.pattern?.includes("\\{")) return "text has to be a merge field, such as {{ NAME }}";
	return issue.pattern?.includes("#") ? "give a colour such as #ff8800" : undefined;
}

/** @internal Why the edit format refuses what is given, with the values of the `merge` fields in it. Null takes none. */
export function schemaRefusal(given: object, merge: unknown, schema: z.ZodType = ClipSchema, name = "A clip"): string | undefined {
	const { error, checked } = checkMerged(schema, given, merge);
	if (!error) return undefined;
	const issue = deepest(error.issues[0]);
	const path = issue.path.join(".");
	if (issue.code === "custom" && !path) return issue.message;
	if (issue.code === "unrecognized_keys") {
		const owner = path === "asset" ? `This ${getNestedValue(given, "asset.type")} clip` : path || name;
		return `${owner} has no ${issue.keys[0]}`;
	}
	const value = getNestedValue(checked, path);
	if (value === undefined) return `${path || name} is missing`;
	if (/^\{\{\s*\w+\s*\}\}$/.test(String(value)))
		return `${path} ${merge === null ? "takes a value, not a merge field" : "needs a value for its merge field"}`;
	return [`${path} can't take this value`, wanted(issue)].filter(Boolean).join(": ");
}

const WORDS = "Turn off the silenced words first: they need normal speed, one volume and no ducking";
const DUCKED = "Turn off ducking first: it needs normal speed and one volume";
/** What the edit's schema takes together and a render doesn't */
const CLASHES: ReadonlyArray<[reason: string, clashes: (sound: Partial<AudioAsset>) => boolean]> = [
	[WORDS, ({ mute, speed = 1 }) => !!mute && speed !== 1],
	[WORDS, ({ mute, volume }) => !!mute && Array.isArray(volume)],
	[WORDS, ({ mute, duck }) => !!mute && !!duck],
	[DUCKED, ({ duck, speed = 1 }) => !!duck && speed !== 1],
	[DUCKED, ({ duck, volume }) => !!duck && Array.isArray(volume)],
	["Choose a level below the clip's volume", ({ duck, volume = 1 }) => duck?.volume !== undefined && duck.volume >= Number(volume)]
];
/** Why a render refuses what the change brings. A clash that the clip came in with can stay, so that the clip can still be edited. */
const clashOf = (clip: ResolvedClip, change: Part<Clip>): string | undefined => {
	const [was, next] = [clip, deepMerge({ ...clip }, change)].map(({ asset }) => asset as Partial<AudioAsset>);
	return CLASHES.find(([, clashes]) => clashes(next) && !clashes(was))?.[0];
};

/** Of several clips, those that can change do. */
const refusalOf = (steps: readonly Step[]): string | undefined =>
	steps.every(({ refused }) => refused) ? (steps[0]?.refused ?? "No clip is selected") : undefined;

/** Writes each clip's fields whole, up to one that is refused, and returns why. A field in `fields`, which earlier steps wrote, goes back unless it's given again. */
function take(transaction: Transaction, steps: readonly Step[], fields = new Map<string, Set<string>>()): string | undefined {
	const taken = steps.every(step => {
		if (step.refused !== undefined) return true;
		const { clipId, change, next } = step;
		const all = new Set([...(fields.get(clipId) ?? []), ...Object.keys(change)]);
		fields.set(clipId, all);
		return transaction.update(clipId, Object.fromEntries([...all].map(field => [field, next[field]])));
	});
	return taken ? undefined : (transaction.refusal() ?? NOTHING_CHANGED);
}

/** @internal */
export type ClipChanges = ReturnType<typeof clipChanges>;

/** @internal The actions that change clips, to add to the edit's own and to follow a control with */
export function clipChanges(edit: Edit) {
	/** A plugin can lock any path through `clip.set`. A merge field locks its own, and what replaces a list or an object must hold it as many times. */
	const lockOf = (clipId: string, clip: object, kept: object, change: object, next: object): string | undefined => {
		const gone = [...(edit.getDocument()?.getClipBindings(clipId) ?? [])]
			.filter(([path, { placeholder }]) => {
				const [field] = path.split(".");
				const [uses, left] = [kept, next].map(of => JSON.stringify(getNestedValue(of, field) ?? null).split(JSON.stringify(placeholder)).length);
				return left < uses;
			})
			.map(([path]) => path);
		const changed = written(change).filter(path => [clip, kept].every(was => !same(getNestedValue(next, path), getNestedValue(was, path))));
		return [...new Set([...changed, ...gone])]
			.map(path => {
				// Words are edited around their merge fields
				const given = path === "asset.text" ? "template" : "value";
				return edit.actions.can("clip.set", { clipId, path, [given]: getNestedValue(next, path) });
			})
			.find(Boolean);
	};

	const stepOf = (clip: ResolvedClip, kept: Clip, change: Part<Clip>, whole = false): Step => {
		const laid = deepMerge({ ...kept }, change);
		// An asset of another type refuses the old one's fields, even undefined
		const next = keepPlaceholders(withoutEmpty(whole ? JSON.parse(JSON.stringify(laid)) : laid), clip, kept);
		const refused = schemaRefusal(next, edit.getDocument()?.getMergeFields()) ?? clashOf(clip, change) ?? lockOf(clip.id, clip, kept, change, next);
		return refused ? { clipId: clip.id, refused } : { clipId: clip.id, change, next };
	};

	const plan = <Key extends Name>(name: Key, payload: ClipActionPayloads[Key]): Step[] => {
		const { clipId: only, clipIds = [only] } = payload as { clipId: string; clipIds?: readonly string[] };
		const { reads, names, refuses, whole, change: changeOf } = CLIP_ACTIONS[name];
		const find = (clipId: string) => ({ clip: edit.getResolvedClipById(clipId), kept: edit.getDocument()?.getTemplateClip(clipId) });
		return clipIds.flatMap((clipId): Step[] => {
			const { clip, kept } = find(clipId);
			if (!clip || !kept) return [{ clipId, refused: "This clip isn't in the edit" }];
			const src = reads?.(clip, payload);
			const lasts = src === undefined ? undefined : edit.files.knownLength(src);
			const facts: Facts = {
				kept,
				lasts,
				get nextStart() {
					return startOfNext(edit, clip, facts);
				},
				heard: edit.heard.get(clipId),
				get captioned() {
					return isCaptioned(edit, kept.alias);
				},
				aliasOf: id => {
					const named = find(id).kept;
					return named ? (named.alias ?? freeAlias(edit, id)) : undefined;
				},
				other: id => find(id).kept,
				named: edit.clipRules.items().at(-1)?.named
			};
			const refused = refuses?.(clip, payload, facts);
			if (refused) return [{ clipId, refused }];
			const made = changeOf(clip, payload, facts);
			const change = whole
				? Object.fromEntries(Object.entries(made).map(([field, value]) => [field, instead(kept[field as keyof Clip], value)]))
				: made;
			const step = stepOf(clip, kept, change, whole);
			if (step.refused !== undefined) return [step];
			const named = (names?.(payload) ?? []).filter(id => !find(id).kept?.alias).map(id => ({ id, change: { alias: freeAlias(edit, id) } }));
			const others = [...(reads ? lumaChanges(edit, clip, change, facts) : []), ...named].flatMap(other => {
				const found = find(other.id);
				return found.clip && found.kept ? [stepOf(found.clip, found.kept, other.change)] : [];
			});
			const held = others.find(other => other.refused !== undefined)?.refused;
			if (held !== undefined) return [{ clipId, refused: held }];
			// A matte that is one of the clips takes what was asked for it
			return [{ ...step, unread: lasts === undefined ? src : undefined }, ...others.filter(other => !clipIds.includes(other.clipId))];
		});
	};
	const read = (steps: readonly Step[]) => steps.flatMap(({ unread }) => (unread === undefined ? [] : [edit.files.length(unread)]));

	return {
		action: <Key extends Name>(name: Key): Action<ClipActionPayloads[Key]> => ({
			description: CLIP_ACTIONS[name].description,
			input: CLIP_ACTIONS[name].input,
			can: payload => refusalOf(plan(name, payload)),
			run: payload => {
				const settle = () =>
					edit.withoutPreviews(
						() => {
							const steps = plan(name, payload);
							// What the file allows can be refused where `can` saw nothing to change
							const refused = refusalOf(steps);
							if (refused !== undefined) return refused;
							const transaction = edit.beginTransaction();
							const failed = take(transaction, steps);
							if (failed === undefined) return transaction.commit();
							transaction.cancel();
							return failed;
						},
						{ afterLanding: true }
					);
				const reading = read(plan(name, payload));
				if (!reading.length) return settle();
				const { signal } = edit.life;
				const resume = edit.resuming();
				// Only a run with a file to read waits, so that the others land in the order they were asked for
				return Promise.all(reading).then<unknown>(() => (signal.aborted ? "The edit has closed" : resume(settle)));
			}
		}),
		live: <Key extends Name>(name: Key, begin: () => Transaction): Live<ClipActionPayloads[Key]> => {
			let open: Transaction | undefined;
			let refused: string | undefined;
			let shown: ClipActionPayloads[Key] | undefined;
			let fields = new Map<string, Set<string>>();
			const end = () => {
				const ended = { open, refused };
				[open, refused, shown, fields] = [undefined, undefined, undefined, new Map()];
				return ended;
			};
			const lay = (transaction: Transaction, steps: readonly Step[]) => {
				// A clip that only an earlier step changed goes back, and first, as a plugin can limit how many change
				const left = [...fields.keys()].filter(id => !steps.some(({ clipId }) => clipId === id));
				const back = left.flatMap((clipId): Step[] => {
					const kept = edit.getDocument()?.getTemplateClip(clipId);
					return kept ? [{ clipId, change: {}, next: { ...kept } }] : [];
				});
				return take(transaction, [...back, ...steps], fields);
			};
			return {
				// Written with the previews off too, so that another change showing in the same field is put back beside this one
				show: payload =>
					edit.withoutPreviews(
						() => {
							refused = edit.actions.can(name, payload);
							if (refused !== undefined) return;
							// `can` is a wrapper's to answer, so it can pass what the plan refuses
							const steps = plan(name, payload);
							refused = refusalOf(steps);
							if (refused !== undefined) return;
							if (!open) read(steps);
							open ??= begin();
							const failed = lay(open, steps);
							if (failed === undefined) shown = payload;
							else if (shown) lay(open, plan(name, shown));
							else end().open?.cancel();
							refused = failed;
						},
						{ afterLanding: true }
					),
				commit: async () => {
					const ended = end();
					return ended.open ? reasonOf(await ended.open.commit()) : ended.refused;
				},
				cancel: () => end().open?.cancel()
			};
		}
	};
}
