import { and, eq, inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { StepFailureKind } from '../../db/schema.ts';
import type { PipelineSessionStatus, PipelineStepResultRecord } from '../../types.ts';
import type { TelemetryService } from '../telemetryService.ts';
import type { BroadcastService } from './broadcastService.ts';
import type { ReportBuilder } from './reportBuilder.ts';
import type { CompleteStepRowInput, InsertStepResultInput } from './stepRowWriter.ts';
import type { PipelineSessionRow, ResumeResolution } from './types.ts';

import { pipelineSessions, pipelineStepResults } from '../../db/schema.ts';
import { recordDataMovement } from '../dataMovementTrace.ts';
import { closeEndedSessionHold } from '../run/sessionHoldClose.ts';
import { RunControlError, type RunService } from '../runService.ts';
import { PROCESS_CLEANUP_TIMEOUT_MS } from './constants.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { PipelineProgressService } from './progressService.ts';
import { HOLD_AT_SESSION_END, SessionHolds } from './sessionHold.ts';
import { dumpSessionMetrics } from './sessionMetricsDump.ts';
import {
	deriveResumeResolution as deriveResumeResolutionFn,
	type ReconcileResult,
	reconcileStaleSessions as reconcileStaleSessionsFn,
} from './sessionReconciler.ts';
import { activeStepRunIds, anyRunWorks } from './sessionRuns.ts';
import { killShellProcesses } from './shellStepKill.ts';
import {
	completeStepRow,
	insertStepResult,
	linkStepRowRun,
	markStepRowRunning,
	setStepRowFailureKind,
} from './stepRowWriter.ts';

export type { ReconcileResult } from './sessionReconciler.ts';

export class SessionLifecycle {
	readonly holds: SessionHolds;
	readonly progress: PipelineProgressService;
	private readonly db: WebDatabase;
	private readonly broadcast: BroadcastService;
	private readonly report: ReportBuilder;
	private readonly runService: RunService;
	private readonly telemetryService: TelemetryService;
	private readonly activeShellProcesses: Map<string, Set<ReturnType<typeof Bun.spawn>>>;
	private readonly stopFlags: Set<string>;
	// Sessions whose stop was forced: their runs are killed, never just asked to stop.
	private readonly forceStopFlags: Set<string>;
	private readonly activeExecutions: Map<string, Promise<void>>;

	constructor(input: {
		activeExecutions: Map<string, Promise<void>>;
		activeShellProcesses: Map<string, Set<ReturnType<typeof Bun.spawn>>>;
		broadcast: BroadcastService;
		db: WebDatabase;
		forceStopFlags: Set<string>;
		report: ReportBuilder;
		runService: RunService;
		stopFlags: Set<string>;
		telemetryService: TelemetryService;
	}) {
		this.db = input.db;
		this.broadcast = input.broadcast;
		this.report = input.report;
		this.runService = input.runService;
		this.telemetryService = input.telemetryService;
		this.activeShellProcesses = input.activeShellProcesses;
		this.stopFlags = input.stopFlags;
		this.forceStopFlags = input.forceStopFlags;
		this.activeExecutions = input.activeExecutions;
		this.holds = new SessionHolds(input.db);
		this.progress = new PipelineProgressService(input.db, input.broadcast);
	}

	async reconcileStaleSessions(
		classifier: (session: PipelineSessionRow) => Promise<{ fail: string } | ResumeResolution>,
		onlyId?: string,
	): Promise<ReconcileResult> {
		return reconcileStaleSessionsFn(this.reconcilerDeps(), classifier, onlyId);
	}

	async deriveResumeResolution(session: PipelineSessionRow): Promise<ResumeResolution> {
		return deriveResumeResolutionFn(this.reconcilerDeps(), session);
	}

	private reconcilerDeps(): Parameters<typeof deriveResumeResolutionFn>[0] {
		return {
			activeSessionIds: () => new Set(this.activeExecutions.keys()),
			db: this.db,
			runService: this.runService,
			telemetryService: this.telemetryService,
		};
	}

	/**
	 * Session Stop. A session with a live execution moves to 'stopping': each run it owns is asked
	 * to stop through its stop file and ends at its iteration boundary, shell steps are killed at
	 * once, and the execution itself finishes the session as 'stopped' once the runs it waits on
	 * are terminal, recording each step's real outcome on the way. A plain Stop on a session that
	 * is already stopping changes nothing; `force` (on a running or stopping session) kills the
	 * runs' process trees instead, including any run its steps link after this call.
	 * @param id The pipeline session.
	 * @param options What kind of stop this is.
	 * @param options.force End the runs now rather than at their iteration boundary.
	 * @returns The session's status when the call returns: 'stopping' while a run still works.
	 */
	async stopSession(
		id: string,
		options: { force?: boolean | undefined } = {},
	): Promise<PipelineSessionStatus> {
		const session = await this.report.getSession(id);
		if (!session) throw new RunControlError(`Pipeline session not found: ${id}`, 404);
		if (!isActiveSessionStatus(session.status)) {
			throw new RunControlError(
				`Pipeline session is already in terminal status '${session.status}': ${id}`,
			);
		}
		const force = options.force === true;
		if (session.status === 'stopping' && !force) return 'stopping';
		this.stopFlags.add(id);
		recordDataMovement({
			category: 'database',
			operation: force ? 'pipeline.session.stop.force' : 'pipeline.session.stop.request',
			status: 'success',
			summary: { sessionId: id },
			target: 'pipelineSessions',
		});
		const execution = this.activeExecutions.get(id);
		if (!execution) {
			return await this.stopWithoutExecution(id, force);
		}
		await this.markStopping(id);
		// The graceful request reaches each run through the RunWaiter that waits on it, which sees
		// the stop flag within a poll and also covers a run linked after this point. A force stop
		// cannot wait for that: it kills every run tree the session's in-flight steps hold. A run
		// not linked yet (its launch still in flight) is killed by its RunWaiter once it is, which
		// is why the force flag is set first and kept until the execution finishes.
		if (force) {
			this.forceStopFlags.add(id);
			for (const runId of await activeStepRunIds(this.db, id)) {
				await this.runService.killRun(runId).catch(() => undefined);
			}
		}
		await this.killShellSteps(id);
		// A shell step, or a run that had already exited, settles at once; give the execution a
		// moment so the answer can say the session stopped rather than that it is stopping.
		await Promise.race([execution, Bun.sleep(PROCESS_CLEANUP_TIMEOUT_MS)]);
		return (await this.report.getSession(id))?.status ?? 'stopped';
	}

	private async markStopping(id: string): Promise<void> {
		const updated = await this.db
			.update(pipelineSessions)
			.set({ status: 'stopping', stopRequestedAt: Date.now() })
			.where(
				and(
					eq(pipelineSessions.id, id),
					inArray(pipelineSessions.status, ['queued', 'running']),
				),
			)
			.returning({ id: pipelineSessions.id });
		if (updated.length > 0) this.broadcast.sessionStatus(id, 'stopping');
	}

	// A force stop kills here too: with no execution in this process (one not yet re-attached after
	// a restart, say) nothing else would escalate a graceful request to a kill.
	// Nothing here waits on the runs either. When all have ended the session ends now; while one
	// still works it stays 'stopping', and PipelineService resumes it so its real outcome is kept.
	private async stopWithoutExecution(
		id: string,
		force: boolean,
	): Promise<'stopped' | 'stopping'> {
		const runIds = await activeStepRunIds(this.db, id);
		for (const runId of runIds) {
			const stop = force ? this.runService.killRun(runId) : this.runService.stopRun(runId);
			await stop.catch(() => undefined);
		}
		await this.killShellSteps(id);
		if (await anyRunWorks(this.runService, runIds)) {
			if (force) this.forceStopFlags.add(id);
			await this.markStopping(id);
			return 'stopping';
		}
		const completedAt = Date.now();
		await this.db
			.update(pipelineStepResults)
			.set({ completedAt, status: 'stopped' })
			.where(
				and(
					eq(pipelineStepResults.sessionId, id),
					inArray(pipelineStepResults.status, ['queued', 'running']),
				),
			);
		await this.progress.refreshCompleted(id);
		await this.finishSession(id, 'stopped', completedAt, undefined);
		return 'stopped';
	}

	private async killShellSteps(id: string): Promise<void> {
		await killShellProcesses(
			[...(this.activeShellProcesses.get(id) ?? [])],
			(childProcess) => this.activeShellProcesses.get(id)?.has(childProcess) ?? false,
		);
	}

	async finishSession(
		sessionId: string,
		// Never 'stopping': that is entered by stopSession and left only by finishing.
		status: Exclude<PipelineSessionStatus, 'stopping'>,
		completedAt: number,
		errorMessage: string | undefined,
	): Promise<void> {
		const session = await this.report.getSession(sessionId);
		if (!session) return;
		if (!isActiveSessionStatus(session.status)) return;
		// Written before the terminal status is persisted, so a reader that sees a finished session
		// always finds its last metrics on disk. It is best-effort and swallows its own errors.
		await dumpSessionMetrics(this.report, sessionId, session.projectPath, {
			completedAt,
			errorMessage: errorMessage ?? null,
			status,
		});
		const ended = await this.db
			.update(pipelineSessions)
			.set({
				completedAt,
				durationMs: completedAt - session.startedAt,
				errorMessage: errorMessage ?? null,
				hold: HOLD_AT_SESSION_END,
				status,
			})
			.where(eq(pipelineSessions.id, sessionId))
			.returning({ hold: pipelineSessions.hold });
		recordDataMovement({
			category: 'database',
			operation: 'pipeline.session.finish',
			status: 'success',
			summary: { sessionId, status },
			target: 'pipelineSessions',
		});
		const durationMs = completedAt - session.startedAt;
		await this.recordTelemetry(sessionId, status, { completedAt, durationMs, errorMessage });
		this.broadcast.sessionStatus(sessionId, status);
		if (ended[0]?.hold === 'closing') await this.closeHold(sessionId, session.projectPath);
		this.runService.requestRetentionSweep();
	}

	private async recordTelemetry(
		sessionId: string,
		status: Exclude<PipelineSessionStatus, 'stopping'>,
		ended: { completedAt: number; durationMs: number; errorMessage: string | undefined },
	): Promise<void> {
		if (status === 'queued') return;
		// invocation_events.status has no 'completed_with_failures' member; a partial
		// success is recorded as 'failed' for telemetry (the recipe did not complete
		// cleanly) while the richer status lives on the session row.
		await this.telemetryService.recordCompletionBySessionId(sessionId, {
			...ended,
			status: status === 'completed_with_failures' ? 'failed' : status,
		});
	}

	private async closeHold(id: string, projectPath: string): Promise<void> {
		const cancelRun = (runId: string): Promise<void> => this.runService.killRun(runId);
		await closeEndedSessionHold({ cancelRun, db: this.db }, { id, projectPath });
	}

	// The four per-row writes live in `stepRowWriter.ts`; they stay on this class because every
	// caller already holds a lifecycle, and because `markStepRunning` has to publish progress after
	// the write — the one thing the writer module deliberately does not know about.
	async createStepResult(input: InsertStepResultInput): Promise<PipelineStepResultRecord> {
		return insertStepResult(this.db, input);
	}

	async markStepRunning(resultId: string, startedAt: number): Promise<void> {
		await markStepRowRunning(this.db, resultId, startedAt);
		await this.progress.publishActive(resultId);
	}

	async completeStep(input: CompleteStepRowInput): Promise<void> {
		await completeStepRow(this.db, input);
	}

	async setStepFailureKind(
		resultId: string,
		failureKind: null | StepFailureKind,
		errorMessage?: string,
	): Promise<void> {
		await setStepRowFailureKind(this.db, resultId, failureKind, errorMessage);
	}

	async setStepRunId(resultId: string, runId: string): Promise<void> {
		await linkStepRowRun(this.db, resultId, runId);
	}
}
