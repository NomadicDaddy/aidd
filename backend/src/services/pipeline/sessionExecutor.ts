import { and, eq, inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { RecipeDefinition } from '../../types.ts';
import type { BroadcastService } from './broadcastService.ts';
import type { ReportBuilder } from './reportBuilder.ts';
import type { SessionLifecycle } from './sessionLifecycle.ts';
import type { StepExecutor } from './stepExecutor.ts';
import type { ExecutionContext, ResumeResolution, StepExecutionResult } from './types.ts';

import { pipelineSessions } from '../../db/schema.ts';
import { recordDataMovement } from '../dataMovementTrace.ts';
import { stringifyError } from './helpers.ts';
import { resolveSessionTerminal } from './outcomeSummary.ts';
import { failOpenStepRows } from './stepRowSweeps.ts';

interface PipelineSessionExecutorInput {
	broadcast: BroadcastService;
	db: WebDatabase;
	forceStopFlags: Set<string>;
	lifecycle: SessionLifecycle;
	report: ReportBuilder;
	stepExecutor: StepExecutor;
	stopFlags: Set<string>;
}

export class PipelineSessionExecutor {
	private readonly input: PipelineSessionExecutorInput;

	constructor(input: PipelineSessionExecutorInput) {
		this.input = input;
	}

	async execute(recipe: RecipeDefinition, context: ExecutionContext): Promise<void> {
		await this.markRunning(context.sessionId, 'pipeline.session.running');
		try {
			const result = await this.input.stepExecutor.executeRecipeSteps(recipe, context);
			await this.finishResult(context, result);
		} catch (err) {
			await this.fail(context, err);
		} finally {
			this.clearStopFlags(context.sessionId);
		}
	}

	async resume(
		recipe: RecipeDefinition,
		context: ExecutionContext,
		resolution: ResumeResolution,
	): Promise<void> {
		await this.markRunning(context.sessionId, 'pipeline.session.resume');
		try {
			const result = await this.resumedResult(recipe, context, resolution);
			await this.finishResult(context, result);
		} catch (err) {
			await this.fail(context, err);
		} finally {
			this.clearStopFlags(context.sessionId);
		}
	}

	// Where a restarted session picks up. A step that failed at the write boundary just before the
	// restart ends the session there.
	private async resumedResult(
		recipe: RecipeDefinition,
		context: ExecutionContext,
		resolution: ResumeResolution,
	): Promise<StepExecutionResult> {
		// A failed step had already ended this held session, whatever its recipe would do next.
		if (await this.input.lifecycle.holds.isEnding(context)) {
			const errorMessage = await this.input.lifecycle.holds.endingError(context);
			await failOpenStepRows(this.input.db, context.sessionId, errorMessage);
			return { errorMessage, ok: false, stopped: false };
		}
		if (resolution.boundaryFailure) {
			return {
				...resolution.boundaryFailure,
				boundaryFailed: true,
				ok: false,
				stopped: false,
			};
		}
		if (resolution.inFlightStep) {
			return this.input.stepExecutor.resumeRecipeSteps(
				recipe,
				context,
				resolution.inFlightStep,
			);
		}
		return this.input.stepExecutor.executeRecipeSteps(
			recipe,
			context,
			undefined,
			resolution.startSequenceNumber,
		);
	}

	private clearStopFlags(sessionId: string): void {
		this.input.stopFlags.delete(sessionId);
		this.input.forceStopFlags.delete(sessionId);
	}

	// Terminalizes a non-stopped session from its persisted step results so a partial
	// success (some steps completed, a later one failed) resolves to
	// 'completed_with_failures' with a failed-step summary rather than a bare 'failed'.
	private async finishResult(
		context: ExecutionContext,
		result: { errorMessage?: string | undefined; ok: boolean; stopped?: boolean },
	): Promise<void> {
		const completedAt = Date.now();
		if (result.stopped || this.input.stopFlags.has(context.sessionId)) {
			await this.input.lifecycle.finishSession(
				context.sessionId,
				'stopped',
				completedAt,
				undefined,
			);
			return;
		}
		const report = await this.input.report.getReport(context.sessionId);
		const outcome = resolveSessionTerminal(
			result.ok,
			result.errorMessage,
			report?.stepResults ?? [],
		);
		const ending = await this.input.lifecycle.holds.endingError(context);
		await this.input.lifecycle.finishSession(
			context.sessionId,
			outcome.status,
			completedAt,
			ending ?? outcome.errorMessage,
		);
	}

	private async markRunning(sessionId: string, operation: string): Promise<void> {
		const updated = await this.input.db
			.update(pipelineSessions)
			.set({ status: 'running' })
			.where(
				and(
					eq(pipelineSessions.id, sessionId),
					inArray(pipelineSessions.status, ['queued', 'running']),
				),
			)
			.returning({ id: pipelineSessions.id });
		if (updated.length === 0) {
			// Stop was asked for before this execution started, or before a restart resumed it: the
			// row says 'stopping' (or is already terminal) and must not be written back to running.
			// The flag makes the execution wait for the session's runs and then end it as stopped.
			this.input.stopFlags.add(sessionId);
			return;
		}
		recordDataMovement({
			category: 'database',
			operation,
			status: 'success',
			summary: { sessionId },
			target: 'pipelineSessions',
		});
		this.input.broadcast.sessionStatus(sessionId, 'running');
	}

	private async fail(context: ExecutionContext, err: unknown): Promise<void> {
		const { sessionId } = context;
		const message = stringifyError(err);
		await this.input.lifecycle.finishSession(sessionId, 'failed', Date.now(), message);
	}
}
