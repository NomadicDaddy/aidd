import { isProcessPossiblyAlive } from 'aidd-shared/lib/processLiveness';
import {
	activeRunFilePath,
	CLI_ACTIVE_RUN_STALE_MS,
	runProcessLiveness,
} from 'aidd-shared/metadata/active-runs';
import { eq, inArray } from 'drizzle-orm';
import { rm } from 'node:fs/promises';

import type { QueriesContext } from './queryContracts.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import {
	readHeartbeatRecord,
	type ResumeRunInfo,
	terminalStatusFromHeartbeat,
} from './activeRunHeartbeatFile.ts';
import {
	confirmMissingHeartbeat,
	missingHeartbeatVerdict,
	reportLiveWithoutHeartbeat,
} from './activeRunSweep.ts';
import { reapDeadRunWorktree } from './deadRunWorktree.ts';
import { reapAndLogRunLeases } from './leaseReap.ts';
import {
	NON_TERMINAL_RUN_STATUSES,
	RECONCILED_EXIT_CODE,
	REMOVED_HEARTBEAT,
	withoutUnconfirmedPidNote,
} from './types.ts';

const NEVER_SEEN = {
	errorMessage: 'Run was active during web startup and cannot be resumed; reconciled to failed.',
	stopReason: 'heartbeat_missing',
} as const;
const STALE_HEARTBEAT_ERROR = 'Heartbeat stale at web startup; process presumed dead.';

function commandArgsJson(commandArgs: null | string[] | undefined): null | string {
	return commandArgs && commandArgs.length > 0 ? JSON.stringify(commandArgs) : null;
}

