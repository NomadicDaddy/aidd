import { isProcessPossiblyAlive } from 'aidd-shared/lib/processLiveness';
import { readProcessEntry } from 'aidd-shared/lib/processTable';
import { CLI_ACTIVE_RUN_STALE_MS } from 'aidd-shared/metadata/active-runs';
import { inArray } from 'drizzle-orm';

import type { HeartbeatWriteOutcome } from '../../db/commands.ts';
import type { HeartbeatWatcher } from './heartbeatWatcher.ts';
import type { QueriesContext } from './queryContracts.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { readHeartbeatRecord, type SweptRunInfo } from './activeRunHeartbeatFile.ts';
import { reapDeadRunWorktree } from './deadRunWorktree.ts';
import { reapAndLogRunLeases } from './leaseReap.ts';
import { NON_TERMINAL_RUN_STATUSES, RECONCILED_EXIT_CODE, REMOVED_HEARTBEAT } from './types.ts';

const NEVER_STARTED = {
	errorMessage: 'Run process exited before writing a heartbeat; reconciled to failed.',
	stopReason: 'process_exit',
} as const;

export type MissingHeartbeatVerdict = 'alive' | 'dead' | 'starting' | 'unknown';

/**
 * What a run row with no heartbeat file means, shared by this sweep and boot reconciliation so the
 * two can't disagree. Only `dead` lets either fail the row and reap its worktree and leases.
 *
 * - `starting`: inside the startup grace window, unless a recorded pid is already gone.
 * - `dead`: a recorded pid that gives ESRCH, at any age. EPERM is not dead.
 * - `alive`: past the window, with a recorded pid that may still be running.
 * - `unknown`: past the window with a null pid. A null pid is NOT dead: detached launches record the
 *   real CLI pid only through the first heartbeat, and on Windows the relauncher's pid never reaches
 *   the row, so a live child that's slow to start looks exactly like this. A person sees it as "No
 *   heartbeat since start" and stops it (stopRun), which a live child obeys.
 * @param run - The run row's recorded pid and start time.
 * @param run.pid - The recorded pid, or null before the first heartbeat.
 * @param run.startedAt - When the run was launched (epoch ms).
 * @param now - The current time (epoch ms).
 * @returns Which of the four states the row is in.
 */
export function missingHeartbeatVerdict(
	run: { pid: null | number; startedAt: number },
	now: number,
): MissingHeartbeatVerdict {
	if (run.pid !== null && !isProcessPossiblyAlive(run.pid)) return 'dead';
	if (now - run.startedAt <= CLI_ACTIVE_RUN_STALE_MS) return 'starting';
	return run.pid === null ? 'unknown' : 'alive';
}

/** Added to the reason of a run whose process number was given to another program. */
const REUSED_PID_NOTE = ' Its process number now belongs to another program.';

/**
 * Whether the run's process number belongs to another program now. Only a start time that differs
 * shows that: one that wasn't recorded or can't be read proves nothing.
 * @param run - The run row's recorded process.
 * @param run.pid - The recorded pid, or null before the first heartbeat.
 * @param run.pidStartId - The start time recorded beside the pid, or null.
 * @returns True when both start times are known and differ.
 */
async function isPidReused(run: {
	pid: null | number;
	pidStartId: null | string;
}): Promise<boolean> {
	if (run.pid === null || !run.pidStartId) return false;
	const startId = (await readProcessEntry(run.pid))?.startId;
	return Boolean(startId) && startId !== run.pidStartId;
}

/**
 * Looks for a run's heartbeat file, and at its process when there is none.
 *
 * The verdict comes before the file, so that a run which wrote its end and then exited is still
 * found. Comparing start times reads the whole process table on Windows, so that is left for the
 * rare run without a file, and the file is looked for again after it: the run may have written its
 * end in the meantime, and its number may have been given away since.
 * @param run - The run's row.
 * @param now - The current time (epoch ms).
 * @returns What readHeartbeatRecord found, the verdict for a run without a file, and what to add to
 *   the reason when that run is ended.
 */
export async function lookForRun(
	run: typeof runs.$inferSelect,
	now: number,
): Promise<{
	heartbeat: Awaited<ReturnType<typeof readHeartbeatRecord>>;
	note: string;
	verdict: MissingHeartbeatVerdict;
}> {
	const verdict = missingHeartbeatVerdict(run, now);
	const heartbeat = await readHeartbeatRecord(run.projectPath, run.id);
	if (heartbeat || verdict !== 'alive' || !(await isPidReused(run))) {
		return { heartbeat, note: '', verdict };
	}
	return {
		heartbeat: await readHeartbeatRecord(run.projectPath, run.id),
		note: REUSED_PID_NOTE,
		verdict: 'dead',
	};
}

