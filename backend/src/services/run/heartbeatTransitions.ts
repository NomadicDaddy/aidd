import {
	activeRunFilePath,
	type CliActiveRunRecord,
	type CliActiveRunSource,
} from 'aidd-shared/metadata/active-runs';
import { runStopFilePath } from 'aidd-shared/metadata/paths';
import { rm } from 'node:fs/promises';

import type { HeartbeatWriteOutcome } from '../../db/commands.ts';
import type { WebRunStatus } from '../../types.ts';
import type { HeartbeatWatcherContext, WebRunRow } from './heartbeatWatcherTypes.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { webLogger } from '../../logger.ts';
import { recordDataMovement } from '../dataMovementTrace.ts';
import { terminalStatusFromHeartbeat } from './activeRunHeartbeatFile.ts';
import { asContinuationReason, resolveHeartbeatContinuationValue } from './continuation.ts';
import { stopTail } from './heartbeatLiveness.ts';
import { reapAndLogRunLeases } from './leaseReap.ts';
import { prepareStaleRunRecovery, replayStaleRunArtifacts } from './staleAuditRecovery.ts';
import {
	endedRunError,
	RECONCILED_EXIT_CODE,
	REMOVED_HEARTBEAT,
	TELEMETRY_RUN_SOURCES,
} from './types.ts';

// Sync the linked invocation_events row to the now-terminal `runs` row. The terminal write to
// `runs` has already committed by every caller, so this copies the authoritative facts (status,
// exit code, stop reason via the run row) onto telemetry — keeping the two ledgers in agreement
// without recomputing the outcome here.
async function syncInvocationFromRun(
	ctx: HeartbeatWatcherContext,
	existing: WebRunRow,
): Promise<void> {
	const source = existing.source as CliActiveRunSource;
	if (!TELEMETRY_RUN_SOURCES.has(source)) return;
	await ctx.telemetry.reconcileInvocationFromRun(existing.id).catch((error: unknown) => {
		webLogger.warn(
			{ err: error, runId: existing.id },
			'Failed to sync run invocation telemetry',
		);
	});
}

function broadcastInsertedRun(
	ctx: HeartbeatWatcherContext,
	record: CliActiveRunRecord,
	status: WebRunStatus,
	errorMessage: null | string,
): void {
	ctx.hub.broadcast({
		payload: {
			error: errorMessage ?? undefined,
			exitCode: record.exitCode,
			status,
			stopReason: record.stopReason,
			summary: record.summary,
		},
		runId: record.id,
		type: 'run_status',
	});
	if (record.mode === 'audit') {
		ctx.onProjectChanged?.(record.projectPath);
	}
}

export async function terminalize(
	ctx: HeartbeatWatcherContext,
	record: CliActiveRunRecord,
): Promise<void> {
	const completedAt = record.completedAt ?? Date.now();
	const durationMs = record.durationMs ?? completedAt - record.startedAt;
	const finalStatus: WebRunStatus = terminalStatusFromHeartbeat(record);
	const continuationValue = await resolveHeartbeatContinuationValue(record, finalStatus);

	// Atomic read-modify-write inside the DB worker's terminalizeRun command: the
	// existence/terminal check and the resulting insert-or-update commit as one IMMEDIATE
	// transaction, so they cannot race a concurrent writer between read and write.
	// withSqliteRetry absorbs transient lock contention; a persistent failure leaves the
	// heartbeat file in place (we return before cleanup) so a later sweep retries — never
	// stranding the row in 'running' while deleting its retry signal.
	let outcome: HeartbeatWriteOutcome;
	try {
		outcome = await withSqliteRetry(
			() =>
				ctx.commands.terminalizeRun({
					completedAt,
					continuationValue,
					durationMs,
					finalStatus,
					record,
				}),
			{ label: 'heartbeat.terminalize' },
		);
	} catch (err) {
		webLogger.warn({ err, runId: record.id }, 'Failed to terminalize run');
		return;
	}

	// Drain and flush the log tail BEFORE announcing terminal status. stopTail emits any buffered
	// bytes as a final run_output frame; broadcasting it ahead of run_status means the client gets
	// the complete transcript first and never receives a late output chunk after the run ended —
	// which would otherwise flip the live console back into the "streaming" state post-termination.
	await stopTail(ctx, record.id);
	if (outcome.kind === 'inserted') {
		broadcastInsertedRun(ctx, record, finalStatus, endedRunError(null, record));
	} else if (outcome.kind === 'updated') {
		recordDataMovement({
			category: 'database',
			operation: 'run.terminalize',
			status: 'success',
			summary: { runId: record.id, status: finalStatus },
			target: 'runs',
		});
		ctx.hub.broadcast({
			payload: {
				error: endedRunError(outcome.existing.errorMessage, record) ?? undefined,
				exitCode: record.exitCode,
				status: finalStatus,
				stopReason: record.stopReason,
				summary: record.summary,
			},
			runId: record.id,
			type: 'run_status',
		});
		await syncInvocationFromRun(ctx, outcome.existing);
		if (outcome.existing.mode === 'audit') {
			ctx.onProjectChanged?.(outcome.existing.projectPath);
		}
	}
	// Continuation hook fires only for rows this transition actually terminalized (never the
	// already-terminal branch, so a duplicate heartbeat scan cannot double-chain). The command
	// forces 'none' for pipeline-owned rows, so re-deriving the reason from the persisted value
	// would race; the receiver re-reads the row and re-checks the pipeline gate itself.
	if (outcome.kind !== 'already-terminal') {
		const reason = asContinuationReason(continuationValue);
		if (
			reason !== null &&
			(outcome.kind === 'inserted' || outcome.existing.pipelineSessionId === null)
		) {
			ctx.onRunContinuation?.(record.id, reason);
		}
	}
	// The run reported its own exit, so both of its per-run signal files are spent: the heartbeat
	// file is this transition's retry signal, and the stop file is the request the run just
	// honored. annotateStopRequested only reads the stop file for 'running' rows and documents
	// that the flag self-heals once the run terminalizes, so clearing it here is what makes that
	// true for a run the backend never had to force. Only this path clears it — a stale or removed
	// heartbeat never confirmed the process read the request, and stopRun already clears the file
	// itself on the branch where it finds the process gone.
	await rm(activeRunFilePath(record.projectPath, record.id), { force: true }).catch(() => {});
	await rm(runStopFilePath(record.projectPath, record.id), { force: true }).catch(() => {});
	if (outcome.kind !== 'already-terminal') ctx.onRunTerminal?.();
}

