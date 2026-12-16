import type { WebDatabase } from '../../db/client.ts';
import type { pipelineStepResults } from '../../db/schema.ts';
import type { ResumeLeafStep, ResumeResolution } from './types.ts';

import { WRITE_BOUNDARY } from './stepBoundary.ts';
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

// A hook of the in-flight step that was itself still running when the web app stopped. Hooks
// parent to the step's first attempt row, so every attempt row of the step is looked under.
function owedHook(row: StepRow, stepRows: readonly StepRow[]): StepRow | undefined {
	const attemptIds = new Set(
		stepRows
			.filter(
				(candidate) =>
					candidate.phase === 'step' &&
					candidate.parentStepResultId === row.parentStepResultId &&
					candidate.sequenceNumber === row.sequenceNumber,
			)
			.map((candidate) => candidate.id),
	);
	return stepRows.find(
		(candidate) =>
			candidate.phase !== 'step' &&
			inFlight(candidate) &&
			attemptIds.has(candidate.parentStepResultId ?? ''),
	);
}

/**
 * In a metadata-only session, an in-flight step whose hook was still running when the web app
 * stopped never had that hook checked against the .aidd/ boundary. It is failed as a boundary
 * failure, with its stranded rows terminalized, instead of being resumed or re-attached.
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
	const hook = owedHook(row, stepRows);
	if (!hook) return undefined;
	await terminalizeStrandedDescendants(db, row.id, stepRows);
	if (hook.parentStepResultId !== null && hook.parentStepResultId !== row.id) {
		await terminalizeStrandedDescendants(db, hook.parentStepResultId, stepRows);
	}
	return {
		action: 'fail',
		failReason: `The web app stopped during this step's ${hook.phase}, so its .aidd/ write-boundary check never ran; the worktree is unverified.`,
		failureKind: WRITE_BOUNDARY,
		resultId: row.id,
		runId: row.runId,
		sequenceNumber: row.sequenceNumber,
		startedAt: row.startedAt,
		stepIndex: row.sequenceNumber - 1,
		stepType: row.stepType,
	};
}
