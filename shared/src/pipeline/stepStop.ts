/**
 * When a pipeline step's failure was only its session's stop.
 *
 * Session Stop records what each step's run did, and a run the stop killed used to leave its step
 * `failed` with the generic narrative below. A stopped session then read neutral Stopped above a red
 * Failed step, 'Run finished with status killed': one event named three ways in two tones. The
 * backend now records such a step as `stopped`. Rows written before that, and rows from the older
 * stop path that wrote the second narrative, are recognised here by their exact text, so the
 * Runs page and the session report present them as the stops they were without rewriting
 * stored data.
 */

/** The narrative a run leaves when it ended with no error or summary of its own. */
export function genericRunNarrative(status: string): string {
	return `Run finished with status ${status}`;
}

/** The narrative a run killed by its session's stop leaves on its step. */
export const killedRunNarrative = genericRunNarrative('killed');

// Written by Session Stop before a0457392, when the stop gave up waiting on the step's run.
const stoppedWhileWaitingNarrative =
	/^Pipeline session was stopped while waiting for run \S+ to finish\.$/u;

/** Whether a step's error says only that its session's stop ended it. */
export function isStopNarrative(errorMessage: null | string): boolean {
	if (errorMessage === null) return false;
	return errorMessage === killedRunNarrative || stoppedWhileWaitingNarrative.test(errorMessage);
}

/**
 * Whether a failed step in a stopped session failed only because the stop ended it. A step that
 * failed for a reason of its own (a provider error, a boundary violation) is not one of these.
 */
export function stepFailedOnlyByStop(
	step: { errorMessage: null | string; status: string },
	sessionStatus: string,
): boolean {
	return (
		sessionStatus === 'stopped' &&
		step.status === 'failed' &&
		isStopNarrative(step.errorMessage)
	);
}

/**
 * Failed steps that failed on their own: every failed step except the stop-caused ones. It counts
 * every attempt at any depth, on purpose. summarizeSessionOutcome counts only deciding attempts,
 * but a stopped session never reaches that outcome, so a nested failure (a recipe-ref child's
 * boundary or allowlist violation) is the only place its failure shows. On the live panel 6 of
 * 42 stopped sessions read amber, 5 of them only through such nested failures (Morticia #55727).
 */
export function countOwnStepFailures(
	steps: readonly { errorMessage: null | string; status: string }[],
	sessionStatus: string,
): number {
	return steps.filter(
		(step) => step.status === 'failed' && !stepFailedOnlyByStop(step, sessionStatus),
	).length;
}
