import type { DirectorCycleInput } from 'aidd-shared';

import { webLogger } from '../../logger.ts';

/**
 * Which Director chat sessions are in use, so the retention sweep never deletes one under a writer.
 *
 * A chat turn reads its session, awaits other work and only then writes to it; a cycle given a
 * session reads its messages and posts its notice after its own row is already terminal. Neither
 * shows in the database while it is in flight, so each holds the session here instead. Holds are
 * counted, because a turn's run_cycle tool starts a cycle on the session the turn already holds.
 * Every method is synchronous: with no await between a check and its mark, a hold and the sweep's
 * claim can never cross. One registry per panel process, which is where both the sweep and the
 * Director run.
 */
export class ChatSessionHolds {
	private readonly claimed = new Set<string>();
	private readonly counts = new Map<string, number>();

	/**
	 * Take a hold on a session.
	 * @param sessionId The session about to be read or written.
	 * @returns A release function that frees this hold once (a second call does nothing), or null
	 * when the sweep has claimed the session for deletion.
	 */
	hold(sessionId: string): (() => void) | null {
		if (this.claimed.has(sessionId)) return null;
		this.counts.set(sessionId, (this.counts.get(sessionId) ?? 0) + 1);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			const remaining = (this.counts.get(sessionId) ?? 1) - 1;
			if (remaining > 0) this.counts.set(sessionId, remaining);
			else this.counts.delete(sessionId);
		};
	}

	/**
	 * Claim sessions for deletion. A claimed session refuses every new hold until released.
	 * @param ids Candidate sessions.
	 * @returns The candidates nobody holds, now claimed.
	 */
	claimForPrune(ids: readonly string[]): string[] {
		const free = ids.filter((id) => !this.counts.has(id) && !this.claimed.has(id));
		for (const id of free) this.claimed.add(id);
		return free;
	}

	/**
	 * End a claim taken by claimForPrune.
	 * @param ids The sessions that were claimed.
	 */
	releasePrune(ids: readonly string[]): void {
		for (const id of ids) this.claimed.delete(id);
	}
}

export const chatSessionHolds = new ChatSessionHolds();

/**
 * Hold the session a cycle was given, from its admission to its last chat use.
 * @param input The cycle input, which may name a session.
 * @param holds The registry to hold it in.
 * @returns The input to run with (without the session when the hold was refused) and its release.
 */
export function holdCycleSession(
	input: DirectorCycleInput,
	holds: ChatSessionHolds = chatSessionHolds,
): { input: DirectorCycleInput; release: () => void } {
	const sessionId = input.sessionId;
	if (!sessionId) return { input, release: () => undefined };
	const release = holds.hold(sessionId);
	if (release) return { input, release };
	webLogger.info(
		{ sessionId },
		'Director chat session is being pruned; the cycle runs without it',
	);
	const withoutSession = { ...input };
	delete withoutSession.sessionId;
	return { input: withoutSession, release: () => undefined };
}

/**
 * Run a foreground cycle with its session held for the whole run.
 * @param input The cycle input, which may name a session.
 * @param run The cycle, given the input to run with.
 * @returns What the cycle returns.
 */
export async function withCycleSession<T>(
	input: DirectorCycleInput,
	run: (input: DirectorCycleInput) => Promise<T>,
): Promise<T> {
	const held = holdCycleSession(input);
	try {
		return await run(held.input);
	} finally {
		held.release();
	}
}
