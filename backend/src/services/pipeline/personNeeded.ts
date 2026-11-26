/**
 * Whether a run failed because it stopped for a person: its directive reported
 * `needsPerson: true`, which the CLI records as a failed run with stop reason
 * `blocked_needs_user_input`. Another dispatch with nothing changed would stop in the same place,
 * so the step runner neither retries such a step nor launches its auto-fix.
 *
 * Only a run that did not complete counts. The CLI's older ask-the-user classification records the
 * same stop reason on a run that completed with exit 0, and that step stays ok as before.
 * @param run The terminal run row.
 * @param run.status Its terminal status.
 * @param run.stopReason Why the orchestrator stopped it.
 * @returns True for a failed run stopped for a person.
 */
export function stoppedForPerson(run: { status: string; stopReason: null | string }): boolean {
	return run.status !== 'completed' && run.stopReason === 'blocked_needs_user_input';
}
