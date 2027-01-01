// The held or landed work of one ended session, and what git says of the held copy.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { gitOutput } from 'aidd-shared/lib/gitOutput';
import { sourceChanges } from 'aidd-shared/runs/held-branch';
import { readLandings } from 'aidd-shared/runs/held-runs';
import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionRow } from './types.ts';

import { runs } from '../../db/schema.ts';
import { isActiveSessionStatus } from './helpers.ts';

/** The recipe one round of points runs through. */
export const REWORK_RECIPE = 'rework-after-a-look';

export interface SessionWork {
	landedAt: null | string;
	pin: HeldRunPin;
}

/**
 * Whether points were sent back to this session.
 * @param pin The hold.
 * @param pin.rounds The rounds it went through.
 * @param session The session.
 * @returns True also when a later round followed.
 */
export function workedOn({ rounds = [] }: HeldRunPin, session: string): boolean {
	return rounds.some((round) => round.session === session);
}

/**
 * The newest session points were sent back to, which speaks for the work from then on.
 * @param pin The hold.
 * @param pin.rounds The rounds it went through.
 * @returns Undefined while the session that made the hold still speaks for it.
 */
export function newestRound({ rounds = [] }: HeldRunPin): string | undefined {
	return rounds.at(-1)?.session;
}

/**
 * Whether a session speaks for held work: the newest round does, and before any round the session
 * whose run made the hold.
 * @param pin The hold.
 * @param session The session.
 * @param runIds The session's runs.
 * @returns False for a session that later rounds have followed.
 */
export function speaksFor(pin: HeldRunPin, session: string, runIds: ReadonlySet<string>): boolean {
	const newest = newestRound(pin);
	return newest === undefined ? runIds.has(pin.runId) : newest === session;
}

/**
 * The work a session holds or held. The landing is read first: a landed hold's pin may still be there
 * until its cleanup is done.
 * @param db The database.
 * @param session The session's row.
 * @param session.hold Null when it never held anything.
 * @param session.id Its id.
 * @param session.projectPath The project.
 * @param session.status Its status.
 * @returns Undefined for a session that is still going or holds nothing.
 */
export async function sessionWork(
	db: WebDatabase,
	{ hold, id, projectPath, status }: PipelineSessionRow,
): Promise<SessionWork | undefined> {
	if (hold === null || isActiveSessionStatus(status)) return undefined;
	const own = await db.select({ id: runs.id }).from(runs).where(eq(runs.pipelineSessionId, id));
	const ids = new Set(own.map((run) => run.id));
	const mine = (pin: HeldRunPin): boolean => ids.has(pin.runId) || workedOn(pin, id);
	const landing = (await readLandings(projectPath)).find(
		({ pin, runId }) => ids.has(runId) || (pin !== undefined && workedOn(pin, id)),
	);
	if (landing?.pin !== undefined) return { landedAt: landing.at, pin: landing.pin };
	const pin = (await heldWorktrees(projectPath)).find(mine);
	return pin === undefined ? undefined : { landedAt: null, pin };
}

/**
 * Files the last run left uncommitted in the held copy. A page only reads: git must not refresh the
 * copy's index, which would lock it.
 * @param work The session's work.
 * @param work.landedAt When it landed; null while it is held.
 * @param work.pin The hold.
 * @returns None for landed work, which has no copy left; undefined for a copy that can't be read.
 */
export async function unsavedFiles({ landedAt, pin }: SessionWork): Promise<string[] | undefined> {
	if (landedAt !== null) return [];
	const args = ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=normal'];
	const status = await gitOutput(pin.dir, args);
	return status === undefined ? undefined : sourceChanges(status).map((line) => line.slice(3));
}
