import { hasConsolidationGuardMarker } from 'aidd-shared/runs/consolidation-guard-marker';

/**
 * Whether a run failed because it stopped for a person. Another dispatch with nothing changed would
 * stop in the same place, so the step runner neither retries such a step nor launches its auto-fix.
 * Two failures count:
 *
 * - its directive reported `needsPerson: true`, which the CLI records as a failed run with stop
 *   reason `blocked_needs_user_input`;
 * - the consolidation guard found a violation: the run removed, broke or completed an open
 *   finding, and only a person can recover the record from the preserved start bytes. A retry
 *   would only repeat it. The guard's summary marker decides this, not exit 79, because a run that
 *   also timed out or was interrupted keeps that code beside the finding.
 *
 * Only a run that did not complete counts. The CLI's older ask-the-user classification records the
 * same stop reason on a run that completed with exit 0, and that step stays ok as before.
 * @param run The terminal run row.
 * @param run.status Its terminal status.
 * @param run.stopReason Why the orchestrator stopped it.
 * @param run.summary Its run summary, where the consolidation guard names its finding.
 * @returns True for a failed run stopped for a person.
 */
export function stoppedForPerson(run: {
	status: string;
	stopReason: null | string;
	summary?: null | string;
}): boolean {
	if (run.status === 'completed') return false;
	return (
		run.stopReason === 'blocked_needs_user_input' || hasConsolidationGuardMarker(run.summary)
	);
}
