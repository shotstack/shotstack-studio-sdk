import { type Action, reasonOf } from "@core/actions";
import type { Edit, Transaction } from "@core/edit-session";
import { stripInternalProperties } from "@core/shared/clip-utils";
import { deepMerge, getNestedValue, isObject } from "@core/shared/utils";
import type { Clip, Crop, ResolvedClip } from "@schemas";

import { PICTURE } from "./picture";

/** What each action that `live` takes is given */
export interface ClipActionPayloads {
	/** Lays `change` over the clip, key by key. A key set to undefined is taken off. */
	"clip.change": { clipId: string; change: Partial<Clip> };
	/** Turns the clip over, or back */
	"clip.flip": { clipId: string; axis: "horizontal" | "vertical" };
	/** The share cut from each side, from 0 to 1. A side that isn't given stays, and null takes the crop off. */
	"clip.crop": { clipId: string; crop: Crop | null };
}

/** A change that follows a control, such as a slider, and settles as one undo step */
export interface Live<Payload> {
	/** Shows the action on the clip as it was before the first `show`, so give all of the change each time. A refused one leaves the last in place. */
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
	change(clip: ResolvedClip, payload: Payload, facts: Facts): Partial<Clip>;
}

type Name = keyof ClipActionPayloads;
/** @internal */
export type ClipActions = { [Key in Name]: ClipAction<ClipActionPayloads[Key]> };

const CLIP_ACTIONS: ClipActions = {
	// A whole clip that was read has an id
	"clip.change": { change: (_clip, { change }) => stripInternalProperties(change as Clip) },
	...PICTURE
};

/** A clip as a change finds it */
interface Found {
	clip: ResolvedClip;
	facts: Facts;
	/** The clip's fields written so far, as a transaction takes each one whole */
	fields: Set<string>;
}

/** What an action does to one clip, or why it can't */
interface Step {
	clipId: string;
	refused?: string;
	updates?: Partial<Clip>;
}

/** The paths of all that a change writes, such as "asset.volume" */
const written = (change: object, under = ""): string[] =>
	Object.entries(change).flatMap(([key, value]) =>
		isObject(value) && Object.keys(value).length ? written(value, `${under}${key}.`) : [`${under}${key}`]
	);

/** Of several clips, those that can change do. */
const refusalOf = (steps: readonly Step[]): string | undefined =>
	steps.every(({ refused }) => refused) ? (steps[0]?.refused ?? "No clip is selected") : undefined;

const take = (transaction: Transaction, steps: readonly Step[]): void =>
	steps.forEach(({ clipId, updates }) => updates && transaction.update(clipId, updates));

/** @internal */
export type ClipChanges = ReturnType<typeof clipChanges>;

/** @internal The actions that change clips, to add to the edit's own and to follow a control with */
export function clipChanges(edit: Edit) {
	const find = (clipId: string): Found | null => {
		const clip = edit.getResolvedClipById(clipId);
		const kept = edit.getDocument()?.getTemplateClip(clipId);
		return clip && kept ? { clip, facts: { kept }, fields: new Set() } : null;
	};

	/** A plugin can lock any path through `clip.set`, and a merge field locks its own, inside a list or an object that is replaced too. */
	const lockOf = (clipId: string, { clip, facts: { kept } }: Found, change: Partial<Clip>, next: object): string | undefined => {
		const bound = edit.getDocument()?.getClipBindings(clipId)?.keys() ?? [];
		return [...new Set([...written(change), ...bound])]
			.filter(path => [clip, kept].every(was => getNestedValue(next, path) !== getNestedValue(was, path)))
			.map(path => {
				// Words are edited around their merge fields
				const given = path === "asset.text" ? "template" : "value";
				return edit.actions.can("clip.set", { clipId, path, [given]: getNestedValue(next, path) });
			})
			.find(Boolean);
	};

	const plan = <Key extends Name>(name: Key, payload: ClipActionPayloads[Key], found = new Map<string, Found>()): Step[] => {
		const { clipId: only, clipIds = [only] } = payload as { clipId: string; clipIds?: readonly string[] };
		const { refuses, change } = CLIP_ACTIONS[name];
		return clipIds.map(clipId => {
			const at = found.get(clipId) ?? find(clipId);
			if (!at) return { clipId, refused: `No clip with id ${clipId}` };
			found.set(clipId, at);
			const refused = refuses?.(at.clip, payload, at.facts);
			if (refused) return { clipId, refused };
			const made = change(at.clip, payload, at.facts);
			const next: Record<string, unknown> = deepMerge({ ...at.facts.kept }, made);
			const locked = lockOf(clipId, at, made, next);
			if (locked) return { clipId, refused: locked };
			Object.keys(made).forEach(field => at.fields.add(field));
			return { clipId, updates: Object.fromEntries([...at.fields].map(field => [field, next[field]])) };
		});
	};

	return {
		action: <Key extends Name>(name: Key): Action<ClipActionPayloads[Key]> => ({
			can: payload => refusalOf(plan(name, payload)),
			run: payload => {
				const transaction = edit.beginTransaction();
				take(transaction, plan(name, payload));
				return transaction.commit();
			}
		}),
		live: <Key extends Name>(name: Key, begin: () => Transaction): Live<ClipActionPayloads[Key]> => {
			let open: Transaction | undefined;
			let refused: string | undefined;
			/** The clips as they were before the first `show` */
			let found = new Map<string, Found>();
			const end = () => {
				const ended = { open, refused };
				[open, refused, found] = [undefined, undefined, new Map()];
				return ended;
			};
			return {
				show: payload => {
					refused = edit.actions.can(name, payload);
					if (refused !== undefined) return;
					open ??= begin();
					take(open, plan(name, payload, found));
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
