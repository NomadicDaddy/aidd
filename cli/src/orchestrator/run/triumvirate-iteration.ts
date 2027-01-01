import type { SelectedWork } from 'aidd-shared/modes/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import { createBackend } from 'aidd-shared/backends/factory';
import { type AgentRunResult, orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { runRepoDir } from 'aidd-shared/plan/types';

import type { CompiledPrompt } from '../../prompts/types.ts';

import { extractIterationDetails } from '../details.ts';
import { backendFailureReason } from '../details/event-accumulator.ts';
import { runTriumvirateIteration } from '../triumvirate.ts';
import { writeRunSummary } from './artifacts.ts';
import {
	continuableBackendInterruptionRetryLimit,
	formatContinuableBackendInterruptionLimitSummary,
	isContinuableBackendInterruption,
} from './continuation.ts';
import { gitDirtyFileCount } from './git.ts';
import { accumulateIterationEvidence, accumulateIterationMetrics } from './run-accumulator.ts';
import { handleRateLimit, rateLimitEndSummary } from './run-gates.ts';
import { settleVerificationServer } from './settle-verification-server.ts';
import { hasStopRequested } from './stop-request.ts';
import {
	finishTriumvirateWallClockTimeout,
	planningStageFlailingOutcome,
	stopTriumvirateRun,
	type TriumvirateIterationOutcome,
} from './triumvirate-stage-outcomes.ts';
import {
	type MoveFn,
	type OrchestratorDeps,
	type RunAccumulator,
	runRuntimeFields,
} from './types.ts';

export async function runTriumvirateIterationStep(input: {
	acc: RunAccumulator;
	compiled: CompiledPrompt;
	consecutiveAborts: number;
	consecutiveContinuableInterruptions: number;
	controller: AbortController;
	deps: OrchestratorDeps;
	gitHeadBefore: string | undefined;
	iteration: number;
	iterationArtifactIndex: number;
	move: MoveFn;
	plan: RunPlan;
	runStartedAtMs: number;
	startedAt: string;
	startedAtMs: number;
	work: SelectedWork;
}): Promise<TriumvirateIterationOutcome> {
	const {
		acc,
		compiled,
		consecutiveAborts,
		consecutiveContinuableInterruptions,
		controller,
		deps,
		gitHeadBefore,
		iteration,
		iterationArtifactIndex,
		move,
		plan,
		runStartedAtMs,
		startedAt,
		startedAtMs,
		work,
	} = input;

	const triumvirate = await runTriumvirateIteration({
		backendFactory: deps.backendFactory ?? createBackend,
		beforeReap: async () => await acc.appVerifier?.beforeReap(),
		compiledPrompt: compiled.text,
		iteration,
		plan,
		runStartedAtMs,
		// Relay run-wide stop/abort into every stage.
		signal: controller.signal,
		store: deps.store,
		work,
		...(deps.completionMarkerGraceMs !== undefined
			? { completionMarkerGraceMs: deps.completionMarkerGraceMs }
			: {}),
		...(gitHeadBefore !== undefined ? { gitHeadBefore } : {}),
		...(deps.observer?.onAgentEvent ? { onAgentEvent: deps.observer.onAgentEvent } : {}),
	});
	const stageEvents = triumvirate.status === 'aborted' ? [] : triumvirate.result?.events;
	await settleVerificationServer(acc, deps, stageEvents ?? []);
	const metrics = triumvirate.metrics;
	const triumvirateArtifacts = triumvirate.artifact;
	if (triumvirate.status === 'executed') {
		const result = triumvirate.result;
		const stopRequestedAfterRun = await hasStopRequested(deps.store, plan.stopPolicy);
		return {
			completionFinalizedBeforeBackendExit: triumvirate.completionFinalizedBeforeBackendExit,
			events: result.events,
			exitCode: result.exitCode,
			kind: 'executed',
			metrics,
			result,
			stopRequestedAfterRun,
			triumvirateArtifacts,
			wallClockTimedOut: triumvirate.wallClockTimedOut ?? false,
		};
	}

	accumulateIterationMetrics(acc, metrics);
	const endedAtMs = Date.now();
	const endedAt = new Date(endedAtMs).toISOString();
	const stageResult = triumvirate.status === 'invalid' ? triumvirate.result : undefined;
	acc.backendFailure = backendFailureReason(stageResult);
	// Only an unbroken run of weekly-limit iterations counts toward its hour.
	if (stageResult?.exitCode !== orchestratorExitCodes.rateLimited) delete acc.weeklyLimitSinceMs;
	if (stageResult?.exitCode === orchestratorExitCodes.flailing) {
		return await planningStageFlailingOutcome({
			artifacts: triumvirateArtifacts,
			metrics,
			result: stageResult,
			stopPolicy: plan.stopPolicy,
			store: deps.store,
		});
	}
	const stageDetails =
		stageResult !== undefined
			? extractIterationDetails(stageResult.events, stageResult.exitCode, work, {
					residualDirtyFilesCount: await gitDirtyFileCount(runRepoDir(plan)),
				})
			: undefined;
	// Keep failed-stage path evidence aligned with the accumulated metric counts.
	if (stageDetails !== undefined) {
		accumulateIterationEvidence(acc, stageDetails);
	}
	const shouldContinueAfterStageFailure =
		stageResult !== undefined &&
		stageDetails !== undefined &&
		isContinuableBackendInterruption(stageResult.exitCode, stageDetails) &&
		plan.stopPolicy.continueOnTimeout;
	// Preserve missingResult from invalidPlanningOutputResult instead of flattening it to exit 7.
	const finalExitCode =
		triumvirate.wallClockTimedOut === true
			? orchestratorExitCodes.aborted
			: triumvirate.status === 'aborted'
				? orchestratorExitCodes.success
				: stageResult?.exitCode === orchestratorExitCodes.missingResult
					? orchestratorExitCodes.missingResult
					: orchestratorExitCodes.validationError;
	const recordedExitCode =
		triumvirate.wallClockTimedOut === true
			? orchestratorExitCodes.aborted
			: (stageResult?.exitCode ?? finalExitCode);
	const stopRequestedAfterStageFailure = await hasStopRequested(deps.store, plan.stopPolicy);
	const structured = {
		durationMs: endedAtMs - startedAtMs,
		endedAt,
		exitCode: recordedExitCode,
		iteration,
		promptChars: compiled.text.length,
		runId: acc.runId,
		snapshotKey: compiled.snapshotKey,
		startedAt,
		summary: triumvirate.summary,
		...runRuntimeFields(plan),
		metrics,
		...(stageDetails !== undefined
			? {
					commands: stageDetails.commands,
					detailsSummary: stageDetails.summary,
					errors: stageDetails.errors,
					filesCreated: stageDetails.filesCreated,
					filesEdited: stageDetails.filesEdited,
					filesRead: stageDetails.filesRead,
					outcome: stageDetails.outcome,
				}
			: {}),
		selectedWork: work,
		stopRequested: stopRequestedAfterStageFailure,
		...(acc.appVerifier?.server ? { verificationServer: acc.appVerifier.server } : {}),
		...triumvirate.artifact,
	};
	const guardResult: AgentRunResult = stageResult ?? {
		events: [],
		exitCode: finalExitCode,
		filesModified: [],
		selectedWork: work,
		transcript: '',
	};
	move({ result: guardResult, type: 'process_result' });
	const log = stageResult !== undefined ? `${stageResult.transcript}\n` : '';
	await deps.store.writeIteration({ index: iterationArtifactIndex, log, structured });
	await deps.observer?.onIteration?.({ log, structured });
	move({ result: guardResult, type: 'write_artifacts' });
	const runEnd = { acc, deps, move, plan, summary: triumvirate.summary };
	if (stopRequestedAfterStageFailure) {
		return await stopTriumvirateRun(runEnd, 'stop requested after triumvirate stage failure');
	}
	// Preserve the shared in-stage/between-stage timeout classification in the run ledger.
	if (triumvirate.wallClockTimedOut === true) {
		return await finishTriumvirateWallClockTimeout(runEnd);
	}
	if (stageResult?.exitCode === orchestratorExitCodes.rateLimited) {
		const rate = await handleRateLimit(
			deps,
			plan,
			stageResult.events,
			controller,
			iteration,
			runStartedAtMs,
			// The stage result does not name which role's backend was limited, so nothing is rested,
			// and an hour of zai's weekly limit ends the run saying so.
			undefined,
			acc,
		);
		if (rate.stopRequested) {
			return await stopTriumvirateRun(runEnd, 'stop requested during rate-limit wait');
		}
		// Avoid pointless backoff while preserving the provider rate-limit classification.
		const summary = rateLimitEndSummary(triumvirate.summary, plan, rate);
		if (summary !== undefined) {
			move({ summary, type: 'complete' });
			const rateLimitedExit = await writeRunSummary(
				deps,
				plan,
				acc,
				'exit_error',
				orchestratorExitCodes.rateLimited,
				summary,
			);
			return { exitCode: rateLimitedExit, kind: 'return' };
		}
		return {
			consecutiveAborts,
			consecutiveContinuableInterruptions: 0,
			exitCode: orchestratorExitCodes.rateLimited,
			kind: 'continue',
		};
	}
	if (shouldContinueAfterStageFailure) {
		const retryLimit = continuableBackendInterruptionRetryLimit(plan);
		if (
			retryLimit !== null &&
			consecutiveContinuableInterruptions >= retryLimit &&
			stageDetails !== undefined
		) {
			const summary = formatContinuableBackendInterruptionLimitSummary(
				triumvirate.summary,
				recordedExitCode,
				stageDetails,
				retryLimit,
			);
			move({ summary, type: 'complete' });
			const limitExit = await writeRunSummary(
				deps,
				plan,
				acc,
				'exit_error',
				recordedExitCode,
				summary,
			);
			return { exitCode: limitExit, kind: 'return' };
		}
		return {
			consecutiveAborts: 0,
			consecutiveContinuableInterruptions: consecutiveContinuableInterruptions + 1,
			exitCode: recordedExitCode,
			kind: 'continue',
		};
	}
	move({ summary: triumvirate.summary, type: 'complete' });
	const stageExit = await writeRunSummary(
		deps,
		plan,
		acc,
		triumvirate.status === 'aborted' ? 'blocked' : 'exit_error',
		finalExitCode,
		triumvirate.summary,
	);
	return { exitCode: stageExit, kind: 'return' };
}
