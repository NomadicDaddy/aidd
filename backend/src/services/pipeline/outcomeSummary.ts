import { decidingSteps, summarizeFailedSteps } from 'aidd-shared/pipeline/decidingSteps';

import type { PipelineSessionStatus, PipelineStepResultRecord } from '../../types.ts';

// A top-level step that finished successfully, recorded so a consumer reading the
// session report can see what the session actually produced even when a later step
// failed. runId (when present) links to the managed run whose output survived.
export interface ProducedArtifact {
	runId: null | string;
	stepName: string;
	stepType: string;
}

export interface StepOutcomeSummary {
	// Names of the top-level steps that failed, in display order.
	failedStepNames: string[];
	// Top-level steps that completed successfully.
	producedArtifacts: ProducedArtifact[];
	status: TerminalOutcomeStatus;
}

// The statuses a finished, non-stopped session resolves to from its step results.
type TerminalOutcomeStatus = Extract<
	PipelineSessionStatus,
	'completed_with_failures' | 'completed' | 'failed'
>;

// Derives the terminal session status from the attempts that decided its top-level steps
// (aidd-shared/pipeline/decidingSteps). A session with at least one completed step AND at least one
// failed step reads as 'completed_with_failures', distinguishing partial success (e.g. 7-of-10 steps
// produced value before a late failure) from a step-1 crash.
// `baseOk` is the executor's own ok flag, used only to disambiguate the no-failures case (a clean
// run vs a run that stopped for another reason without a failed top-level step).
export function summarizeSessionOutcome(
	baseOk: boolean,
	stepResults: PipelineStepResultRecord[],
): StepOutcomeSummary {
	const topLevel = decidingSteps(stepResults);
	const failedStepNames = topLevel
		.filter((step) => step.status === 'failed')
		.map((step) => step.stepName);
	const completed = topLevel.filter((step) => step.status === 'completed');
	const producedArtifacts: ProducedArtifact[] = completed.map((step) => ({
		runId: step.runId,
		stepName: step.stepName,
		stepType: step.stepType,
	}));
	let status: TerminalOutcomeStatus;
	if (failedStepNames.length === 0) {
		status = baseOk ? 'completed' : 'failed';
	} else if (completed.length > 0) {
		status = 'completed_with_failures';
	} else {
		status = 'failed';
	}
	return { failedStepNames, producedArtifacts, status };
}

// Terminal status + session-level errorMessage for a non-stopped session, derived from its
// persisted step results. A partial success resolves to 'completed_with_failures' with a
// failed-step summary; every other case keeps the executor's own ok flag and error message.
export function resolveSessionTerminal(
	baseOk: boolean,
	baseErrorMessage: string | undefined,
	stepResults: PipelineStepResultRecord[],
): { errorMessage: string | undefined; status: TerminalOutcomeStatus } {
	const outcome = summarizeSessionOutcome(baseOk, stepResults);
	const errorMessage =
		outcome.status === 'completed_with_failures'
			? summarizeFailedSteps(outcome.failedStepNames)
			: baseErrorMessage;
	return { errorMessage, status: outcome.status };
}