const reportedLiveWithoutHeartbeat = new Set<string>();

/**
 * Logs, once per run, a row past its grace with no heartbeat that is left running.
 * @param runId - The run left running.
 * @param verdict - Why it was left: `alive` or `unknown`.
 */
export function reportLiveWithoutHeartbeat(runId: string, verdict: MissingHeartbeatVerdict): void {
	if (reportedLiveWithoutHeartbeat.has(runId)) return;
	reportedLiveWithoutHeartbeat.add(runId);
	webLogger.warn(
		{ runId, verdict },
		'Run has no heartbeat past its startup window but its process may be alive; left running',
	);
}

/**
 * Periodic in-session sweep for active rows without a heartbeat file. Above all it ends a run whose
 * process died before it ever wrote one: HeartbeatWatcher can't see such a run, so its row would
 * stay 'running' until the next web restart. It can also be the first to meet a run that lost its
 * file later. Only a recorded process that is gone ends a run here (lookForRun).
 * @param ctx - The run service's context.
 * @param watchers - The live heartbeat watchers. A run whose end one of them has read is left to it:
 *   its write failed, and ending the run here would replace the real result.
 * @returns The runs this ended.
 */
export async function sweepOrphanedRuns(
	ctx: QueriesContext,
	watchers: ReadonlyMap<string, Pick<HeartbeatWatcher, 'holdsEnd'>>,
): Promise<SweptRunInfo[]> {
	const now = Date.now();
	const activeRuns = await ctx.db
		.select()
		.from(runs)
		.where(inArray(runs.status, [...NON_TERMINAL_RUN_STATUSES]));
	const swept: SweptRunInfo[] = [];
	for (const run of activeRuns) {
		// A heartbeat file means the CLI registered itself; HeartbeatWatcher owns every
		// transition from there (resume, terminalize, stale-fail). Never second-guess it.
		const { heartbeat, note, verdict } = await lookForRun(run, now);
		// One that can't be read now is still there, and the next sweep looks again.
		if (heartbeat) continue;
		if ([...watchers.values()].some((watcher) => watcher.holdsEnd(run.id))) continue;
		if (verdict === 'starting') continue;
		// A run that has written heartbeats lost its file on the way. HeartbeatWatcher logs that, and
		// the reason has to say so: a run booked as never seen can be hidden from the history.
		const hadHeartbeat = run.heartbeatAt !== null;
		if (verdict !== 'dead') {
			if (!hadHeartbeat) reportLiveWithoutHeartbeat(run.id, verdict);
			continue;
		}
		const { errorMessage: reason, stopReason } = hadHeartbeat
			? REMOVED_HEARTBEAT
			: NEVER_STARTED;
		const errorMessage = reason + note;
		let outcome: HeartbeatWriteOutcome;
		try {
			outcome = await withSqliteRetry(
				() =>
					ctx.commands.reconcileDeadRun({
						completedAt: now,
						errorMessage,
						exitCode: RECONCILED_EXIT_CODE,
						runId: run.id,
						stopReason,
					}),
				{ label: 'run.sweepOrphaned.deadPid' },
			);
		} catch (err) {
			webLogger.warn({ err, runId: run.id }, 'Failed to reconcile orphaned run');
			continue;
		}
		if (outcome.kind !== 'updated') continue;
		// The dead CLI never cleaned up its worktree; reap it unless it holds work that would be
		// lost. Gracefully parked runs aren't orphans (they wrote a terminal heartbeat), so this
		// never touches a deliberately-preserved worktree.
		const savedError = await reapDeadRunWorktree(ctx, run, errorMessage);
		// The dead process never released its cross-run feature leases (a hard death skips
		// in-process release). The lease module removes only claims whose holder is gone.
		await reapAndLogRunLeases(run.projectPath, run.id, 'dead run');
		if (run.mode === 'audit') ctx.onProjectChanged?.(run.projectPath);
		ctx.hub.broadcast({
			payload: {
				error: savedError,
				exitCode: RECONCILED_EXIT_CODE,
				status: 'failed',
				stopReason,
			},
			runId: run.id,
			type: 'run_status',
		});
		swept.push({
			completedAt: now,
			durationMs: now - run.startedAt,
			errorMessage: savedError,
			runId: run.id,
			source: run.source,
		});
	}
	if (swept.length > 0) {
		webLogger.warn(
			{ count: swept.length },
			'Swept orphaned runs without a heartbeat file or a process to failed',
		);
	}
	return swept;
}
