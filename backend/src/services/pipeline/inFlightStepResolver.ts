import type { RecipeStepDefinition, WebRunStatus } from '../../types.ts';
import type { RunWaiter } from './runWaiter.ts';
import type { SessionLifecycle } from './sessionLifecycle.ts';

import { runFailureNarrative, stringifyError } from './helpers.ts';
import { noWorkSummary } from './noWork.ts';
import { managedRunCrossedBoundary, WRITE_BOUNDARY } from './stepBoundary.ts';
import { type ResumeLeafStep, type StepExecutionResult, stepStatusForRun } from './types.ts';

// A step that cannot be resumed is failed. One whose boundary check was owed when the web app
// stopped carries the boundary marker, and no onFailure policy continues past it.
async function failInFlight(
	lifecycle: SessionLifecycle,
	step: RecipeStepDefinition,
	inFlightStep: ResumeLeafStep,
	startedAt: number,
): Promise<StepExecutionResult> {
	const errorMessage = inFlightStep.failReason ?? 'Step did not survive web restart.';
	const boundaryFailed = inFlightStep.failureKind === WRITE_BOUNDARY;
	await lifecycle.completeStep({
		completedAt: Date.now(),
		errorMessage,
		...(boundaryFailed ? { failureKind: WRITE_BOUNDARY } : {}),
		resultId: inFlightStep.resultId,
		startedAt,
		status: 'failed',
	});
	if (boundaryFailed) return { boundaryFailed: true, errorMessage, ok: false, stopped: false };
	return { errorMessage, ok: (step.onFailure ?? 'stop') === 'continue', stopped: false };
}

// Re-attach to a detached managed run if the runId is still resolvable, or terminalize
// the in-flight step row as failed and propagate onFailure semantics. The existing step
// row's id is reused so the resume preserves history rather than appending duplicates.
export async function resolveInFlightStep(
	deps: { lifecycle: SessionLifecycle; runWaiter: RunWaiter },
	step: RecipeStepDefinition,
	inFlightStep: ResumeLeafStep,
	sessionId: string,
): Promise<StepExecutionResult> {
	const { lifecycle, runWaiter } = deps;
	const startedAt = inFlightStep.startedAt ?? Date.now();
	if (inFlightStep.action === 'fail')
		return failInFlight(lifecycle, step, inFlightStep, startedAt);
	if (inFlightStep.runId === null) {
		const errorMessage = 'Managed step had no run id to re-attach to.';
		await lifecycle.completeStep({
			completedAt: Date.now(),
			errorMessage,
			resultId: inFlightStep.resultId,
			startedAt,
			status: 'failed',
		});
		return {
			errorMessage,
			ok: (step.onFailure ?? 'stop') === 'continue',
			stopped: false,
		};
	}
	try {
		// RunWaiter polls runs.status until terminal; managed runs detach via launchRun
		// + the cli heartbeat so the run stays alive across web restarts and we just
		// wait for its existing terminal-state update to land in the DB.
		const run = await runWaiter.waitForRun(inFlightStep.runId, sessionId);
		const ok = run.status === 'completed';
		const status = stepStatusForRun(run.status as WebRunStatus);
		const noWork = noWorkSummary(run);
		const outputSummary = noWork ?? (await runWaiter.outputForRun(inFlightStep.runId));
		const failureNarrative = ok ? undefined : runFailureNarrative(run);
		// The run's own CLI stopping at its write allowlist is a boundary failure, live or resumed.
		const boundaryFailed = managedRunCrossedBoundary(run);
		await lifecycle.completeStep({
			completedAt: run.completedAt ?? Date.now(),
			errorMessage: failureNarrative,
			exitCode: run.exitCode ?? undefined,
			...(boundaryFailed ? { failureKind: WRITE_BOUNDARY } : {}),
			outputSummary,
			resultId: inFlightStep.resultId,
			startedAt,
			status,
		});
		if (status === 'stopped') return { ok: false, stopped: true };
		if (boundaryFailed) {
			return {
				boundaryFailed: true,
				errorMessage: failureNarrative,
				ok: false,
				stopped: false,
			};
		}
		return {
			errorMessage: failureNarrative,
			...(noWork === undefined ? {} : { noWork: true }),
			ok: ok || (step.onFailure ?? 'stop') === 'continue',
			stopped: false,
		};
	} catch (err) {
		const errorMessage = stringifyError(err);
		await lifecycle.completeStep({
			completedAt: Date.now(),
			errorMessage,
			resultId: inFlightStep.resultId,
			startedAt,
			status: 'failed',
		});
		return {
			errorMessage,
			ok: (step.onFailure ?? 'stop') === 'continue',
			stopped: false,
		};
	}
}
