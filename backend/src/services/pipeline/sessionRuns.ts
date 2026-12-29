import { and, eq, inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { WebRunStatus } from '../../types.ts';
import type { RunService } from '../runService.ts';

import { pipelineStepResults } from '../../db/schema.ts';
import { TERMINAL_STATUSES } from '../run/types.ts';

/**
 * The runs a session's in-flight steps are waiting on.
 * @param db The web database.
 * @param id The pipeline session.
 * @returns Their run ids; a step not linked to its run yet has none.
 */
export async function activeStepRunIds(db: WebDatabase, id: string): Promise<string[]> {
	const rows = await db
		.select({ runId: pipelineStepResults.runId })
		.from(pipelineStepResults)
		.where(
			and(
				eq(pipelineStepResults.sessionId, id),
				inArray(pipelineStepResults.status, ['queued', 'running']),
			),
		);
	return rows.flatMap((row) => (row.runId === null ? [] : [row.runId]));
}

/**
 * Whether any of these runs is still working.
 * @param runService Where the runs are read.
 * @param runIds The runs to ask about.
 * @returns True when at least one has not ended.
 */
export async function anyRunWorks(
	runService: Pick<RunService, 'getRun'>,
	runIds: string[],
): Promise<boolean> {
	const linked = await Promise.all(runIds.map((runId) => runService.getRun(runId)));
	return linked.some((run) => run && !TERMINAL_STATUSES.has(run.status as WebRunStatus));
}
