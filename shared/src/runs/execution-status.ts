// The execution-status vocabulary: one display word and semantic tone per run, session, step and
// occurrence status, shared by every surface that badges one. Split from outcome.ts, which
// classifies runs into these, so each file stays under the line limit.

export type WebRunOutcomeStatus =
	'completed' | 'failed' | 'killed' | 'queued' | 'running' | 'stopped' | 'waiting_approval';

/**
 * `stopped_with_failures` is display-only: a session stored `stopped` in which a step failed on its
 * own (not because the stop ended it) reads that way. It is never persisted, filtered or counted.
 */
export type ExecutionStatus =
	| 'completed_with_failures'
	| 'queued'
	| 'skipped'
	| 'stopped_with_failures'
	| 'stopping'
	| WebRunOutcomeStatus;

export type WebRunOutcomeTone = 'amber' | 'emerald' | 'neutral' | 'red' | 'teal';

export interface WebRunOutcome {
	label: string;
	title: string;
	tone: WebRunOutcomeTone;
}

export const executionStatusPresentation: Readonly<Record<ExecutionStatus, WebRunOutcome>> = {
	completed: { label: 'Completed', title: 'Run completed successfully.', tone: 'emerald' },
	completed_with_failures: {
		label: 'Completed with failures',
		title: 'Execution completed, but one or more steps failed.',
		tone: 'amber',
	},
	failed: { label: 'Failed', title: 'Run ended in failure.', tone: 'red' },
	killed: { label: 'Killed', title: 'Run was killed.', tone: 'neutral' },
	queued: { label: 'Queued', title: 'Execution is waiting to start.', tone: 'teal' },
	running: { label: 'Running', title: 'Run is in progress.', tone: 'teal' },
	skipped: { label: 'Skipped', title: 'Execution was skipped.', tone: 'amber' },
	stopped: { label: 'Stopped', title: 'Run was stopped on request.', tone: 'neutral' },
	// Not 'Completed with failures': the session did not complete, it was stopped (Alice #55715).
	stopped_with_failures: {
		label: 'Stopped with failures',
		title: 'Stopped on request after one or more steps failed on their own.',
		tone: 'amber',
	},
	stopping: {
		label: 'Stopping',
		title: 'Stop was requested; the active run ends at its next iteration boundary.',
		tone: 'teal',
	},
	waiting_approval: {
		label: 'Awaiting approval',
		title: 'Work is parked for a human decision.',
		tone: 'amber',
	},
};
