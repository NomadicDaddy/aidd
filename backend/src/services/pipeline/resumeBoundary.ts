import type { WebDatabase } from '../../db/client.ts';
import type { pipelineStepResults } from '../../db/schema.ts';
import type { ResumeLeafStep, ResumeResolution } from './types.ts';

import { BOUNDARY_PENDING, WRITE_BOUNDARY } from './stepBoundary.ts';
import { terminalizeStrandedDescendants } from './stepRowSweeps.ts';

type StepRow = typeof pipelineStepResults.$inferSelect;

function inFlight(row: StepRow): boolean {
	return row.status === 'running' || row.status === 'queued';
}

/**
 * The write-boundary failure the session's last terminal top-level step ended with, when the web
 * app stopped after that row was written and before the session itself was terminal. Resume ends
 * the session on it rather than starting the next step.
 * @param stepRows - The session's step rows in descending displayOrder.
 * @returns The failure to end on, or undefined.
 */
export function lastTopLevelBoundaryFailure(
	stepRows: readonly StepRow[],
): ResumeResolution['boundaryFailure'] {
	const last = stepRows.find(
		(row) => row.parentStepResultId === null && row.phase === 'step' && !inFlight(row),
	);
	if (last?.failureKind !== WRITE_BOUNDARY) return undefined;
	return last.errorMessage === null ? {} : { errorMessage: last.errorMessage };
}

// Every attempt row of the step: hooks parent to its first attempt row, while the marker sits on
// the attempt in flight.
function attemptRowIds(row: StepRow, stepRows: readonly StepRow[]): string[] {
	return stepRows
		.filter(
			(candidate) =>
				candidate.phase === 'step' &&
				candidate.parentStepResultId === row.parentStepResultId &&
				candidate.sequenceNumber === row.sequenceNumber,
		)
		.map((candidate) => candidate.id);
}

/**
 * An in-flight step still marked 'boundary-pending' stopped while a hook's .aidd/ boundary check was
 * owed: during the hook, or after its row finished and before its check. It is failed as a boundary
 * failure instead of being resumed or re-attached. Its stranded rows are terminalized first; the
 * marker on the step row itself stays until that row's failure is written, so a second restart in
 * between still finds it.
 * @param db - The web database.
 * @param row - The in-flight step row.
 * @param stepRows - The session's step rows.
 * @returns The failing resume frame, or undefined when no hook check is owed.
 */
export async function owedHookCheck(
	db: WebDatabase,
	row: StepRow,
	stepRows: readonly StepRow[],
): Promise<ResumeLeafStep | undefined> {
	if (row.failureKind !== BOUNDARY_PENDING) return undefined;
	for (const id of attemptRowIds(row, stepRows)) {
		await terminalizeStrandedDescendants(db, id, stepRows);
	}
	return {
		action: 'fail',
		failReason:
			'The web app stopped while a hook of this step was owed its .aidd/ write-boundary check, so the check never completed; the worktree is unverified.',
		failureKind: WRITE_BOUNDARY,
		resultId: row.id,
		runId: row.runId,
		sequenceNumber: row.sequenceNumber,
		startedAt: row.startedAt,
		stepIndex: row.sequenceNumber - 1,
		stepType: row.stepType,
	};
}
