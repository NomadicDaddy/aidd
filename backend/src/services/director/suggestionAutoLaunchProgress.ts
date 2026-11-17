import type { DirectorAutoLaunchLaunched } from 'aidd-shared';

import { and, eq, inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';

import { pipelineSessions, runs, suggestions } from '../../db/schema.ts';

/**
 * The durable half of the per-cycle launch quota.
 *
 * A dispatch that dies mid-flight is recovered by a stale-claim takeover, and the recovered
 * dispatch must not start from a blank slate: the quota it inherits, the projects already taken,
 * and the launches already made all live in the suggestion rows, not in the dead process's memory.
 * Every place the launcher needs is already persisted before it can be consumed:
 *
 * - the atomic compare-and-set in `launchSuggestion` flips `pending` to `launching` before any
 *   spawn, so a reservation exists durably ahead of the dispatch it pays for;
 * - a completed launch records its run or pipeline-session link on the row, and both of those rows
 *   carry the initiator, which is what keeps an operator's launch out of the automatic accounting.
 *
 * A `launching` row abandoned by a crash is the uncertain case: whether its spawn happened cannot
 * be established (the link is only written once the outcome is known), so the reservation is
 * retained — counted against the quota and holding its project — and never re-dispatched. The row
 * stays `launching` for a person to resolve.
 */
export interface CycleAutoLaunchProgress {
	/** Project ids held by automatic launches and uncertain reservations, work finished or not. */
	claimedProjects: Set<string>;
	/** Automatic launches with their recorded links, restored into the cycle's outcome. */
	launched: DirectorAutoLaunchLaunched[];
	/**
	 * Uncertain reservations: rows claimed but never recorded as launched or dismissed. Counted
	 * against the quota, but with no link to show, they are not presented as launches.
	 */
	reservations: number;
}

export function emptyAutoLaunchProgress(): CycleAutoLaunchProgress {
	return { claimedProjects: new Set(), launched: [], reservations: 0 };
}

/**
 * Reads one cycle's automatic launch progress back from the suggestion rows.
 *
 * @param db The web database.
 * @param cycleId The cycle whose progress is wanted.
 * @returns What earlier dispatches of this cycle durably launched and reserved.
 */
export async function readCycleAutoLaunchProgress(
	db: WebDatabase,
	cycleId: string,
): Promise<CycleAutoLaunchProgress> {
	const progress = emptyAutoLaunchProgress();
	for (const row of await cycleLaunchRows(db, cycleId)) addLaunchRow(progress, row);
	return progress;
}

/**
 * The cycle's launched and launching suggestions, with who started each launch.
 *
 * @param db The web database.
 * @param cycleId The cycle.
 * @returns One row per suggestion.
 */
async function cycleLaunchRows(db: WebDatabase, cycleId: string): Promise<CycleLaunchRow[]> {
	return await db
		.select({
			id: suggestions.id,
			launchedPipelineSessionId: suggestions.launchedPipelineSessionId,
			launchedRunId: suggestions.launchedRunId,
			projectId: suggestions.projectId,
			runInitiator: runs.initiator,
			sessionInitiator: pipelineSessions.initiator,
			status: suggestions.status,
			title: suggestions.title,
		})
		.from(suggestions)
		.leftJoin(runs, eq(runs.id, suggestions.launchedRunId))
		.leftJoin(pipelineSessions, eq(pipelineSessions.id, suggestions.launchedPipelineSessionId))
		.where(
			and(
				eq(suggestions.cycleId, cycleId),
				inArray(suggestions.status, ['launched', 'launching']),
			),
		);
}

/** One suggestion row as cycleLaunchRows reads it. */
interface CycleLaunchRow {
	id: string;
	launchedPipelineSessionId: null | string;
	launchedRunId: null | string;
	projectId: null | string;
	runInitiator: null | string;
	sessionInitiator: null | string;
	status: string;
	title: string;
}

/**
 * Counts one row into the cycle's progress.
 *
 * @param progress The progress so far, updated in place.
 * @param row One launched or launching suggestion.
 */
function addLaunchRow(progress: CycleAutoLaunchProgress, row: CycleLaunchRow): void {
	if (row.status === 'launching') {
		// An uncertain reservation holds its project whether or not its spawn happened: claiming
		// errs toward not launching, never toward a second agent in one tree.
		if (row.projectId !== null) progress.claimedProjects.add(row.projectId);
		progress.reservations += 1;
		return;
	}
	// Only an automatic launch counts. A person who launched one of this cycle's suggestions by
	// hand has consumed their own decision, not the Director's: it takes no quota place, holds no
	// project, and stays out of the cycle's automatic record.
	const automatic =
		row.launchedPipelineSessionId !== null
			? row.sessionInitiator === 'automatic'
			: row.runInitiator === 'automatic';
	if (!automatic) return;
	if (row.projectId !== null) progress.claimedProjects.add(row.projectId);
	progress.launched.push(launchedEntry(row));
}

/**
 * An automatic launch as the cycle's outcome records it.
 *
 * @param row The launched suggestion.
 * @returns Its pipeline session or its run, with the suggestion it came from.
 */
function launchedEntry(row: CycleLaunchRow): DirectorAutoLaunchLaunched {
	return row.launchedPipelineSessionId !== null
		? {
				kind: 'pipeline',
				pipelineSessionId: row.launchedPipelineSessionId,
				suggestionId: row.id,
				title: row.title,
			}
		: {
				kind: 'run',
				runId: row.launchedRunId ?? '',
				suggestionId: row.id,
				title: row.title,
			};
}
