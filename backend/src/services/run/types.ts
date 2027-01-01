import type { CliActiveRunSource } from 'aidd-shared/metadata/active-runs';

import type { WebRunStatus } from '../../types.ts';

import { HttpError } from '../errors.ts';

export class RunControlError extends HttpError {
	constructor(message: string, status = 400) {
		super(message, status);
		this.name = 'RunControlError';
	}
}

export const TERMINAL_STATUSES: ReadonlySet<WebRunStatus> = new Set([
	'completed',
	'failed',
	'killed',
	'stopped',
	'waiting_approval',
]);

// Statuses a run can hold while detached child processes are still expected to be alive.
// At startup any row still in one of these states is reconciled against the on-disk
// heartbeat file: fresh records resume, missing/stale records are force-failed.
export const NON_TERMINAL_RUN_STATUSES: readonly WebRunStatus[] = ['running'];

// Rows that have been accepted but are not yet terminal: queued waits for a ceiling slot,
// running has a child (or is about to spawn one). Boot/orphan sweeps must not treat queued
// as a live process; waiters and the Runs page must treat both as in-flight.
export const IN_FLIGHT_RUN_STATUSES: readonly WebRunStatus[] = ['queued', 'running'];

export const ADMISSION_INTERVAL_MS = 30_000;

// Exit-code sentinel recorded for runs force-failed by startup reconciliation or stale
// heartbeat detection — a single sentinel for "the supervising path believes the process
// died unexpectedly."
export const RECONCILED_EXIT_CODE = -1;

// How a run is booked that wrote heartbeats and whose file and process are both gone. The watcher,
// the orphan sweep and startup reconciliation can each find it first, so all three use this.
export const REMOVED_HEARTBEAT = {
	errorMessage: 'Heartbeat file removed while run still active; reconciled to failed.',
	stopReason: 'heartbeat_removed',
} as const;

// Stop's note on a running row whose live pid couldn't be confirmed as the run. It only means
// something while the row is running: every terminal transition clears it, so a finished row never
// tells the operator to Kill it (Roger #46522).
export const UNCONFIRMED_PID_NOTE_PREFIX = 'Stop requested, but pid ';

/**
 * The note Stop leaves for an unconfirmed live pid.
 * @param pid - The live pid that couldn't be confirmed.
 * @returns The row message.
 */
export function unconfirmedPidNote(pid: number): string {
	return (
		`${UNCONFIRMED_PID_NOTE_PREFIX}${String(pid)} could not be confirmed as this run, so it was not ` +
		'signaled. If the run does not stop, use Kill to retire the row.'
	);
}

/**
 * Kill's refusal when a run's process is still there afterwards. The run stays listed as running,
 * because it is, and its stop request is left for it to read. No pid is named: Kill also refuses
 * when the recorded one belongs to another process, which nobody should be told to end.
 * @returns The 409 to throw.
 */
export function killRefusedError(): RunControlError {
	return new RunControlError(
		'aidd could not end this run, so it is still running. It has been asked to stop and will ' +
			'stop after its current iteration. To end it sooner, end it from an administrator window.',
		409,
	);
}

/**
 * A terminal row's error message: Stop's unconfirmed-pid note is dropped, anything else is kept.
 * @param errorMessage - The row's current message.
 * @returns The message the terminal row keeps.
 */
export function withoutUnconfirmedPidNote(errorMessage: null | string): null | string {
	return errorMessage?.startsWith(UNCONFIRMED_PID_NOTE_PREFIX) === true ? null : errorMessage;
}

/**
 * Why a run ended that reported its own end: what the web set comes before the backend's reason.
 * @param rowMessage - The row's current message, or null without a row.
 * @param record - The run's last record.
 * @param record.errorMessage - The backend's reason. A record of an older CLI has none.
 * @returns The reason for the row and for the open page.
 */
export function endedRunError(
	rowMessage: null | string,
	record: { errorMessage?: null | string },
): null | string {
	return withoutUnconfirmedPidNote(rowMessage) ?? record.errorMessage ?? null;
}

// Run sources whose lifecycle is mirrored into invocation telemetry. Direct-CLI runs never
// recorded a telemetry start, so their completion must not be force-closed against a row that
// does not exist. Shared by the heartbeat terminal paths and the in-session orphan sweep.
export const TELEMETRY_RUN_SOURCES: ReadonlySet<CliActiveRunSource> = new Set([
	'director',
	'scheduled',
	'web',
]);

export const DIRECTOR_PROJECT_NAME = 'Director';

export function canonicalRunProjectName(projectName: string, mode: string, source: string): string {
	return mode === 'director' && source === 'director' ? DIRECTOR_PROJECT_NAME : projectName;
}

export const RECENT_RUN_LOOKBACK_MS = 86_400_000;
export const INGEST_INTERVAL_MS = 30_000;

// Cadence of the in-session orphan sweep that force-fails runs whose process died before
// writing a heartbeat file (sweepOrphanedRuns). Matches the ingest cadence — both are
// best-effort background reconciliations with no latency-sensitive consumer.
export const ORPHAN_RUN_SWEEP_INTERVAL_MS = 30_000;
