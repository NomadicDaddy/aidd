import { closeSessionHold, type HoldClose } from 'aidd-shared/runs/held-session';
import { and, eq, inArray, notInArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';

import { pipelineSessions, runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { activeSessionStatuses } from '../pipeline/helpers.ts';
import { NON_TERMINAL_RUN_STATUSES } from './types.ts';

// The last part of ending a pipeline session that holds its work: the pin still names the session,
// and `aidd land` refuses it until that is taken off. The session row is already terminal and its
// hold is 'closing', which stops any step from starting, so this can be retried until it works.

interface HoldCloseContext {
	cancelRun: (runId: string) => Promise<void>;
	db: WebDatabase;
}

interface EndedSession {
	id: string;
	projectPath: string;
}

async function sessionRuns(
	db: WebDatabase,
	sessionId: string,
	statuses: readonly string[],
): Promise<string[]> {
	const rows = await db
		.select({ id: runs.id })
		.from(runs)
		.where(and(eq(runs.pipelineSessionId, sessionId), inArray(runs.status, [...statuses])));
	return rows.map(({ id }) => id);
}

// A run of the session that is still working could make or move its hold after this looked, so the
// hold stays open until that run has ended.
async function tryClose(
	{ cancelRun, db }: HoldCloseContext,
	{ id, projectPath }: EndedSession,
): Promise<'working' | HoldClose> {
	for (const runId of await sessionRuns(db, id, ['queued']))
		await cancelRun(runId).catch(() => undefined);
	const left = await sessionRuns(db, id, ['queued', ...NON_TERMINAL_RUN_STATUSES]);
	if (left.length > 0) return 'working';
	return closeSessionHold(projectPath, id);
}

/**
 * Close the hold of one ended session. Anything in the way leaves it 'closing' for the next sweep.
 * @param ctx - The database, and how to cancel a queued run.
 * @param session - The ended session.
 * @returns Nothing; a failure is logged, since the session itself has ended either way.
 */
export async function closeEndedSessionHold(
	ctx: HoldCloseContext,
	session: EndedSession,
): Promise<void> {
	try {
		const result = await tryClose(ctx, session);
		if (result !== 'closed') {
			webLogger.debug({ result, sessionId: session.id }, 'A held session is not closed yet');
			return;
		}
		await ctx.db
			.update(pipelineSessions)
			.set({ hold: 'closed' })
			.where(and(eq(pipelineSessions.id, session.id), eq(pipelineSessions.hold, 'closing')));
	} catch (err) {
		webLogger.warn({ err, sessionId: session.id }, 'A held session could not be closed');
	}
}

/**
 * Close the hold of every ended session that still has one open, on the run sweep and at web start.
 * @param ctx - The database, and how to cancel a queued run.
 */
export async function closeEndedSessionHolds(ctx: HoldCloseContext): Promise<void> {
	const ended = await ctx.db
		.select({ id: pipelineSessions.id, projectPath: pipelineSessions.projectPath })
		.from(pipelineSessions)
		.where(
			and(
				eq(pipelineSessions.hold, 'closing'),
				notInArray(pipelineSessions.status, [...activeSessionStatuses]),
			),
		);
	for (const session of ended) await closeEndedSessionHold(ctx, session);
}
