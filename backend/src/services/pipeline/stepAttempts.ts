import type { WriteGuardSnapshot } from 'aidd-shared/pipeline/writeAllowlist';

import type {
	PipelineStepResultRecord,
	RecipeConfigValue,
	RecipeStepDefinition,
} from '../../types.ts';
import type { StepRunnerDeps } from './stepRunner.ts';

import { stringifyError } from './helpers.ts';
import { settleFailure } from './sessionHold.ts';
import {
	BOUNDARY_PENDING,
	HookBoundaryError,
	withBoundaryError,
	WRITE_BOUNDARY,
	writeBoundaryError,
} from './stepBoundary.ts';
import {
	type ExecutionContext,
	type StepDispatchResult,
	type StepExecutionResult,
	stoppedStepOutcome,
} from './types.ts';

/** Where a step stands once its dispatch attempts are over and before its row is terminalized. */
export type AttemptsOutcome =
	| {
			dispatch: StepDispatchResult;
			kind: 'ran';
			row: PipelineStepResultRecord;
			startedAt: number;
	  }
	| { kind: 'stopped'; result: StepExecutionResult };

/** The step being attempted, and the row its first attempt already owns. */
export interface AttemptsInput {
	/** The write-guard snapshot the dispatch is measured against, or null when unguarded. */
	baseline: null | WriteGuardSnapshot;
	config: Record<string, RecipeConfigValue>;
	context: ExecutionContext;
	firstRow: PipelineStepResultRecord;
	parentStepResultId: string | undefined;
	sequenceNumber: number;
	step: RecipeStepDefinition;
}

interface Attempt {
	row: PipelineStepResultRecord;
	startedAt: number;
}

// Each attempt owns a persisted row. Attempt 1 reuses the row executeStep created, which its
// pre-hook already parents to; every retry inserts a sibling with the same parent, depth, sequence
// number and step definition, so a failure that provoked a retry stays on record.
// The superseded attempt is terminalized only once its successor row exists. Resume reads a step
// as in flight from a parentless queued/running row at its sequence number and nothing else, so a
// step still owed an attempt must never be without one, or a restart skips the retry.
async function openRetry(
	deps: StepRunnerDeps,
	input: AttemptsInput,
	attemptNumber: number,
	superseded: { attempt: Attempt; dispatch: StepDispatchResult },
): Promise<Attempt> {
	const row = await deps.lifecycle.createStepResult({
		attemptKind: 'ordinary',
		attemptNumber,
		context: input.context,
		parentStepResultId: input.parentStepResultId,
		phase: 'step',
		sequenceNumber: input.sequenceNumber,
		stepDefinitionId: input.step.id,
		stepName: input.step.name,
		stepType: input.step.stepType,
	});
	const startedAt = Date.now();
	// The two rows overlap for one write. Reconciliation resolves that shape already: it resumes
	// the newest in-flight row and terminalizes the older ones.
	await deps.lifecycle.completeStep({
		completedAt: startedAt,
		errorMessage: superseded.dispatch.errorMessage,
		exitCode: superseded.dispatch.exitCode,
		outputSummary: superseded.dispatch.outputSummary,
		resultId: superseded.attempt.row.id,
		startedAt: superseded.attempt.startedAt,
		status: 'failed',
	});
	await deps.lifecycle.markStepRunning(row.id, startedAt);
	return { row, startedAt };
}

async function dispatchOnce(
	deps: StepRunnerDeps,
	input: AttemptsInput,
	row: PipelineStepResultRecord,
): Promise<StepDispatchResult> {
	try {
		return await deps.dispatcher.dispatch(
			input.step,
			input.config,
			input.context,
			row.id,
			async (runId) => deps.lifecycle.setStepRunId(row.id, runId),
		);
	} catch (err) {
		// A nested step's hook that crossed the boundary and threw still stops this wrapper.
		if (err instanceof HookBoundaryError) {
			return { boundaryFailed: true, errorMessage: err.message, ok: false };
		}
		return { errorMessage: stringifyError(err), ok: false };
	}
}

// A stopped step records what its run did (stoppedStepOutcome). The boundary is still checked: a
// dispatch that discarded uncommitted work and was then stopped must not end with no record of it.
async function stopAttempt(
	deps: StepRunnerDeps,
	input: AttemptsInput,
	attempt: Attempt,
	dispatch?: StepDispatchResult,
): Promise<AttemptsOutcome> {
	const boundaryError = input.baseline
		? await writeBoundaryError(input.context.projectDir, input.baseline)
		: null;
	await deps.lifecycle.completeStep({
		...stoppedStepOutcome(dispatch, boundaryError),
		completedAt: Date.now(),
		// A failure already known from the dispatch (exit 76) keeps its kind through the stop.
		...(boundaryError !== null || dispatch?.boundaryFailed === true
			? { failureKind: WRITE_BOUNDARY }
			: {}),
		resultId: attempt.row.id,
		startedAt: attempt.startedAt,
	});
	return { kind: 'stopped', result: { ok: false, stopped: true } };
}

// A known boundary failure is written to the in-flight row with its message as soon as it is
// known, so no restart before the terminal write, and no passing post-hook, can lose it.
async function recordKnown(
	deps: StepRunnerDeps,
	row: PipelineStepResultRecord,
	dispatch: StepDispatchResult,
): Promise<StepDispatchResult> {
	if (dispatch.boundaryFailed === true) {
		await deps.lifecycle.setStepFailureKind(row.id, WRITE_BOUNDARY, dispatch.errorMessage);
	}
	return dispatch;
}

