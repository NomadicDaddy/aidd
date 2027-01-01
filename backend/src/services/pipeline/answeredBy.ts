// Which session went on with the answer to a run's question. The note beside the run is written before
// that session starts, so it counts only for a session that is there and was fully prepared. A start
// that came to nothing took its row back, or left it for a restart of the panel to end.

import { runAnsweredBy } from 'aidd-shared/runs/run-question';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';

import { pipelineSessions } from '../../db/schema.ts';
import { NOT_PREPARED } from './claimedSession.ts';

/**
 * The session that got the answer to a run's question.
 * @param db The database.
 * @param projectPath The project.
 * @param run The run that asked.
 * @returns Its id, or undefined while nobody has the answer.
 */
export async function answeredBy(
	db: WebDatabase,
	projectPath: string,
	run: string,
): Promise<string | undefined> {
	const noted = await runAnsweredBy(projectPath, run);
	if (noted === undefined) return undefined;
	const [session] = await db
		.select({ errorMessage: pipelineSessions.errorMessage, id: pipelineSessions.id })
		.from(pipelineSessions)
		.where(eq(pipelineSessions.id, noted));
	return session?.errorMessage === NOT_PREPARED ? undefined : session?.id;
}
