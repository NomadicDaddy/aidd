import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { readLandings } from 'aidd-shared/runs/held-runs';
import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { landCommand } from 'aidd-shared/runs/land-command';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { RunHeldWork, RunRecord } from '../../types.ts';

import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';

const LIVE = new Set(['queued', 'running']);

type HeldRun = Pick<RunRecord, 'id' | 'pipelineSessionId' | 'projectPath' | 'status'>;

interface RunWorktree {
	branch: null | string;
	dir: null | string;
	outcome: null | string;
}

async function runWorktree(db: WebDatabase, id: string): Promise<RunWorktree | undefined> {
	const [row] = await db
		.select({
			branch: runs.worktreeBranch,
			dir: runs.worktreePath,
			outcome: runs.worktreeMergeStatus,
		})
		.from(runs)
		.where(eq(runs.id, id))
		.limit(1);
	return row;
}

// The pin that made the run's hold, or the one whose branch and worktree the run joined.
async function pinOfRun(
	run: HeldRun,
	row: RunWorktree | undefined,
): Promise<HeldRunPin | undefined> {
	const branch = row?.branch ?? undefined;
	const dir = row?.dir ? comparablePath(row.dir) : undefined;
	const joined = (pin: HeldRunPin): boolean =>
		branch !== undefined && pin.branch === branch && comparablePath(pin.dir) === dir;
	const pin = (await heldWorktrees(run.projectPath)).find(
		(one) => one.runId === run.id || joined(one),
	);
	if (pin === undefined) return undefined;
	const landed = await readLandings(run.projectPath);
	return landed.some(({ runId }) => runId === pin.runId) ? undefined : pin;
}

/**
 * Where a finished run's work is held for review, as a held pin names it: by the run's id when it
 * made the hold, or by its branch and worktree when it joined a session's. A landed hold, a running
 * run show nothing, and so does every run in a project where any held pin can't be read, since its
 * runs can't then be told apart.
 * @param db The database.
 * @param run The run.
 * @returns `held`, or nothing to add.
 */
export async function runHeldWork(db: WebDatabase, run: HeldRun): Promise<{ held?: RunHeldWork }> {
	if (LIVE.has(run.status)) return {};
	try {
		const row = await runWorktree(db, run.id);
		const pin = await pinOfRun(run, row);
		if (pin === undefined) return {};
		// A session's report says how to land it once the session has ended; one run's details do.
		const command =
			run.pipelineSessionId === null ? landCommand(run.projectPath, pin.runId) : undefined;
		return {
			held: {
				branch: pin.branch,
				head: pin.head,
				includesThisRun: row?.outcome === 'held',
				worktree: pin.dir,
				...(command === undefined ? {} : { command }),
			},
		};
	} catch (err) {
		webLogger.warn(
			{ err, runId: run.id },
			'runHeldWork: held branches could not be read, so no run in this project shows its held work',
		);
		return {};
	}
}
