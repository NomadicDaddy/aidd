import { isParkedStopReason } from 'aidd-shared/runs/outcome';

import { readLedgerTerminalEntries } from '../run/ledgerReconcile.ts';

/**
 * Whether a run failed because it stopped for a person. Another dispatch with nothing changed would
 * stop in the same place, so the step runner neither retries such a step nor launches its auto-fix.
 * Two failures count:
 *
 * - its directive reported `needsPerson: true`, which the CLI records as a failed run with stop
 *   reason `blocked_needs_user_input`;
 * - the consolidation guard found a violation: the run removed, broke or completed an open
 *   finding, and only a person can recover the record from the preserved start bytes. A retry
 *   would only repeat it. See consolidationGuardStopped for where that is read from;
 * - its work is parked for a person (a merge conflict, a refused landing, a metadata conflict or a
 *   hold), so a rerun from main would duplicate work that already waits in its kept worktree;
 * - it is held for review ('held' worktree merge status), whatever its stop reason: a held
 *   flailing run keeps 'flailing', and its commits still wait on the held branch.
 *
 * Only a run that did not complete counts. The CLI's older ask-the-user classification records the
 * same stop reason on a run that completed with exit 0, and that step stays ok as before.
 * @param run The terminal run row.
 * @param run.status Its terminal status.
 * @param run.stopReason Why the orchestrator stopped it.
 * @param run.worktreeMergeStatus How its worktree resolved, when it had one.
 * @param guardStopped Whether the consolidation guard recorded a violation for the run.
 * @returns True for a failed run stopped for a person.
 */
export function stoppedForPerson(
	run: { status: string; stopReason: null | string; worktreeMergeStatus?: null | string },
	guardStopped: boolean,
): boolean {
	if (run.worktreeMergeStatus === 'held') return true;
	if (run.status === 'completed') return false;
	return (
		run.stopReason === 'blocked_needs_user_input' ||
		isParkedStopReason(run.stopReason) ||
		guardStopped
	);
}

/**
 * Whether the consolidation guard recorded a violation for this run. It is read from the run's
 * own line in the project's run ledger, a structured field aidd writes after the agent has
 * stopped, and never from the summary text, which also carries the agent's words. Not exit 79
 * either: a run that also timed out or was interrupted keeps that code beside the finding. The
 * last line for a run id wins, so aidd's own line overrides anything appended before it. A
 * completed run is never read: its step is ok whatever the ledger holds.
 * @param run The terminal run row.
 * @param run.id Its run id.
 * @param run.projectPath The project whose ledger holds its line.
 * @param run.status Its terminal status.
 * @returns True when the guard recorded at least one violation.
 */
export async function consolidationGuardStopped(run: {
	id: string;
	projectPath?: null | string;
	status: string;
}): Promise<boolean> {
	if (run.status === 'completed' || !run.projectPath) return false;
	const entry = (await readLedgerTerminalEntries(run.projectPath)).get(run.id);
	return (entry?.consolidationGuardViolations ?? 0) > 0;
}
