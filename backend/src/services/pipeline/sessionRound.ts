// What was sent back to a session that works on a person's points, for its page: while it goes, and
// when its work is looked at again.

import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { readAnswerRound, readSentRound } from 'aidd-shared/runs/sent-points-file';

import type { SessionRound } from '../../types.ts';
import type { PipelineSessionRow } from './types.ts';

import { webLogger } from '../../logger.ts';
import { REWORK_RECIPE, workedOn } from './sessionWork.ts';

/**
 * The points a session was sent.
 * @param session The session's row.
 * @param session.id Its id.
 * @param session.projectPath The project.
 * @param session.recipeId Only one recipe works on points.
 * @returns `round`, or nothing to add to the report once the work has landed.
 */
export async function sessionRound({
	id,
	projectPath,
	recipeId,
}: PipelineSessionRow): Promise<{ round?: SessionRound }> {
	if (recipeId !== REWORK_RECIPE) return {};
	try {
		const pin = (await heldWorktrees(projectPath)).find((one) => workedOn(one, id));
		const sent = pin
			? await readSentRound(projectPath, { heldRun: pin.runId, session: id })
			: await readAnswerRound(projectPath, id);
		if (sent === undefined) return {};
		const { points, settled, title } = sent;
		return { round: { points, settled, ...(title === undefined ? {} : { title }) } };
	} catch (err) {
		webLogger.warn({ err, sessionId: id }, 'sessionRound: the sent points could not be read');
		return {};
	}
}
