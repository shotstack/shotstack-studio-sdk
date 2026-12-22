import type { Clip, Font, MergeField, Output } from "@schemas";

import type { EditDocument } from "./edit-document";
import { stripInternalProperties } from "./shared/clip-utils";

export interface ClipChange {
	readonly id: string;
	readonly before: { readonly track: number; readonly clip: Clip } | null;
	readonly after: { readonly track: number; readonly clip: Clip } | null;
}

export interface TransactionChange {
	readonly phase: "preview" | "commit";
	readonly clips: readonly ClipChange[];
	readonly output: { readonly before: Output; readonly after: Output } | null;
	readonly fonts: { readonly before: readonly Font[]; readonly after: readonly Font[] } | null;
	readonly merge: { readonly before: readonly MergeField[]; readonly after: readonly MergeField[] } | null;
}

export interface ClipUpdate {
	readonly id: string;
	readonly updates: Partial<Clip>;
}

export interface TransactionHooks {
	/** Return a reason to refuse the change. */
	veto?(change: TransactionChange): string | void;
	/** Commit only. Return clip updates to apply as part of the same change. */
	append?(change: TransactionChange): readonly ClipUpdate[] | void;
}

/** @internal */
export type ClipState = NonNullable<ClipChange["before"]>;

/** @internal */
export interface InstalledHooks {
	readonly plugin: string;
	readonly hooks: TransactionHooks;
}

/** @internal */
export interface EditState {
	readonly clips: ReadonlyMap<string, ClipState>;
	readonly output: Output;
	/** As stored: undefined when the edit has no `fonts`. */
	readonly fonts: readonly Font[] | undefined;
	readonly merge: readonly MergeField[] | undefined;
}

/** @internal Copies of the clips with their placeholders, all of them or only those in `ids`, the output, the fonts and the merge values. */
export function readState(document: EditDocument, ids?: ReadonlySet<string>): EditState {
	const clips = new Map<string, ClipState>();
	document.getTracks().forEach((track, index) => {
		for (const clip of track.clips as Array<Clip & { id?: string }>) {
			if (clip.id && (!ids || ids.has(clip.id))) clips.set(clip.id, { track: index, clip: stripInternalProperties(document.templateOf(clip)) });
		}
	});
	return {
		clips,
		output: structuredClone(document.getOutput()),
		fonts: structuredClone(document.getTimeline().fonts),
		merge: structuredClone(document.getMergeFields())
	};
}

/** @internal */
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** @internal */
export function changeSince(before: EditState, after: EditState, phase: TransactionChange["phase"]): TransactionChange {
	const ids = new Set([...before.clips.keys(), ...after.clips.keys()]);
	const clips = [...ids].flatMap(id => {
		const was = before.clips.get(id) ?? null;
		const now = after.clips.get(id) ?? null;
		return was && now && was.track === now.track && same(was.clip, now.clip) ? [] : [{ id, before: was, after: now }];
	});
	return {
		phase,
		clips,
		output: same(before.output, after.output) ? null : { before: before.output, after: after.output },
		fonts: same(before.fonts ?? [], after.fonts ?? []) ? null : { before: before.fonts ?? [], after: after.fonts ?? [] },
		merge: same(before.merge ?? [], after.merge ?? []) ? null : { before: before.merge ?? [], after: after.merge ?? [] }
	};
}

function call<T>(plugin: string, hook: string, run: () => T): T {
	try {
		return run();
	} catch (error) {
		throw new Error(`Plugin "${plugin}" failed in ${hook}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
}

/** @internal The first refusal, naming its plugin. Each hook gets its own copy of the change. */
export function vetoOf(installed: readonly InstalledHooks[], change: TransactionChange): string | null {
	for (const { plugin, hooks } of installed) {
		const reason = hooks.veto && call(plugin, "veto", () => hooks.veto?.(structuredClone(change)));
		if (reason) return `Refused by plugin "${plugin}": ${reason}`;
	}
	return null;
}

/** @internal */
export function appendsOf(installed: readonly InstalledHooks[], change: TransactionChange): Array<{ plugin: string; update: ClipUpdate }> {
	return installed.flatMap(({ plugin, hooks }) =>
		hooks.append ? (call(plugin, "append", () => hooks.append?.(structuredClone(change))) || []).map(update => ({ plugin, update })) : []
	);
}
