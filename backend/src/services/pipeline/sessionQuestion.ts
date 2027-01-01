// What a session waits for when a run of it stopped for a person's decision.

import { markRunAnswered, readRunQuestion, type RunQuestion } from 'aidd-shared/runs/run-question';
import { desc, eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionRow } from './types.ts';

import { runs } from '../../db/schema.ts';
import { scrubSecrets } from '../secretScrubber.ts';
import { loadSessionOutcomes, stoppedForDecision } from './sessionOutcomes.ts';

/**
 * The runs of a session that stopped for a person's decision.
 * @param db The database.
 * @param session The session's id.
 * @returns The last one first.
 */
export async function stoppedRuns(
	db: WebDatabase,
	session: string,
): Promise<{ id: string; summary: null | string }[]> {
	const rows = await db
		.select({ id: runs.id, stopReason: runs.stopReason, summary: runs.summary })
		.from(runs)
		.where(eq(runs.pipelineSessionId, session))
		.orderBy(desc(runs.startedAt), desc(runs.id));
	return rows.filter(stoppedForDecision);
}

/**
 * The question a session waits with.
 * @param db The database.
 * @param session The session's row.
 * @returns The last stopped run's own question, or its reason without choices; null when nobody waits
 * for an answer.
 */
export async function sessionQuestion(
	db: WebDatabase,
	session: PipelineSessionRow,
): Promise<null | RunQuestion> {
	const outcome = (await loadSessionOutcomes(db, [session])).get(session.id);
	if (outcome?.kind !== 'waits_for_decision') return null;
	const [last] = await stoppedRuns(db, session.id);
	const asked = last && (await readRunQuestion(session.projectPath, last.id));
	if (!asked) return { choices: [], question: outcome.reason };
	return {
		choices: asked.choices.map((choice) => scrubSecrets(choice)),
		question: scrubSecrets(asked.question),
	};
}

/**
 * Note on every run of a session that stopped for a person that the answer is on its way.
 * @param db The database.
 * @param session The session that asked.
 * @param by The session that goes on with the answer.
 */
export async function markAnswered(
	db: WebDatabase,
	session: PipelineSessionRow,
	by: string,
): Promise<void> {
	for (const { id } of await stoppedRuns(db, session.id))
		await markRunAnswered(session.projectPath, id, by);
}
