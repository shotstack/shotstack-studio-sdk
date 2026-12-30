import { CommandQueue } from "./commands/command-queue";
import type { EditCommand } from "./commands/types";
import { MEDIA_LOAD_DEADLINE_MS } from "./shared/utils";

/** Past the time a file has to load, so that a step waiting for one says itself why it can't go on */
const LIMIT_MS = MEDIA_LOAD_DEADLINE_MS + 5_000;

/** Several changes that land as one. It has its turn on the edit's queue until they have, so its steps have a queue of their own. */
export class ChangeGroup {
	readonly queue = new CommandQueue();
	/** What its steps have changed so far */
	readonly made: EditCommand[] = [];
	/** Why none of it stays */
	refused?: string;
	over = false;
	/** Whether someone selected clips meanwhile */
	picked = false;
	/** Settles once its changes have stayed, or are taken back */
	turn?: Promise<unknown>;
	private timer?: ReturnType<typeof setTimeout>;
	private stop = (): void => {};
	private readonly stopped = new Promise<undefined>(resolve => {
		this.stop = () => resolve(undefined);
	});

	constructor(private readonly tooLong: () => string) {}

	/** Starts the time of the action under way, again if it has changed something */
	goesOn(): void {
		clearTimeout(this.timer);
		if (!this.over) this.timer = setTimeout(() => this.end(this.tooLong()), LIMIT_MS);
	}

	end(reason: string): void {
		this.refused ??= reason;
		this.stop();
	}

	/** Runs steps of it. A caller that goes on after a refusal among them doesn't save the group. */
	async part(steps: () => Promise<string | undefined>): Promise<string | undefined> {
		try {
			const reason = await steps();
			this.refused ??= reason;
			return reason;
		} catch (error) {
			this.refused ??= error instanceof Error ? error.message : String(error);
			throw error;
		}
	}

	/** Runs all its steps. Resolves to why it was refused. */
	async run(steps: () => Promise<string | undefined>): Promise<string | undefined> {
		try {
			await Promise.race([this.part(steps), this.stopped]);
			return this.refused;
		} finally {
			this.over = true;
			clearTimeout(this.timer);
			// A change that is part way lands before any is taken back
			await this.queue.enqueue(() => {});
		}
	}
}
