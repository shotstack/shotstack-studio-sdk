import type { Tween } from "@schemas";

import type { Action, ActionWrapper, Gesture, KeyBinding } from "./actions";
import type { CommandResult } from "./commands/types";
import type { Edit, Transaction } from "./edit-session";
import type { EditorState } from "./editor-state";
import { type EditEventMap, InternalEvent } from "./events/edit-events";
import type { Listener } from "./events/event-emitter";
import { Registry } from "./registry";
import { type Clip, ClipSchema } from "./schemas";
import { stripInternalProperties } from "./shared/clip-utils";
import type { InstalledHooks, TransactionHooks } from "./transactions";

// A new public Edit method reaches plugins only once it is listed here.
const EDIT_CALLS = [
	"play",
	"pause",
	"seek",
	"stop",
	"getEdit",
	"getClip",
	"getClipById",
	"getClipPositionById",
	"getTrack",
	"getPendingCaptures",
	"addClip",
	"addClipFromJson",
	"addSvgClip",
	"addTrack",
	"addTracksFromJson",
	"updateClip",
	"updateClipById",
	"moveClipById",
	"splitClip",
	"canSplitClip",
	"deleteClip",
	"deleteClipById",
	"canDeleteClip",
	"deleteTrack",
	"generateClip",
	"undo",
	"redo",
	"addFont",
	"setFonts",
	"setOutput",
	"setOutputSize",
	"getOutputSize",
	"setOutputFps",
	"getOutputFps",
	"setOutputFormat",
	"getOutputFormat",
	"setOutputDestinations",
	"getOutputDestinations",
	"setOutputResolution",
	"getOutputResolution",
	"setOutputAspectRatio",
	"getOutputAspectRatio",
	"setTimelineBackground",
	"getTimelineBackground",
	"refreshMergeFields",
	"captureFrame",
	"captureViewport"
] as const satisfies readonly (keyof Edit)[];
const EDIT_VALUES = ["playbackTime", "totalDuration", "isPlaying", "canUndo", "canRedo"] as const satisfies readonly (keyof Edit)[];

export type PluginEdit = Readonly<Pick<Edit, (typeof EDIT_CALLS)[number] | (typeof EDIT_VALUES)[number]>>;

function publicCalls(edit: Edit): PluginEdit {
	const calls: Record<string, unknown> = {};
	EDIT_CALLS.forEach(name => {
		calls[name] = (edit[name] as (...args: unknown[]) => unknown).bind(edit);
	});
	EDIT_VALUES.forEach(name => Object.defineProperty(calls, name, { get: () => edit[name], enumerable: true }));
	return Object.freeze(calls) as PluginEdit;
}

export interface PluginActions {
	add<Payload = void>(name: string, action: Action<Payload>): void;
	wrap<Payload = void>(name: string, wrapper: ActionWrapper<Payload>): void;
	/** With no bindings, the key does nothing. */
	bindKey(key: string, ...bindings: Array<string | KeyBinding>): void;
	/** With no action, the gesture does nothing. */
	bindGesture(gesture: Gesture, action?: string): void;
	can<Payload = void>(name: string, payload?: Payload): string | void;
	run<Payload = void>(name: string, payload?: Payload): Promise<boolean>;
	/** Runs the action, and resolves to why it changed nothing, worded for people: its refusal, as `can` gives it, or what the edit said. Undefined once it has run. */
	attempt<Payload = void>(name: string, payload?: Payload): Promise<string | undefined>;
}

export interface PluginEditorState {
	get(): EditorState;
	/** Hears each change until the returned call. */
	on(listener: (state: EditorState) => void): () => void;
}

/** Times are seconds from the clip's start */
export interface PluginKeyframes {
	/** Past a trimmed end too, each with the easing of its curve to the next. Null while the property holds an animation Studio can show but not edit. */
	get(clipId: string, path: string): Array<{ time: number; value: number; easing?: Tween["easing"] }> | null;
	/** Null when the property isn't a number */
	valueAt(clipId: string, path: string, time: number): number | null;
	/** Hears each change to keyframes, a first one waiting outside the edit included, until the returned call */
	on(listener: () => void): () => void;
}

export interface PluginMergeFields {
	/** The field a property holds, or the first one its text does. Null where `getEdit()` writes no placeholder. */
	forProperty(clipId: string, path: string): string | null;
	/** Puts each field's value in place of its placeholder. One no field answers stays as written. */
	resolve(text: string): string;
}

export interface PluginContext {
	readonly edit: PluginEdit;
	/** Aborted when the plugin is removed or the edit is disposed. */
	readonly signal: AbortSignal;
	/** Until the returned call, or the plugin's removal */
	on<K extends keyof EditEventMap>(event: K, listener: Listener<EditEventMap[K]>): () => void;
	unstable_onTransaction(hooks: TransactionHooks): void;
	readonly unstable_actions: PluginActions;
	readonly unstable_state: PluginEditorState;
	readonly unstable_keyframes: PluginKeyframes;
	/** For the plugin's own drags. Removing the plugin cancels one still open. */
	readonly unstable_beginTransaction: () => Transaction;
	readonly unstable_mergeFields: PluginMergeFields;
}

export interface StudioPlugin<Api = void> {
	/** Unique per edit. Prefix it with your package name. */
	name: string;
	setup(context: PluginContext): Api;
}

/** Undoes a plugin's change once: as the signal aborts, or before that by the call returned. A plugin can go while it makes the change. An aborted signal means that it has, and the change is undone at once. */
function undoWith(signal: AbortSignal, undo: () => void): () => void {
	let undone = false;
	const undoOnce = (): void => {
		if (undone) return;
		undone = true;
		signal.removeEventListener("abort", undoOnce);
		undo();
	};
	if (signal.aborted) undoOnce();
	else signal.addEventListener("abort", undoOnce);
	return undoOnce;
}

