import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { landCommand } from 'aidd-shared/runs/land-command';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineHeldWork } from '../../types.ts';
import type { PipelineSessionRow } from './types.ts';

import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { speaksFor } from './sessionWork.ts';

/**
 * The held branch an ended session left for someone to land. Closing the session takes its name off
 * the pin, so the pin is found by the run that made it. The pin goes when the work lands, and this
 * goes with it.
 * @param db The database.
 * @param session The session's row.
 * @returns `held` with the branch and its command, or nothing to add to the report.
 */
export async function sessionHeldWork(
	db: WebDatabase,
	session: PipelineSessionRow,
): Promise<{ held?: PipelineHeldWork }> {
	if (session.hold === null || isActiveSessionStatus(session.status)) return {};
	const { errorMessage, id, projectPath } = session;
	try {
		const own = await db
			.select({ id: runs.id })
			.from(runs)
			.where(eq(runs.pipelineSessionId, id));
		const ids = new Set(own.map((run) => run.id));
		const pin = (await heldWorktrees(projectPath)).find((one) => speaksFor(one, id, ids));
		// A failed session's error already says where the branch stands.
		if (pin === undefined || errorMessage?.includes(pin.branch) === true) return {};
		return { held: { branch: pin.branch, command: landCommand(projectPath, pin.runId) } };
	} catch (err) {
		webLogger.warn({ err, sessionId: id }, 'sessionHeldWork: held branches could not be read');
		return {};
	}
}
