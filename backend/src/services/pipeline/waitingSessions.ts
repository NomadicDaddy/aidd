import { parkedWorkMarker } from 'aidd-shared/runs/outcome';
import { and, desc, eq, gte, inArray, isNotNull, like, notInArray, or } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionRow } from './types.ts';

import { pipelineSessions, runs } from '../../db/schema.ts';
import { loadHeldTasks } from './heldTasks.ts';
import { activeSessionStatuses } from './helpers.ts';
import { loadSessionOutcomes } from './sessionOutcomes.ts';

// A session that stopped to ask a person has no record or branch that shows it was answered, so it
// is listed only this long. Its own page keeps the outcome.
const ASKED_DAYS = 14;
const DAY_MS = 86_400_000;

// Only a run that held, parked or asked can leave its session waiting. What became of it since is for
// the outcome to say.
function finishedCandidates(db: WebDatabase, askedSince: number): Promise<PipelineSessionRow[]> {
	const candidates = db
		.select({ id: runs.pipelineSessionId })
		.from(runs)
		.where(
			and(
				isNotNull(runs.pipelineSessionId),
				or(
					eq(runs.worktreeMergeStatus, 'held'),
					like(runs.summary, `%${parkedWorkMarker}%`),
					and(
						eq(runs.stopReason, 'blocked_needs_user_input'),
						gte(runs.startedAt, askedSince),
					),
				),
			),
		);
	return db
		.select()
		.from(pipelineSessions)
		.where(
			and(
				inArray(pipelineSessions.id, candidates),
				notInArray(pipelineSessions.status, [...activeSessionStatuses]),
			),
		)
		.orderBy(desc(pipelineSessions.startedAt), desc(pipelineSessions.id));
}

/**
 * Every finished session that waits for somebody, newest first, however many finished since: its
 * work is held, it parked a record that still waits, or it stopped to ask a person lately.
 * @param db The web database.
 * @param now The current time in milliseconds.
 * @returns The session rows.
 */
export async function loadWaitingSessions(
	db: WebDatabase,
	now: number,
): Promise<PipelineSessionRow[]> {
	const askedSince = now - ASKED_DAYS * DAY_MS;
	const rows = await finishedCandidates(db, askedSince);
	const [outcomes, heldTasks] = await Promise.all([
		loadSessionOutcomes(db, rows, askedSince),
		loadHeldTasks(db, rows),
	]);
	return rows.filter(({ id }) => {
		// A run that stopped halfway leaves held work that waits just as well.
		if (heldTasks.has(id)) return true;
		const kind = outcomes.get(id)?.kind;
		return kind === 'ready_for_review' || kind === 'waits_for_decision';
	});
}
