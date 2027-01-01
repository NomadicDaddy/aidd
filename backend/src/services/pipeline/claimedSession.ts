// What stands between a session's claim on its project and its first step.

import { eq } from 'drizzle-orm';
import { basename } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { StartPipelineSessionIfProjectIdleResult } from '../../db/commands/types.ts';
import type { LaunchPipelineInput } from './types.ts';

import { pipelineSessions } from '../../db/schema.ts';
import { ProjectBusyError } from '../errors.ts';

/**
 * Stands as the error of a claimed session until everything it needs is prepared. A panel that stops
 * before that can't know what was written, so a restart ends the session with it and never starts it.
 */
export const NOT_PREPARED =
	'The panel stopped while this session was being prepared, so it never started. Nothing was changed; start it again.';

/**
 * Refuse a launch whose project is busy, and prepare the session of one that isn't. The row stands
 * first, so whatever is prepared for the session has one that ends and is cleaned up after, also when
 * the panel stops in between.
 * @param db The database.
 * @param claim What claiming the project came to.
 * @param launch The launch.
 * @param launch.beforeStart What to prepare. When it throws, the row is taken back.
 * @param launch.projectDir The project.
 * @param launch.recipeName The recipe's name, for the refusal.
 * @param launch.sessionId The claimed session.
 */
export async function beginClaimed(
	db: WebDatabase,
	claim: StartPipelineSessionIfProjectIdleResult,
	launch: Pick<LaunchPipelineInput, 'beforeStart'> &
		Record<'projectDir' | 'recipeName' | 'sessionId', string>,
): Promise<void> {
	const { beforeStart, projectDir, recipeName, sessionId } = launch;
	if (claim.kind === 'busy') {
		throw new ProjectBusyError(
			`${basename(projectDir)} already has an active ${claim.activeKind === 'session' ? 'pipeline session' : 'run'} (${claim.activeId}); wait for it to finish before starting ${recipeName}.`,
		);
	}
	if (beforeStart === undefined) return;
	const claimed = eq(pipelineSessions.id, sessionId);
	try {
		await beforeStart(sessionId);
	} catch (err) {
		await db.delete(pipelineSessions).where(claimed);
		throw err;
	}
	// When only this fails, the row stays: a hold may be open to the session by now, and the restart
	// that ends an unprepared session closes it again.
	await db.update(pipelineSessions).set({ errorMessage: null }).where(claimed);
}
