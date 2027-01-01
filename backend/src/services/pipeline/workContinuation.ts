// Who speaks for held work that was sent back. An older session's page leads to the newest round, and
// what still arrives through the older address must not pass over that round or its question.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionRow } from './types.ts';

import { pipelineSessions } from '../../db/schema.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { sessionQuestion } from './sessionQuestion.ts';
import { newestRound } from './sessionWork.ts';

/**
 * The newest round, when another session than this one works on or speaks for the work.
 * @param db The database.
 * @param session The session's id.
 * @param pin The hold.
 * @returns Undefined also for a round that was cleaned out of the database: it has no page, so the
 * older one stays.
 */
export async function continuation(
	db: WebDatabase,
	session: string,
	pin: HeldRunPin,
): Promise<PipelineSessionRow | undefined> {
	const newest = newestRound(pin);
	if (newest === undefined || newest === session) return undefined;
	const [row] = await db.select().from(pipelineSessions).where(eq(pipelineSessions.id, newest));
	return row;
}

/**
 * Why nothing may be sent to or landed from this session: a later round has the work.
 * @param db The database.
 * @param session The session's id.
 * @param pin The hold.
 * @returns Undefined when this session speaks for the work itself.
 */
export async function continuedElsewhere(
	db: WebDatabase,
	session: string,
	pin: HeldRunPin,
): Promise<{ detail: string; refusal: 'question' | 'session-open' | 'work-moved' } | undefined> {
	const next = await continuation(db, session, pin);
	if (next === undefined) return undefined;
	if (isActiveSessionStatus(next.status))
		return { detail: `session ${next.id} is working on it`, refusal: 'session-open' };
	const asked = await sessionQuestion(db, next);
	return asked === null
		? { detail: `session ${next.id} went on with it`, refusal: 'work-moved' }
		: { detail: asked.question, refusal: 'question' };
}
