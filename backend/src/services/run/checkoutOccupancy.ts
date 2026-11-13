import { checkoutMayBeHeld } from 'aidd-shared/metadata/checkout-leases';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';

import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';

/**
 * Queued runs' project paths whose live checkout a writer may hold under a checkout lease. Read
 * before each admission pass, outside the promotion transaction, because the lease is on disk. A
 * standalone CLI run has no row until it ends, so the lease is the only place admission can see
 * it (audit-orchestrator-concurrency-1793600780). The child takes the same lease when it starts,
 * so a writer that arrives between this read and that start is refused there instead.
 * @param db - The web database.
 * @returns The project paths, exactly as their queued rows store them.
 */
export async function occupiedQueuedCheckouts(db: WebDatabase): Promise<string[]> {
	const queued = await db
		.selectDistinct({ projectPath: runs.projectPath })
		.from(runs)
		.where(eq(runs.status, 'queued'));
	const occupied: string[] = [];
	for (const { projectPath } of queued) {
		try {
			if (await checkoutMayBeHeld(projectPath)) occupied.push(projectPath);
		} catch (err) {
			// Unknown occupancy holds the queue rather than admitting a second writer.
			webLogger.warn(
				{ err, projectPath },
				'Checkout lease could not be read; run stays queued',
			);
			occupied.push(projectPath);
		}
	}
	return occupied;
}
