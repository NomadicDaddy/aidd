import { countOwnStepFailures } from 'aidd-shared/pipeline/stepStop';
import { and, eq, inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionRow } from './types.ts';

import { pipelineStepResults } from '../../db/schema.ts';

/**
 * Per session, how many steps failed on their own: every failed step except one that failed only
 * because the session's stop ended it (aidd-shared/pipeline/stepStop). A stopped session with any
 * such failure reads "Stopped with failures"; the stored session status stays `stopped`.
 * @param db The web database.
 * @param sessions The sessions to count for, with their stored status.
 * @returns Own-failure counts by session id; a session with none is absent.
 */
export async function loadOwnStepFailures(
	db: WebDatabase,
	sessions: readonly Pick<PipelineSessionRow, 'id' | 'status'>[],
): Promise<Map<string, number>> {
	const counts = new Map<string, number>();
	if (sessions.length === 0) return counts;
	const failed = await db
		.select({
			errorMessage: pipelineStepResults.errorMessage,
			sessionId: pipelineStepResults.sessionId,
			status: pipelineStepResults.status,
		})
		.from(pipelineStepResults)
		.where(
			and(
				inArray(
					pipelineStepResults.sessionId,
					sessions.map((session) => session.id),
				),
				eq(pipelineStepResults.status, 'failed'),
			),
		);
	for (const session of sessions) {
		const own = countOwnStepFailures(
			failed.filter((step) => step.sessionId === session.id),
			session.status,
		);
		if (own > 0) counts.set(session.id, own);
	}
	return counts;
}