// A guarded shell dispatch can't be re-attached after a restart, so its row is marked as owing its
// check for the whole dispatch. A managed run is marked only from its return (treeChecked), so a
// restart during a long run still re-attaches to it, and its own CLI guards the run meanwhile.
async function markShellDispatch(
	deps: StepRunnerDeps,
	input: AttemptsInput,
	row: PipelineStepResultRecord,
): Promise<void> {
	if (input.baseline && input.step.stepType === 'shell') {
		await deps.lifecycle.setStepFailureKind(row.id, BOUNDARY_PENDING);
	}
}

// The dispatch's tree check, with the row marked as owing it until its result is on record. It runs
// after the last attempt, whether or not it succeeded: a step that wrote outside .aidd/ and then
// failed leaves the same foreign files as one that succeeded.
async function treeChecked(
	deps: StepRunnerDeps,
	input: AttemptsInput,
	row: PipelineStepResultRecord,
	dispatch: StepDispatchResult,
): Promise<StepDispatchResult> {
	if (!input.baseline) return recordKnown(deps, row, dispatch);
	await deps.lifecycle.setStepFailureKind(row.id, BOUNDARY_PENDING);
	const boundaryError = await writeBoundaryError(input.context.projectDir, input.baseline);
	const checked = boundaryError === null ? dispatch : withBoundaryError(dispatch, boundaryError);
	if (checked.boundaryFailed === true) return recordKnown(deps, row, checked);
	await deps.lifecycle.setStepFailureKind(row.id, null);
	return checked;
}

// Null when the failed attempt is to be retried; otherwise the checked result to end on. A run that
// stopped for a person would stop in the same place again, and a boundary failure is never retried
// or remediated. So a guarded tree is checked before each retry: a dispatch that wrote outside
// .aidd/ and failed is not run again. The attempt stays in flight for the whole remediation, which
// can be a managed run lasting minutes, because reconciliation never looks at a row with a parent.
async function afterFailedAttempt(
	deps: StepRunnerDeps,
	input: AttemptsInput,
	attempt: Attempt,
	attemptNumber: number,
	dispatch: StepDispatchResult,
): Promise<null | StepDispatchResult> {
	const checked = await treeChecked(deps, input, attempt.row, dispatch);
	if (checked.needsPerson === true || checked.boundaryFailed === true) return checked;
	if (input.step.onFailure !== 'auto-fix') return null;
	const fixed = await autoFixed(deps, input, attempt, attemptNumber, dispatch);
	// In a held session a fix that held its own work ends it, as any held work does.
	const settled = await settleFailure(deps.lifecycle, input.context, dispatch);
	// An unfixed failure ends the attempts, left open for the caller to terminalize.
	return fixed && settled.needsPerson !== true
		? null
		: treeChecked(deps, input, attempt.row, settled);
}

// One attempt, plus the step's retries; an auto-fix step with no retry count gets one.
function attemptCount(step: RecipeStepDefinition): number {
	return (step.retryCount ?? (step.onFailure === 'auto-fix' ? 1 : 0)) + 1;
}

/**
 * Dispatch a step with its retries and auto-fix, leaving the last attempt's row in flight for the
 * caller to terminalize after the post-hook has been checked.
 * @param deps - The step runner's collaborators.
 * @param input - The step, its context and the first attempt's row.
 * @returns The stopped result, or the last attempt's row and its boundary-checked dispatch.
 */
export async function runAttempts(
	deps: StepRunnerDeps,
	input: AttemptsInput,
): Promise<AttemptsOutcome> {
	const attempts = attemptCount(input.step);
	let attempt: Attempt = { row: input.firstRow, startedAt: Date.now() };
	await deps.lifecycle.markStepRunning(attempt.row.id, attempt.startedAt);
	for (let attemptNumber = 1; ; attemptNumber += 1) {
		if (deps.stopFlags.has(input.context.sessionId)) return stopAttempt(deps, input, attempt);
		await markShellDispatch(deps, input, attempt.row);
		const dispatched = await dispatchOnce(deps, input, attempt.row);
		if (deps.stopFlags.has(input.context.sessionId)) {
			return stopAttempt(deps, input, attempt, dispatched);
		}
		const dispatch = await settleFailure(deps.lifecycle, input.context, dispatched, input.step);
		const ended =
			dispatch.ok || attemptNumber >= attempts
				? await treeChecked(deps, input, attempt.row, dispatch)
				: await afterFailedAttempt(deps, input, attempt, attemptNumber, dispatch);
		if (ended !== null) return { ...attempt, dispatch: ended, kind: 'ran' };
		attempt = await openRetry(deps, input, attemptNumber + 1, { attempt, dispatch });
	}
}

async function autoFixed(
	deps: StepRunnerDeps,
	input: AttemptsInput,
	attempt: Attempt,
	attemptNumber: number,
	dispatch: StepDispatchResult,
): Promise<boolean> {
	return deps.autoFix.run({
		attemptNumber,
		context: input.context,
		errorMessage: dispatch.errorMessage ?? 'Step failed',
		parentStepResultId: attempt.row.id,
		sequenceNumber: input.sequenceNumber,
		step: input.step,
	});
}
