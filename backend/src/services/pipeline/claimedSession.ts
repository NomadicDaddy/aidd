// What stands between a session's claim on its project and its first step.

import { eq } from 'drizzle-orm';
import { basename } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { StartPipelineSessionIfProjectIdleResult } from '../../db/commands/types.ts';
import type { LaunchPipelineInput } from './types.ts';

import { pipelineSessions } from '../../db/schema.ts';
import { ProjectBusyError } from '../errors.ts';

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
	try {
		await beforeStart?.(sessionId);
	} catch (err) {
		await db.delete(pipelineSessions).where(eq(pipelineSessions.id, sessionId));
		throw err;
	}
}
