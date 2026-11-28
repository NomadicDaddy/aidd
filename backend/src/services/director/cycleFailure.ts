import { scrubSecrets } from 'aidd-shared/lib/secretScrubber';
import { and, eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { WebSocketHub } from '../../webSocketHub.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { directorCycles } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { broadcastCycle } from './cyclePersistence.ts';

/**
 * Records a running Director cycle as failed. The write is retried on a busy database: a single
 * SQLITE_BUSY used to leave the cycle 'running' for good, and with it the idle gate that admits the
 * next cycle (detached-coordinator-cycles clause 12). When every attempt fails, an
 * AggregateError naming the cycle, carrying the original failure and the storage error, is logged
 * and thrown, never reported as a terminal transition.
 * @param db - The web database.
 * @param hub - Where the transition is broadcast once it is stored.
 * @param cycleId - The cycle that failed.
 * @param error - Why it failed.
 */
export async function failCycle(
	db: WebDatabase,
	hub: WebSocketHub,
	cycleId: string,
	error: unknown,
): Promise<void> {
	const completedAt = Date.now();
	// Stored and logged, so scrubbed once before either: a thrown message can quote a credential.
	const failureReason = scrubSecrets(error instanceof Error ? error.message : String(error));
	let updated: { id: string }[];
	try {
		updated = await withSqliteRetry(
			() =>
				db
					.update(directorCycles)
					.set({ completedAt, failureReason, status: 'failed', totalSuggestions: 0 })
					.where(
						and(eq(directorCycles.id, cycleId), eq(directorCycles.status, 'running')),
					)
					.returning({ id: directorCycles.id }),
			{ label: 'director.failCycle' },
		);
	} catch (err) {
		webLogger.error({ cycleId, err, error }, 'Could not record the Director cycle as failed');
		// Both travel with the throw: the cycle's own failure first, then why it couldn't be stored,
		// so a caller that rethrows doesn't lose the original (Morticia #46803).
		throw new AggregateError(
			[error, err],
			`Director cycle ${cycleId} could not be recorded as failed: ${failureReason}`,
			{ cause: err },
		);
	}
	if (updated.length === 0) return;
	webLogger.error({ cycleId, error }, 'Director cycle failed');
	broadcastCycle(hub, cycleId, 'failed', 'failed');
}
