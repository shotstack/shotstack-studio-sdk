import { type Action, reasonOf } from "@core/actions";
import type { Edit, Transaction } from "@core/edit-session";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { deepMerge, getNestedValue, isObject } from "@core/shared/utils";
import { ClipSchema, type Clip, type Crop, type ResolvedClip } from "@schemas";
import type { z } from "zod";

import { same } from "../transactions";

import { PICTURE } from "./picture";

/** Some of it, at any depth. A list is given whole. */
type Part<T> = T extends readonly unknown[] ? T : T extends object ? { [Key in keyof T]?: Part<T[Key]> } : T;

/** What each action that `live` takes is given */
export interface ClipActionPayloads {
	/** Lays `change` over the clip, key by key. A key set to undefined is taken off. */
	"clip.change": { clipId: string; change: Part<Clip> };
	/** Turns the clip over, or back */
	"clip.flip": { clipId: string; axis: "horizontal" | "vertical" };
	/** The share cut from each side, from 0 to 1. A side that isn't given stays, and null takes the crop off. */
	"clip.crop": { clipId: string; crop: Crop | null };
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
}

/** @internal How an action changes a clip */
export interface ClipAction<Payload> {
	/** Why it can't, worded for people */
	refuses?(clip: ResolvedClip, payload: Payload, facts: Facts): string | undefined;
	/** Only what is new, which is laid over the clip key by key. `can` calls this too, with a payload that can lack what isn't chosen yet. */
	change(clip: ResolvedClip, payload: Payload, facts: Facts): Part<Clip>;
}

type Name = keyof ClipActionPayloads;
/** @internal */
export type ClipActions = { [Key in Name]: ClipAction<ClipActionPayloads[Key]> };

const CLIP_ACTIONS: ClipActions = {
	// A whole clip that was read has an id
	"clip.change": { change: (_clip, { change = {} }) => stripInternalProperties(change as Clip) },
	...PICTURE
};

/** What an action does to one clip, or why it can't */
type Step = { clipId: string } & ({ refused: string } | { refused?: undefined; change: Part<Clip>; next: Record<string, unknown> });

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

/** Why the edit's schema refuses the clip */
function schemaRefusal(clip: Record<string, unknown>): string | undefined {
	const { error } = ClipSchema.safeParse(clip);
	if (!error) return undefined;
	const issue = deepest(error.issues[0]);
	const path = issue.path.join(".");
	if (issue.code === "unrecognized_keys") {
		const owner = path === "asset" ? `This ${getNestedValue(clip, "asset.type")} clip` : path || "A clip";
		return `${owner} has no ${issue.keys[0]}`;
	}
	// A number can also be a merge field, so the schema takes any text for a misspelt one
	const isText = issue.code === "invalid_format" && issue.pattern?.includes("\\{");
	return `${path} can't take this value: ${isText ? "text has to be a merge field, such as {{ NAME }}" : issue.message}`;
}

/** Of several clips, those that can change do. */
const refusalOf = (steps: readonly Step[]): string | undefined =>
	steps.every(({ refused }) => refused) ? (steps[0]?.refused ?? "No clip is selected") : undefined;

/** Writes each clip's fields whole. One in `fields`, which earlier steps wrote, goes back unless it's given again. */
function take(transaction: Transaction, steps: readonly Step[], fields = new Map<string, Set<string>>()): void {
	steps.forEach(step => {
		if (step.refused !== undefined) return;
		const { clipId, change, next } = step;
		const all = new Set([...(fields.get(clipId) ?? []), ...Object.keys(change)]);
		fields.set(clipId, all);
		transaction.update(clipId, Object.fromEntries([...all].map(field => [field, next[field]])));
	});
}

/** @internal */
export type ClipChanges = ReturnType<typeof clipChanges>;

/** @internal The actions that change clips, to add to the edit's own and to follow a control with */
export function clipChanges(edit: Edit) {
	/** What `can` last worked out for a payload, for the `show` that asked it */
	const plans = new WeakMap<object, Step[]>();

	/** A plugin can lock any path through `clip.set`. A merge field locks its own, and what replaces a list or an object must still hold it. */
	const lockOf = (clipId: string, was: readonly object[], change: object, next: Record<string, unknown>): string | undefined => {
		const gone = [...(edit.getDocument()?.getClipBindings(clipId) ?? [])]
			.filter(([path, { placeholder }]) => !JSON.stringify(next[path.split(".")[0]] ?? null).includes(JSON.stringify(placeholder)))
			.map(([path]) => path);
		return [...new Set([...written(change), ...gone])]
			.filter(path => was.every(clip => !same(getNestedValue(next, path), getNestedValue(clip, path))))
			.map(path => {
				// Words are edited around their merge fields
				const given = path === "asset.text" ? "template" : "value";
				return edit.actions.can("clip.set", { clipId, path, [given]: getNestedValue(next, path) });
			})
			.find(Boolean);
	};

	const plan = <Key extends Name>(name: Key, payload: ClipActionPayloads[Key]): Step[] => {
		const { clipId: only, clipIds = [only] } = payload as { clipId: string; clipIds?: readonly string[] };
		const { refuses, change: changeOf } = CLIP_ACTIONS[name];
		return clipIds.map(clipId => {
			const clip = edit.getResolvedClipById(clipId);
			const kept = edit.getDocument()?.getTemplateClip(clipId);
			if (!clip || !kept) return { clipId, refused: `No clip with id ${clipId}` };
			const refused = refuses?.(clip, payload, { kept });
			if (refused) return { clipId, refused };
			const change = changeOf(clip, payload, { kept });
			const next: Record<string, unknown> = deepMerge({ ...kept }, change);
			const held = schemaRefusal(next) ?? lockOf(clipId, [clip, kept], change, next);
			return held ? { clipId, refused: held } : { clipId, change, next };
		});
	};

	return {
		action: <Key extends Name>(name: Key): Action<ClipActionPayloads[Key]> => ({
			can: payload => {
				const steps = plan(name, payload);
				plans.set(payload, steps);
				return refusalOf(steps);
			},
			run: payload => {
				const transaction = edit.beginTransaction();
				take(transaction, plan(name, payload));
				return transaction.commit();
			}
		}),
		live: <Key extends Name>(name: Key, begin: () => Transaction): Live<ClipActionPayloads[Key]> => {
			let open: Transaction | undefined;
			let refused: string | undefined;
			let fields = new Map<string, Set<string>>();
			const end = () => {
				const ended = { open, refused };
				[open, refused, fields] = [undefined, undefined, new Map()];
				return ended;
			};
			return {
				show: payload => {
					plans.delete(payload);
					const steps = edit.withoutPreviews(() => {
						refused = edit.actions.can(name, payload);
						// A wrapper can ask about another payload, or not ask on
						return refused === undefined ? (plans.get(payload) ?? plan(name, payload)) : [];
					});
					refused ??= refusalOf(steps);
					if (refused !== undefined) return;
					open ??= begin();
					take(open, steps, fields);
				},
				commit: async () => {
					const ended = end();
					return ended.open ? reasonOf(await ended.open.commit()) : ended.refused;
				},
				cancel: () => end().open?.cancel()
			};
		}
	};
}