/** @internal */
export class PluginHost {
	readonly transactionHooks = new Registry<InstalledHooks>();
	/** The plugin whose `clip.focus` highlights a clip, as its signal. The edit clears it at every focus and blur. */
	focusOwner: AbortSignal | null = null;
	private readonly installed = new Map<string, AbortController>();
	private readonly calls: PluginEdit;
	private disposed = false;

	constructor(private readonly edit: Edit) {
		this.calls = publicCalls(edit);
	}

	use<Api>(plugin: StudioPlugin<Api>): Api {
		const { name } = plugin;
		if (this.disposed) throw new Error(`Plugin "${name}" cannot be installed: the edit is disposed`);
		if (this.installed.has(name)) throw new Error(`Plugin "${name}" is already installed`);
		const controller = new AbortController();
		this.installed.set(name, controller);
		const undo = (error: unknown): never => {
			// An async setup can fail after the same name has been removed and installed again
			if (this.installed.get(name) === controller) this.installed.delete(name);
			controller.abort();
			throw error;
		};
		try {
			const api = plugin.setup(this.contextFor(name, controller.signal));
			return api instanceof Promise ? (api.catch(undo) as Api) : api;
		} catch (error) {
			return undo(error);
		}
	}

	remove(name: string): void {
		const controller = this.installed.get(name);
		this.installed.delete(name);
		controller?.abort();
	}

	dispose(): void {
		this.disposed = true;
		[...this.installed.keys()].reverse().forEach(name => this.remove(name));
	}

	private contextFor(name: string, signal: AbortSignal): PluginContext {
		const { edit, transactionHooks } = this;
		const { actions } = edit;
		const untilGivenBack = (register: () => () => void): (() => void) => (signal.aborted ? () => {} : undoWith(signal, register()));
		const whileInstalled = (register: () => () => void): void => {
			untilGivenBack(register);
		};
		const logged =
			<Payload>(handler: (payload: Payload) => unknown) =>
			async (payload: Payload): Promise<void> => {
				try {
					await handler(payload);
				} catch (error) {
					console.error(`[${name}]`, error);
				}
			};
		const endFocus = (): void => {
			if (this.focusOwner === signal) edit.blurClip();
		};
		whileInstalled(() => endFocus);
		const sent = async <Result>(action: string, payload: unknown, send: () => Promise<Result>): Promise<Result> => {
			if (action !== "clip.focus") return send();
			// Owned as it lands: a wrapper can refuse it, or hold it while another clip takes the focus or the plugin goes
			const off = edit.getInternalEvents().on(InternalEvent.ClipFocused, () => {
				if (edit.editorState.get().focusedClip === (payload as { clipId?: string } | undefined)?.clipId) this.focusOwner = signal;
			});
			try {
				return await send();
			} finally {
				off();
				if (signal.aborted) endFocus();
			}
		};

		return {
			edit: this.calls,
			signal,
			on: (event, listener) => untilGivenBack(() => edit.events.on(event, logged(listener))),
			unstable_onTransaction: hooks => whileInstalled(() => transactionHooks.add({ plugin: name, hooks })),
			unstable_actions: {
				add: (action, definition) => whileInstalled(() => actions.add(action, definition)),
				wrap: (action, wrapper) => whileInstalled(() => actions.wrap(action, wrapper)),
				bindKey: (key, ...bindings) =>
					whileInstalled(() =>
						actions.bindKey(
							name,
							key,
							bindings.map(binding => (typeof binding === "string" ? { action: binding } : binding))
						)
					),
				bindGesture: (gesture, action) => whileInstalled(() => actions.bindGesture(name, gesture, action)),
				can: (action, payload) => actions.can(action, payload),
				run: (action, payload) => sent(action, payload, () => actions.run(action, payload)),
				attempt: async (action, payload) => {
					const outcome = await sent(action, payload, () => actions.attempt(action, payload));
					if ("refused" in outcome) return outcome.refused;
					const { status, message } = (outcome.returned ?? {}) as Partial<CommandResult>;
					return status === "noop" ? (message ?? "Nothing changed") : undefined;
				}
			},
			unstable_state: {
				get: () => edit.editorState.get(),
				on: listener => untilGivenBack(() => edit.editorState.on(logged(listener)))
			},
			unstable_beginTransaction: () => {
				const transaction = edit.beginTransaction();
				const cancel = undoWith(signal, () => transaction.cancel());
				return {
					...transaction,
					update: (clipId, updates) => {
						const clip = edit.getDocumentClipById(clipId);
						// A plugin can pass on a whole clip it has read, id and all
						const given = stripInternalProperties(updates as Clip);
						if (clip && !ClipSchema.safeParse({ ...stripInternalProperties(clip), ...given }).success) return false;
						return transaction.update(clipId, given);
					},
					commit: () => {
						const committed = transaction.commit();
						// A settled transaction holds the clips it began from, so the signal lets it go
						cancel();
						return committed;
					},
					cancel
				};
			},
			unstable_keyframes: {
				get: (clipId, path) => edit.keyframes.get(clipId, path),
				valueAt: (clipId, path, time) => edit.keyframes.valueAt(clipId, path, time),
				on: listener => untilGivenBack(() => edit.keyframes.on(logged<void>(listener)))
			},
			unstable_mergeFields: {
				forProperty: (clipId, path) => edit.getMergeFieldForProperty(clipId, path),
				resolve: text => edit.resolveMergeFields(text)
			}
		};
	}
}
