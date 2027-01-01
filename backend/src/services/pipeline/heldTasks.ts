// What the lists of sessions say of held work: that a session holds some, and the title of the task
// it completed, so four rows of one recipe can be told apart.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { readLandings } from 'aidd-shared/runs/held-runs';
import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { readLook } from 'aidd-shared/runs/look-list-file';
import { inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { SessionHeldTask } from '../../types.ts';
import type { PipelineSessionRow } from './types.ts';

import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { parkedBy } from './sessionLanding.ts';
import { newestRound } from './sessionWork.ts';

type HoldingSession = Pick<PipelineSessionRow, 'hold' | 'id' | 'projectPath' | 'status'>;

// The review's list names the tasks. Without one, the project's records are searched for those the
// hold parked.
async function taskTitles(projectPath: string, pin: HeldRunPin): Promise<string[]> {
	const store = new FileAiddStore(projectPath);
	const look = await readLook(projectPath, pin);
	const listed = [...new Set(look?.list?.criteria.map(({ record }) => record))];
	const features =
		listed.length > 0
			? await Promise.all(listed.map((id) => store.readFeature(id)))
			: (await store.listFeatures({ includeAudit: true })).filter(parkedBy(pin));
	return features.map(({ id, title = id }) => title);
}

/**
 * What a held run's work is about.
 * @param projectPath The project.
 * @param pin The held run.
 * @returns Its branch, and the title of its one task.
 */
export async function heldTask(projectPath: string, pin: HeldRunPin): Promise<SessionHeldTask> {
	try {
		const titles = await taskTitles(projectPath, pin);
		return { branch: pin.branch, title: titles.length === 1 ? (titles[0] ?? null) : null };
	} catch (err) {
		webLogger.warn({ err, projectPath, runId: pin.runId }, 'heldTasks: no title could be read');
		return { branch: pin.branch, title: null };
	}
}

// A landed hold's pin may still be there until its cleanup is done.
async function waitingPins(projectPath: string): Promise<HeldRunPin[]> {
	try {
		const landed = new Set((await readLandings(projectPath)).map(({ runId }) => runId));
		return (await heldWorktrees(projectPath)).filter(({ runId }) => !landed.has(runId));
	} catch (err) {
		webLogger.warn({ err, projectPath }, 'heldTasks: held branches could not be read');
		return [];
	}
}

/**
 * The held work of ended sessions that nobody has landed.
 * @param db The database.
 * @param sessions The sessions to answer for.
 * @returns By session id: its branch, and the title of its one task, or null when it completed none or several.
 */
export async function loadHeldTasks(
	db: WebDatabase,
	sessions: readonly HoldingSession[],
): Promise<Map<string, SessionHeldTask>> {
	const holding = sessions.filter(
		({ hold, status }) => hold !== null && !isActiveSessionStatus(status),
	);
	if (holding.length === 0) return new Map();
	const ids = holding.map(({ id }) => id);
	const own = await db
		.select({ id: runs.id, sessionId: runs.pipelineSessionId })
		.from(runs)
		.where(inArray(runs.pipelineSessionId, ids));
	const sessionOf = new Map(own.map((run) => [run.id, run.sessionId]));
	const found = new Map<string, SessionHeldTask>();
	for (const projectPath of new Set(holding.map((session) => session.projectPath))) {
		for (const pin of await waitingPins(projectPath)) {
			const sessionId = newestRound(pin) ?? sessionOf.get(pin.runId);
			if (sessionId) found.set(sessionId, await heldTask(projectPath, pin));
		}
	}
	return found;
}