export async function markStale(
	ctx: HeartbeatWatcherContext,
	record: CliActiveRunRecord,
): Promise<void> {
	const completedAt = Date.now();
	const errorMessage = 'Heartbeat stale; run process appears to be dead.';
	// The agent may have emitted its result in the seconds before the process died. Reading that
	// payload is safe here; replaying it is deferred until the write below is won.
	const plan = await prepareStaleRunRecovery(record);
	const staleRecord = plan.record;

	let outcome: HeartbeatWriteOutcome;
	try {
		outcome = await withSqliteRetry(
			() => ctx.commands.markRunStale({ completedAt, errorMessage, record: staleRecord }),
			{ label: 'heartbeat.markStale' },
		);
	} catch (err) {
		webLogger.warn({ err, runId: record.id }, 'Failed to mark run stale');
		return;
	}
	// This writer owns the terminal transition, so the recovered payload — the whole product of a
	// run that died after finishing its work — is now replayed into real artifacts.
	const summary = await replayStaleRunArtifacts(ctx.db, plan, outcome.kind);

	// A hard death skips the in-process release, so this run's cross-run feature leases outlive it,
	// and sweepOrphanedRuns cannot collect them: it scans only non-terminal rows and the write above
	// just drove this one terminal. The lease module removes only claims whose own holder is gone,
	// so a run misjudged stale keeps its live claims. Placed before the branches so an
	// already-terminal row is covered too.
	await reapAndLogRunLeases(record.projectPath, record.id, 'stale run');

	if (outcome.kind === 'inserted') {
		broadcastInsertedRun(ctx, { ...staleRecord, summary }, 'failed', errorMessage);
		await stopTail(ctx, record.id);
		await rm(activeRunFilePath(record.projectPath, record.id), { force: true }).catch(() => {});
		ctx.onRunTerminal?.();
		return;
	}
	if (outcome.kind === 'already-terminal') {
		await stopTail(ctx, record.id);
		// The row is terminal but its heartbeat file lingered; remove it so the watcher does
		// not keep re-reading a dead run every sweep.
		await rm(activeRunFilePath(record.projectPath, record.id), { force: true }).catch(() => {});
		return;
	}
	ctx.hub.broadcast({
		payload: {
			error: errorMessage,
			exitCode: -1,
			status: 'failed',
			stopReason: staleRecord.stopReason ?? 'heartbeat_stale',
			summary,
		},
		runId: record.id,
		type: 'run_status',
	});
	await syncInvocationFromRun(ctx, outcome.existing);
	if (outcome.existing.mode === 'audit') {
		ctx.onProjectChanged?.(outcome.existing.projectPath);
	}
	await stopTail(ctx, record.id);
	// Stale detection drove the row to terminal 'failed'; remove its authoritative-dead on-disk
	// heartbeat so later sweeps do not keep rescanning it.
	await rm(activeRunFilePath(record.projectPath, record.id), { force: true }).catch(() => {});
	ctx.onRunTerminal?.();
}

/**
 * Books a run as failed whose heartbeat file and process are both gone.
 * @param ctx - The watcher's context.
 * @param runId - The run.
 * @returns False when the row couldn't be written, so that the caller tries again.
 */
export async function reconcileRemovedRow(
	ctx: HeartbeatWatcherContext,
	runId: string,
): Promise<boolean> {
	const completedAt = Date.now();
	const errorMessage = REMOVED_HEARTBEAT.errorMessage;
	let outcome: HeartbeatWriteOutcome;
	try {
		outcome = await withSqliteRetry(
			() =>
				ctx.commands.reconcileDeadRun({
					completedAt,
					errorMessage,
					exitCode: RECONCILED_EXIT_CODE,
					runId,
					stopReason: REMOVED_HEARTBEAT.stopReason,
				}),
			{ label: 'heartbeat.handleRemoved' },
		);
	} catch (err) {
		webLogger.warn({ err, runId }, 'Failed to reconcile removed-heartbeat run');
		return false;
	}
	if (outcome.kind !== 'updated') return true;
	ctx.hub.broadcast({
		payload: {
			error: errorMessage,
			exitCode: RECONCILED_EXIT_CODE,
			status: 'failed',
			stopReason: REMOVED_HEARTBEAT.stopReason,
		},
		runId,
		type: 'run_status',
	});
	await syncInvocationFromRun(ctx, outcome.existing);
	if (outcome.existing.mode === 'audit') {
		ctx.onProjectChanged?.(outcome.existing.projectPath);
	}
	ctx.onRunTerminal?.();
	return true;
}
