import { scrubSecrets } from 'aidd-shared/lib/secretScrubber';

import type {
	PipelineExecutionIdentity,
	PipelineSessionRecord,
	PipelineSessionStatus,
	PipelineStepPhase,
	PipelineStepResultRecord,
	PipelineStepStatus,
} from '../../types.ts';
import type { PipelineSessionRow, PipelineStepResultRow } from './types.ts';

// An error the panel threw itself is stored as it was thrown, and older rows can hold one, so a
// secret is hidden where the row is read.
const shownError = (message: null | string): null | string =>
	message === null ? null : scrubSecrets(message);

function sessionLaunchIdentities(row: PipelineSessionRow): PipelineExecutionIdentity[] {
	const identity: PipelineExecutionIdentity = {
		backend: row.launchBackend,
		model: row.launchModel,
		provider: null,
		reasoningEffort: row.launchReasoningEffort,
	};
	return Object.values(identity).some((value) => value !== null) ? [identity] : [];
}

interface SessionCounts {
	completed: number;
	ownFailures: number;
	skipped: number;
}

/**
 * A session's counts, read by id from the progress indexes and the own-failure counts.
 * @param progress The top-level step progress indexes.
 * @param progress.completedBySessionId Completed top-level steps by session id.
 * @param progress.skippedBySessionId Skipped top-level steps by session id.
 * @param ownFailures Steps that failed on their own, by session id.
 * @param id The session id.
 * @returns The counts the session record carries.
 */
export function sessionCounts(
	progress: {
		completedBySessionId: Map<string, number>;
		skippedBySessionId: Map<string, number>;
	},
	ownFailures: Map<string, number>,
	id: string,
): SessionCounts {
	return {
		completed: progress.completedBySessionId.get(id) ?? 0,
		ownFailures: ownFailures.get(id) ?? 0,
		skipped: progress.skippedBySessionId.get(id) ?? 0,
	};
}

export function toSessionRecord(
	row: PipelineSessionRow,
	progress: SessionCounts,
	found: Pick<
		PipelineSessionRecord,
		'activeTopLevelStep' | 'executionIdentities' | 'heldTask' | 'outcome' | 'parkedWorkRuns'
	>,
): PipelineSessionRecord {
	const { activeTopLevelStep, executionIdentities, heldTask, outcome, parkedWorkRuns } = found;
	return {
		activeTopLevelStep,
		completedAt: row.completedAt,
		completedTopLevelSteps: progress.completed,
		durationMs: row.durationMs,
		errorMessage: shownError(row.errorMessage),
		executionIdentities:
			executionIdentities.length > 0 ? executionIdentities : sessionLaunchIdentities(row),
		heldTask,
		id: row.id,
		outcome,
		ownStepFailures: progress.ownFailures,
		parametersJson: row.parametersJson,
		parkedWorkRuns,
		projectName: row.projectName,
		projectPath: row.projectPath,
		recipeId: row.recipeId,
		recipeName: row.recipeName,
		recipeSha256: row.recipeSha256,
		scheduledTaskExecutionId: row.scheduledTaskExecutionId,
		skippedTopLevelSteps: progress.skipped,
		startedAt: row.startedAt,
		status: row.status as PipelineSessionStatus,
		stopRequestedAt: row.stopRequestedAt,
		totalSteps: row.totalSteps,
	};
}

export function toStepResultRecord(
	row: PipelineStepResultRow,
	executionIdentity: null | PipelineExecutionIdentity = null,
): PipelineStepResultRecord {
	return {
		// Read straight through, never inferred: a row with no persisted attempt identity reaches
		// the report as null so the client can tell "written before 0003" from "attempt 1".
		attemptKind: (row.attemptKind ?? null) as PipelineStepResultRecord['attemptKind'],
		attemptNumber: row.attemptNumber ?? null,
		completedAt: row.completedAt,
		depth: row.depth,
		displayOrder: row.displayOrder,
		durationMs: row.durationMs,
		errorMessage: shownError(row.errorMessage),
		executionIdentity,
		exitCode: row.exitCode,
		id: row.id,
		outputSummary: row.outputSummary,
		parentStepResultId: row.parentStepResultId,
		phase: row.phase as PipelineStepPhase,
		runId: row.runId,
		sequenceNumber: row.sequenceNumber,
		sessionId: row.sessionId,
		startedAt: row.startedAt,
		status: row.status as PipelineStepStatus,
		stepDefinitionId: row.stepDefinitionId,
		stepName: row.stepName,
		stepType: row.stepType as PipelineStepResultRecord['stepType'],
	};
}
