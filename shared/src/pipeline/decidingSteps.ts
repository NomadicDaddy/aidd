/** The fields of a persisted step row that a session's outcome is worked out from. */
export interface OutcomeStep {
	attemptKind: null | string;
	depth: number;
	displayOrder: number;
	errorMessage: null | string;
	parentStepResultId: null | string;
	phase: string;
	runId: null | string;
	sequenceNumber: number;
	status: string;
	stepDefinitionId: null | string;
	stepName: string;
	stepType: string;
}

// Collapses the attempts at one logical step to the attempt that decided it. Every attempt is
// persisted now, so a step that failed and was retried into a success leaves a 'failed' row behind;
// counting rows would report a partial failure for a step the recipe recovered from. Rows that
// share a parent, sequence number, step definition and name are attempts at the same step, and the
// last of them in display order is its outcome — exactly the single row the retry loop used to
// overwrite in place.
function decidingAttempts<T extends OutcomeStep>(topLevel: T[]): T[] {
	const byStep = new Map<string, T>();
	for (const step of [...topLevel].sort(
		(left, right) => left.displayOrder - right.displayOrder,
	)) {
		byStep.set(
			JSON.stringify([
				step.parentStepResultId,
				step.sequenceNumber,
				step.stepDefinitionId,
				step.stepName,
			]),
			step,
		);
	}
	return [...byStep.values()];
}

/**
 * The attempt that decided each top-level step of a session. Only top-level steps (depth 0, phase
 * 'step') count toward the recipe's own outcome: hooks and nested recipe-ref children are
 * represented by their parent step. An auto-fix run is a remediation attempt inside one step, not
 * a step of the recipe: counting it let a completed auto-fix make a step that still failed read
 * as partial success, and a failed one mar a step its retry recovered.
 * @param steps Every persisted step row of the session.
 * @returns One row per top-level step, in display order.
 */
export function decidingSteps<T extends OutcomeStep>(steps: readonly T[]): T[] {
	return decidingAttempts(
		steps.filter(
			(step) => step.depth === 0 && step.phase === 'step' && step.attemptKind !== 'auto-fix',
		),
	);
}

/**
 * Names the failed steps of a partly successful session, so it reads as partial rather than as a
 * bare failure.
 * @param failedStepNames The failed steps, in display order.
 * @returns The text the session's error and its outcome both start with.
 */
export function summarizeFailedSteps(failedStepNames: string[]): string {
	const noun = failedStepNames.length === 1 ? 'step' : 'steps';
	return `${failedStepNames.length} ${noun} failed after earlier steps succeeded: ${failedStepNames.join(', ')}`;
}
