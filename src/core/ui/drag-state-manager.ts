import type { Edit, Transaction } from "@core/edit-session";
import type { ResolvedClip } from "@schemas";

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

	constructor(private readonly edit: Edit) {}

	/** A session the control still has open is committed first. */
	start(controlId: string, clipId: string): void {
		this.end(controlId);
		this.sessions.set(controlId, { clipId, transaction: this.edit.beginTransaction() });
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
		session?.transaction.commit();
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
