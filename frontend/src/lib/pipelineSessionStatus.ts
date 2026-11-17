import { stepFailedOnlyByStop } from 'aidd-shared/pipeline/stepStop';
import { executionStatusPresentation } from 'aidd-shared/runs/outcome';

import type {
	PipelineSessionRecord,
	PipelineSessionStatus,
	PipelineStepResultRecord,
	PipelineStepStatus,
} from '../api/types.ts';
import type { Tone } from './tones.ts';

/**
 * The shared status→tone map for sessions, their steps, and scheduled occurrences.
 *
 * Three copies of this mapping existed (here, `sessionTone` on the report page and `stepTone` in
 * StepOutput), and the report page's copy also returned the raw status string as its label — so the
 * same session read "completed" on the report and "Completed" in the Runs table.
 */
export function sessionStatusTone(status: PipelineStepStatus | SessionDisplayStatus): Tone {
	return executionStatusPresentation[status].tone;
}

export function sessionStatusLabel(status: SessionDisplayStatus): string {
	return executionStatusPresentation[status].label;
}

/** A session's status as its badge shows it: the stored status, or 'stopped_with_failures'. */
export type SessionDisplayStatus = 'stopped_with_failures' | PipelineSessionStatus;

/**
 * A stopped session in which a step failed on its own reads "Stopped with failures" (amber). Plain
 * "Stopped" over a red step said nothing had gone wrong; "Completed with failures" would claim a
 * completion that never happened. Display only: the stored status, filters and counts stay
 * `stopped`.
 */
export function sessionDisplayStatus(
	session: Pick<PipelineSessionRecord, 'ownStepFailures' | 'status'>,
): SessionDisplayStatus {
	return session.status === 'stopped' && session.ownStepFailures > 0
		? 'stopped_with_failures'
		: session.status;
}

/**
 * What a step's status badge shows. A step still in flight in a stopping session reads 'stopping':
 * its run was asked to stop and ends at its iteration boundary, after which the step records what
 * the run actually did. A step stored `failed` only because its session's stop ended it (rows
 * written before the backend recorded those as stopped) reads 'stopped'.
 */
export type StepBadgeStatus = 'stopping' | PipelineStepStatus;

type StepOutcomeFields = Pick<PipelineStepResultRecord, 'errorMessage' | 'status'>;

export function stepBadgeStatus(
	step: StepOutcomeFields,
	sessionStatus: PipelineSessionStatus,
): StepBadgeStatus {
	const inFlight = step.status === 'queued' || step.status === 'running';
	if (inFlight && sessionStatus === 'stopping') return 'stopping';
	return stepFailedOnlyByStop(step, sessionStatus) ? 'stopped' : step.status;
}

/** The failure reason a step row shows: none when the stop alone ended it. */
export function stepFailureReason(
	step: StepOutcomeFields,
	sessionStatus: PipelineSessionStatus,
): null | string {
	return stepFailedOnlyByStop(step, sessionStatus) ? null : step.errorMessage;
}

export function stepStatusLabel(status: StepBadgeStatus): string {
	return executionStatusPresentation[status].label;
}

export function isSessionActive(status: PipelineSessionStatus): boolean {
	return status === 'queued' || status === 'running' || status === 'stopping';
}

/** The toast after a Stop: a session whose run is still working answers 'stopping', not stopped. */
export function sessionStopOutcomeMessage(status: PipelineSessionStatus): string {
	return status === 'stopping'
		? 'Stop requested: the session ends when its run reaches its iteration boundary'
		: 'Session stopped';
}

export function sessionStopUnavailableReason(status: PipelineSessionStatus): null | string {
	if (status === 'completed') return 'Stop unavailable: session completed';
	if (status === 'failed') return 'Stop unavailable: session failed';
	if (status === 'stopped') return 'Stop unavailable: session already stopped';
	if (status === 'completed_with_failures')
		return 'Stop unavailable: session completed with failures';
	return null;
}
