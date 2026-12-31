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

export interface SessionWork {
	landedAt: null | string;
	pin: HeldRunPin;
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
	const landing = (await readLandings(projectPath)).find(({ runId }) => ids.has(runId));
	if (landing?.pin !== undefined) return { landedAt: landing.at, pin: landing.pin };
	const pin = (await heldWorktrees(projectPath)).find(({ runId }) => ids.has(runId));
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
