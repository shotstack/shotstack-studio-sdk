import type { Transaction } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import type { ResolvedClip } from "@schemas";

import { isEditable } from "./layout-tier";

/**
 * Represents an active drag session for a specific UI control.
 */
export interface DragSession {
	/** The clip being modified during this drag */
	clipId: string;
	transaction: Transaction;
}

/**
 * Holds per-control drag sessions, each writing through its own transaction,
 * so a drag previews live and lands in the undo history as one entry.
 */
export class DragStateManager {
	private sessions = new Map<string, DragSession>();

	/** `redraw` runs once a commit has changed nothing, as the control still shows the value dragged to. */
	constructor(
		private readonly context: Pick<PluginContext, "unstable_beginTransaction" | "signal">,
		private readonly redraw: () => void
	) {
		// Heard ahead of the transactions begun later, which cancel as the plugin goes
		context.signal.addEventListener("abort", () => this.clear());
	}

	/** A session the control still has open is committed first. Does nothing without a clip. */
	start(controlId: string, clipId: string | null): void {
		if (!clipId) return;
		this.end(controlId);
		this.sessions.set(controlId, { clipId, transaction: this.context.unstable_beginTransaction() });
	}

	/** Previews the updates on the session's clip. False when the control has no session or a plugin refuses them. */
	update(controlId: string, updates: Partial<ResolvedClip>): boolean {
		const session = this.sessions.get(controlId);
		return session ? session.transaction.update(session.clipId, updates) : false;
	}

	get(controlId: string): DragSession | null {
		return this.sessions.get(controlId) ?? null;
	}

	/** Commits the session's writes as one undo entry. */
	end(controlId: string): DragSession | null {
		const session = this.abandon(controlId);
		session?.transaction.commit().then(({ status }) => {
			if (status === "success") return;
			const field = document.activeElement;
			const typing = field instanceof HTMLInputElement && isEditable(field) ? field : null;
			const typed = typing?.value ?? "";
			this.redraw();
			// What is being typed is newer than the clip
			if (typing) typing.value = typed;
		});
		return session;
	}

	/** Ends the session without settling it: its writes stay in the document, with no undo entry. */
	abandon(controlId: string): DragSession | null {
		const session = this.get(controlId);
		this.sessions.delete(controlId);
		return session;
	}

	/** Commits every session, or only those on `clipId`, so the document stays as the user sees it and can be undone. */
	clear(clipId?: string): void {
		for (const [controlId, session] of this.sessions) {
			if (!clipId || session.clipId === clipId) this.end(controlId);
		}
	}

	isDragging(controlId: string): boolean {
		return this.sessions.has(controlId);
	}
}
