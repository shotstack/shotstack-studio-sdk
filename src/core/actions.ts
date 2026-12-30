import type { CommandResult } from "./commands/types";
import { Listeners } from "./listeners";
import type { StudioActions } from "./plugins";
import { Registry } from "./registry";

/** How a layout shows an action it has never heard of. `icon` is SVG markup. One for a clip runs with `{ clipIds }`, the clips selected. */
export interface ActionButton {
	label: string;
	icon: string;
	for: "clip" | "project";
}

export interface Action<Payload = void> {
	button?: ActionButton;
	/** What it does, in one sentence, for whoever reads it in `actions.list()` */
	description?: string;
	/** What `run` takes, as a JSON Schema with a payload that works in its `examples`. It refuses nothing: `can` does. */
	input?: object;
	/** Return a reason to refuse. Buttons and handles ask often, so keep it cheap and change nothing. */
	can?(payload: Payload): string | void;
	run(payload: Payload): unknown;
}

/** Receives the action as it stands and returns the one to use. */
export type ActionWrapper<Payload = void> = (action: Action<Payload>) => Action<Payload>;

export interface KeyBinding {
	action: string;
	payload?: unknown;
	/** Defaults to true. False lets the browser act on the key too. */
	preventDefault?: boolean;
}

export type Gesture = "doubleTap";

const HELD = {
	Mod: (event: KeyboardEvent) => event.metaKey || event.ctrlKey,
	Alt: (event: KeyboardEvent) => event.altKey,
	Shift: (event: KeyboardEvent) => event.shiftKey
};
type Modifier = keyof typeof HELD;

interface Owned<T> {
	owner: string;
	value: T;
}

interface Chord {
	code: string;
	modifiers: Modifier[];
	stack: Registry<Owned<KeyBinding[]>>;
}

function parseKey(key: string): Omit<Chord, "stack"> {
	const parts = key.split("+");
	const code = parts.pop() ?? "";
	if (!code) throw new Error(`Key "${key}" names no key`);
	const modifiers = parts.map(part => {
		if (!(part in HELD)) throw new Error(`Key "${key}": the modifiers are Mod, Alt and Shift`);
		return part as Modifier;
	});
	return { code, modifiers: [...new Set(modifiers)].sort() };
}

/** The top of the stack wins. */
const topOf = <T>(stack?: Registry<Owned<T>>): Owned<T> | undefined => stack?.items().at(-1);

function stacked<T>(stack: Registry<Owned<T>>, entry: Owned<T>, describe: string): () => void {
	const top = topOf(stack);
	if (top?.owner && entry.owner && top.owner !== entry.owner) {
		console.warn(`Plugin "${entry.owner}" replaces ${describe} from plugin "${top.owner}"`);
	}
	return stack.add(entry);
}

/** @internal The reason of a run that found the edit as it would leave it. A group goes on past it. */
export const NOTHING_CHANGED = "Nothing changed";

/** @internal Why nothing changed, from what a run gave */
export function reasonOf(result: unknown): string | undefined {
	// The reason of another action it ran
	if (typeof result === "string") return result;
	const { status, message } = (result ?? {}) as Partial<CommandResult>;
	return status === "noop" ? (message ?? NOTHING_CHANGED) : undefined;
}

/** @internal Entries with an empty owner are ours, and replacing them never warns. Its listeners hear an action come or go. */
export class Actions extends Listeners {
	private readonly actions = new Map<string, Action<unknown>>();
	private readonly wrappers = new Map<string, Registry<ActionWrapper<unknown>>>();
	private readonly chords = new Map<string, Chord>();
	private readonly gestures = new Map<Gesture, Registry<Owned<string | undefined>>>();

	add<Payload>(name: string, action: Action<Payload>): () => void {
		if (this.actions.has(name)) throw new Error(`Action "${name}" already exists`);
		this.actions.set(name, action as Action<unknown>);
		this.emit();
		return () => {
			if (this.actions.get(name) !== action) return;
			this.actions.delete(name);
			this.emit();
		};
	}