// Invoked once at web startup before serving. Reads each non-terminal `runs` row's on-disk
// heartbeat: fresh + non-terminal records resume (watchers re-register and the WebSocket stream
// picks up where it left off), terminal records inline-terminalize the DB row, and missing/stale
// records force-fail with the reconciliation sentinel exit code.
export async function reconcileStaleRuns(ctx: QueriesContext): Promise<ResumeRunInfo[]> {
	const now = Date.now();
	const staleRuns = await ctx.db
		.select()
		.from(runs)
		.where(inArray(runs.status, [...NON_TERMINAL_RUN_STATUSES]));
	const resumable: ResumeRunInfo[] = [];
	let failedCount = 0;
	let resumedCount = 0;
	let terminalizedCount = 0;
	for (const run of staleRuns) {
		// The verdict comes first, so that a run which wrote its end and then exited is still found.
		const firstVerdict = missingHeartbeatVerdict(run, now);
		const heartbeat = await readHeartbeatRecord(run.projectPath, run.id);
		const isAuditMode = run.mode === 'audit';
		if (heartbeat === 'unreadable') {
			// The file is there and may hold the run's end; the project's watcher reads it again.
			resumable.push({ projectPath: run.projectPath, runId: run.id });
			continue;
		}
		if (!heartbeat) {
			// A detached child between spawn and its first heartbeat looks exactly like this. Failing
			// it here marked the row failed and reaped its worktree while the child ran on, so its
			// real outcome was lost and its ceiling slot was handed to another run. The same verdict
			// as the in-session sweep decides: only a recorded process that is gone fails the row.
			// Past the window, a live or null pid is left running and shown as "No heartbeat since
			// start" (design revisions 6 and 7).
			const hadHeartbeat = run.heartbeatAt !== null;
			const { note, verdict } = await confirmMissingHeartbeat(run, firstVerdict);
			if (verdict !== 'dead') {
				// A run that has written heartbeats lost its file on the way. Its project is watched, so
				// that the run and its log are followed again as soon as the file is back.
				if (hadHeartbeat) resumable.push({ projectPath: run.projectPath, runId: run.id });
				if (verdict !== 'starting') reportLiveWithoutHeartbeat(run.id, verdict);
				continue;
			}
			// A run booked as never seen can be hidden from the history, so the reason has to be right.
			const { errorMessage: reason, stopReason } = hadHeartbeat
				? REMOVED_HEARTBEAT
				: NEVER_SEEN;
			const errorMessage = reason + note;
			await withSqliteRetry(
				() =>
					ctx.db
						.update(runs)
						.set({
							completedAt: now,
							durationMs: run.startedAt ? now - run.startedAt : null,
							errorMessage,
							exitCode: RECONCILED_EXIT_CODE,
							status: 'failed',
							stopReason,
						})
						.where(eq(runs.id, run.id)),
				{ label: 'run.reconcileStale.missingHeartbeat' },
			);
			// Run died with the web offline and never cleaned up its worktree — reap it, unless it
			// holds work that would be lost.
			const missingError = await reapDeadRunWorktree(ctx, run, errorMessage);
			if (isAuditMode) ctx.onProjectChanged?.(run.projectPath);
			ctx.hub.broadcast({
				payload: {
					error: missingError,
					exitCode: RECONCILED_EXIT_CODE,
					status: 'failed',
					stopReason,
				},
				runId: run.id,
				type: 'run_status',
			});
			await reapAndLogRunLeases(run.projectPath, run.id, 'dead run');
			failedCount++;
			continue;
		}
		const isTerminalHeartbeat = [
			'blocked',
			'completed',
			'failed',
			'stopped',
			'waiting_approval',
		].includes(heartbeat.state);
		if (isTerminalHeartbeat) {
			const finalStatus = terminalStatusFromHeartbeat(heartbeat);
			const completedAt = heartbeat.completedAt ?? now;
			await withSqliteRetry(
				() =>
					ctx.db
						.update(runs)
						.set({
							aiSummary: heartbeat.aiSummary,
							commandArgsJson:
								run.commandArgsJson ?? commandArgsJson(heartbeat.commandArgs),
							completedAt,
							durationMs: heartbeat.durationMs ?? completedAt - run.startedAt,
							errorMessage: withoutUnconfirmedPidNote(run.errorMessage),
							exitCode: heartbeat.exitCode,
							mode: heartbeat.mode,
							status: finalStatus,
							stopReason: heartbeat.stopReason,
							summary: heartbeat.summary,
						})
						.where(eq(runs.id, run.id)),
				{ label: 'run.reconcileStale.terminalHeartbeat' },
			);
			if (isAuditMode) ctx.onProjectChanged?.(run.projectPath);
			ctx.hub.broadcast({
				payload: {
					exitCode: heartbeat.exitCode,
					status: finalStatus,
					stopReason: heartbeat.stopReason,
				},
				runId: run.id,
				type: 'run_status',
			});
			await rm(activeRunFilePath(run.projectPath, run.id), { force: true }).catch(() => {});
			terminalizedCount++;
			continue;
		}
		if (now - heartbeat.heartbeatAt > CLI_ACTIVE_RUN_STALE_MS) {
			// CRITICAL: wall-clock staleness is only fatal when there is no pid to corroborate
			// or the pid is provably dead. When a pid is present and alive, a stale heartbeat
			// at web startup does NOT fail the run — a laptop sleep, NTP step, or container
			// suspend can advance Date.now() past the staleness window while the process is
			// still alive. Sweeping it to 'failed' would be a false positive that kills a
			// healthy run. The HeartbeatWatcher will re-evaluate and resume once the web is up.
			// A pid that now belongs to another process (its recorded start time differs) is not
			// this run, however alive it is; resuming it would hold a ceiling slot forever.
			if (
				heartbeat.pid !== null &&
				isProcessPossiblyAlive(heartbeat.pid) &&
				(await runProcessLiveness(heartbeat.pid, heartbeat.pidStartId ?? null)) !== 'dead'
			) {
				resumable.push({ projectPath: run.projectPath, runId: run.id });
				resumedCount++;
				continue;
			}
			await withSqliteRetry(
				() =>
					ctx.db
						.update(runs)
						.set({
							completedAt: now,
							durationMs: run.startedAt ? now - run.startedAt : null,
							errorMessage: STALE_HEARTBEAT_ERROR,
							exitCode: RECONCILED_EXIT_CODE,
							status: 'failed',
							stopReason: 'heartbeat_stale',
						})
						.where(eq(runs.id, run.id)),
				{ label: 'run.reconcileStale.staleHeartbeat' },
			);
			// Stale + dead process: reap the worktree it left behind, unless it holds work.
			const staleError = await reapDeadRunWorktree(ctx, run, STALE_HEARTBEAT_ERROR);
			if (isAuditMode) ctx.onProjectChanged?.(run.projectPath);
			ctx.hub.broadcast({
				payload: {
					error: staleError,
					exitCode: RECONCILED_EXIT_CODE,
					status: 'failed',
					stopReason: 'heartbeat_stale',
				},
				runId: run.id,
				type: 'run_status',
			});
			await rm(activeRunFilePath(run.projectPath, run.id), { force: true }).catch(() => {});
			await reapAndLogRunLeases(run.projectPath, run.id, 'dead run');
			failedCount++;
			continue;
		}
		resumable.push({ projectPath: run.projectPath, runId: run.id });
		resumedCount++;
	}
	if (failedCount > 0) {
		webLogger.warn(
			{ count: failedCount },
			'Reconciled orphaned runs with missing or stale heartbeats to failed',
		);
	}
	if (terminalizedCount > 0) {
		webLogger.info(
			{ count: terminalizedCount },
			'Terminalized runs that completed while web was offline',
		);
	}
	if (resumedCount > 0) {
		webLogger.info({ count: resumedCount }, 'Resumed in-flight run(s) after web restart');
	}
	return resumable;
}
