import { isProcessPossiblyAlive } from 'aidd-shared/lib/processLiveness';
import { CLI_ACTIVE_RUN_STALE_MS } from 'aidd-shared/metadata/active-runs';
import { inArray } from 'drizzle-orm';

import type { HeartbeatWriteOutcome } from '../../db/commands.ts';
import type { QueriesContext } from './queryContracts.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { readHeartbeatRecord, type SweptRunInfo } from './activeRunHeartbeatFile.ts';
import { reapAndLogRunLeases } from './leaseReap.ts';
import { NON_TERMINAL_RUN_STATUSES, RECONCILED_EXIT_CODE } from './types.ts';
import { reapRunWorktree } from './worktreeReap.ts';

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

// Periodic in-session sweep that closes the one gap boot reconciliation and the file-driven
// HeartbeatWatcher both leave open: a run whose supervising process dies *before* it ever writes
// a heartbeat file. Such a row is invisible to HeartbeatWatcher (no file to observe) and stays
// 'running' until the next web restart. pid-liveness is the discriminator — a missing heartbeat
// with a still-alive pid is a run mid-startup (heartbeat imminent) and is left untouched; only a
// missing heartbeat with a dead/absent pid confirms the process is gone.
export async function sweepOrphanedRuns(ctx: QueriesContext): Promise<SweptRunInfo[]> {
	const now = Date.now();
	const activeRuns = await ctx.db
		.select()
		.from(runs)
		.where(inArray(runs.status, [...NON_TERMINAL_RUN_STATUSES]));
	const swept: SweptRunInfo[] = [];
	for (const run of activeRuns) {
		// A heartbeat file means the CLI registered itself; HeartbeatWatcher owns every
		// transition from there (resume, terminalize, stale-fail). Never second-guess it.
		const heartbeat = await readHeartbeatRecord(run.projectPath, run.id);
		if (heartbeat) continue;
		const verdict = missingHeartbeatVerdict(run, now);
		if (verdict === 'starting') continue;
		if (verdict !== 'dead') {
			reportLiveWithoutHeartbeat(run.id, verdict);
			continue;
		}
		const errorMessage = 'Run process exited before writing a heartbeat; reconciled to failed.';
		let outcome: HeartbeatWriteOutcome;
		try {
			outcome = await withSqliteRetry(
				() =>
					ctx.commands.reconcileDeadRun({
						completedAt: now,
						errorMessage,
						exitCode: RECONCILED_EXIT_CODE,
						runId: run.id,
						stopReason: 'process_exit',
					}),
				{ label: 'run.sweepOrphaned.deadPid' },
			);
		} catch (err) {
			webLogger.warn({ err, runId: run.id }, 'Failed to reconcile orphaned run');
			continue;
		}
		if (outcome.kind !== 'updated') continue;
		// The dead CLI never cleaned up its worktree; reap it so an orphaned run leaves no
		// branch + checkout behind. Gracefully parked runs aren't orphans (they wrote a
		// terminal heartbeat), so this never touches a deliberately-preserved worktree.
		if (run.worktreePath) {
			await reapRunWorktree(run.projectPath, run.worktreePath, run.worktreeBranch);
		}
		// The dead process never released its cross-run feature leases (a hard death skips
		// in-process release). The lease module removes only claims whose holder is gone.
		await reapAndLogRunLeases(run.projectPath, run.id, 'dead run');
		if (run.mode === 'audit') ctx.onProjectChanged?.(run.projectPath);
		ctx.hub.broadcast({
			payload: {
				error: errorMessage,
				exitCode: RECONCILED_EXIT_CODE,
				status: 'failed',
				stopReason: 'process_exit',
			},
			runId: run.id,
			type: 'run_status',
		});
		swept.push({
			completedAt: now,
			durationMs: now - run.startedAt,
			errorMessage,
			runId: run.id,
			source: run.source,
		});
	}
	if (swept.length > 0) {
		webLogger.warn(
			{ count: swept.length },
			'Swept orphaned runs whose process died before heartbeat to failed',
		);
	}
	return swept;
}
