export interface Action<Payload = void> {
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
	stack: Owned<KeyBinding[]>[];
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

function added<T>(list: T[], entry: T): () => void {
	list.push(entry);
	return () => {
		const index = list.indexOf(entry);
		if (index >= 0) list.splice(index, 1);
	};
}

/** The top of the stack wins. */
function stacked<T>(stack: Owned<T>[], entry: Owned<T>, describe: string): () => void {
	const top = stack[stack.length - 1];
	if (top?.owner && entry.owner && top.owner !== entry.owner) {
		console.warn(`Plugin "${entry.owner}" replaces ${describe} from plugin "${top.owner}"`);
	}
	return added(stack, entry);
}

/** @internal Entries with an empty owner are ours, and replacing them never warns. */
export class Actions {
	private readonly actions = new Map<string, Action<unknown>>();
	private readonly wrappers = new Map<string, ActionWrapper<unknown>[]>();
	private readonly chords = new Map<string, Chord>();
	private readonly gestures = new Map<Gesture, Owned<string | undefined>[]>();

	add<Payload>(name: string, action: Action<Payload>): () => void {
		if (this.actions.has(name)) throw new Error(`Action "${name}" already exists`);
		this.actions.set(name, action as Action<unknown>);
		return () => {
			if (this.actions.get(name) === action) this.actions.delete(name);
		};
	}

	wrap<Payload>(name: string, wrapper: ActionWrapper<Payload>): () => void {
		const list = this.wrappers.get(name) ?? [];
		this.wrappers.set(name, list);
		return added(list, wrapper as ActionWrapper<unknown>);
	}

	bindKey(owner: string, key: string, bindings: KeyBinding[]): () => void {
		const parsed = parseKey(key);
		const id = [...parsed.modifiers, parsed.code].join("+");
		const chord = this.chords.get(id) ?? { ...parsed, stack: [] };
		this.chords.set(id, chord);
		return stacked(chord.stack, { owner, value: bindings }, `key ${id}`);
	}

	bindGesture(owner: string, gesture: Gesture, action: string | undefined): () => void {
		const stack = this.gestures.get(gesture) ?? [];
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

	async run(name: string, payload: unknown): Promise<boolean> {
		return !("refused" in (await this.attempt(name, payload)));
	}

	/** Our buttons read what a run resolved, to say why an edit that passed the check changed nothing */
	async attempt(name: string, payload: unknown): Promise<{ refused: string } | { returned: unknown }> {
		const action = this.resolve(name);
		if (!action) throw new Error(`Unknown action "${name}"`);
		const refused = this.can(name, payload);
		return refused === undefined ? { returned: await action.run(payload) } : { refused };
	}

	/** The most specific chord held runs the first of its bindings that can run. Modifiers a chord doesn't name are ignored. */
	handleKey(event: KeyboardEvent): boolean {
		const held = [...this.chords.values()]
			.filter(chord => chord.code === event.code && chord.stack.length > 0 && chord.modifiers.every(modifier => HELD[modifier](event)))
			.sort((a, b) => b.modifiers.length - a.modifiers.length);
		for (const chord of held) {
			const binding = chord.stack[chord.stack.length - 1].value.find(({ action, payload }) => this.tryRun(action, payload));
			if (binding) {
				if (binding.preventDefault !== false) event.preventDefault();
				return true;
			}
		}
		return false;
	}

	gesture(gesture: Gesture, payload: unknown): void {
		const stack = this.gestures.get(gesture) ?? [];
		const action = stack[stack.length - 1]?.value;
		if (action !== undefined) this.tryRun(action, payload);
	}

	private resolve(name: string): Action<unknown> | undefined {
		const action = this.actions.get(name);
		// The first wrapper installed ends up outermost, so wrappers run in install order
		return action && (this.wrappers.get(name) ?? []).reduceRight((inner, wrapper) => wrapper(inner), action);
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