	list(): ReturnType<StudioActions["list"]> {
		const bound = [...this.chords].flatMap(([key, { stack }]) => (topOf(stack)?.value ?? []).map(({ action }) => ({ action, key })));
		return [...this.actions].map(([name, { button, description, input }]) => ({
			name,
			...(button && { button: { ...button } }),
			...(description && { description }),
			...(input && { input: JSON.parse(JSON.stringify(input)) as object }),
			keys: [...new Set(bound.filter(({ action }) => action === name).map(({ key }) => key))]
		}));
	}

	/** @internal */
	has(name: string): boolean {
		return this.actions.has(name);
	}

	wrap<Payload>(name: string, wrapper: ActionWrapper<Payload>): () => void {
		const list = this.wrappers.get(name) ?? new Registry();
		this.wrappers.set(name, list);
		return list.add(wrapper as ActionWrapper<unknown>);
	}

	bindKey(owner: string, key: string, bindings: KeyBinding[]): () => void {
		const parsed = parseKey(key);
		const id = [...parsed.modifiers, parsed.code].join("+");
		const chord = this.chords.get(id) ?? { ...parsed, stack: new Registry() };
		this.chords.set(id, chord);
		return stacked(chord.stack, { owner, value: bindings }, `key ${id}`);
	}

	bindGesture(owner: string, gesture: Gesture, action: string | undefined): () => void {
		const stack = this.gestures.get(gesture) ?? new Registry();
		this.gestures.set(gesture, stack);
		return stacked(stack, { owner, value: action }, `gesture ${gesture}`);
	}

	/** A check that throws refuses, so a broken plugin leaves the editor locked rather than broken. */
	can(name: string, payload: unknown): string | undefined {
		try {
			const action = this.resolve(name);
			if (!action) return `Unknown action "${name}"`;
			const reason = action.can?.(payload);
			return typeof reason === "string" ? reason : undefined;
		} catch (error) {
			console.error(`Action "${name}" failed:`, error);
			return error instanceof Error ? error.message : String(error);
		}
	}

	/** Resolves to why nothing changed: a refusal, or what the run said after it passed the check */
	async run(name: string, payload: unknown): Promise<string | undefined> {
		const refused = this.can(name, payload);
		if (refused !== undefined) return refused;
		return reasonOf(await this.resolve(name)?.run(payload));
	}

	/** The most specific chord held runs the first of its bindings that can run. Modifiers a chord doesn't name are ignored. */
	handleKey(event: KeyboardEvent): boolean {
		const held = [...this.chords.values()]
			.filter(chord => chord.code === event.code && chord.modifiers.every(modifier => HELD[modifier](event)))
			.sort((a, b) => b.modifiers.length - a.modifiers.length);
		for (const chord of held) {
			const binding = topOf(chord.stack)?.value.find(({ action, payload }) => this.tryRun(action, payload));
			if (binding) {
				if (binding.preventDefault !== false) event.preventDefault();
				return true;
			}
		}
		return false;
	}

	gesture(gesture: Gesture, payload: unknown): void {
		const action = topOf(this.gestures.get(gesture))?.value;
		if (action !== undefined) this.tryRun(action, payload);
	}

	private resolve(name: string): Action<unknown> | undefined {
		const action = this.actions.get(name);
		// The first wrapper installed ends up outermost, so wrappers run in install order
		return action && (this.wrappers.get(name)?.items() ?? []).reduceRight((inner, wrapper) => wrapper(inner), action);
	}

	/** A run that fails is logged, and still takes the key or gesture. */
	private tryRun(name: string, payload: unknown): boolean {
		if (this.can(name, payload) !== undefined) return false;
		const failed = (error: unknown) => console.error(`Action "${name}" failed:`, error);
		try {
			Promise.resolve(this.resolve(name)?.run(payload)).catch(failed);
		} catch (error) {
			failed(error);
		}
		return true;
	}
}

/** @internal Runs an action from one of our controls, which has no place to say what a plugin's wrapper threw */
export function runLogged(actions: Pick<Actions, "run">, name: string, payload?: unknown): void {
	actions.run(name, payload).catch(error => console.error(`Action "${name}" failed:`, error));
}
