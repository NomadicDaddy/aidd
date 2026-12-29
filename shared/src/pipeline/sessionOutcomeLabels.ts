import type { WebRunOutcome } from '../runs/execution-status.ts';

/** What a finished pipeline session came to. The stored status is a coarser fact beside it. */
export type SessionOutcomeKind =
	| 'completed_with_failures'
	| 'done'
	| 'failed'
	| 'no_work'
	| 'ready_for_review'
	| 'stopped'
	| 'waits_for_decision';

export interface SessionOutcome {
	kind: SessionOutcomeKind;
	/** The records its runs parked, whatever the kind. */
	parkedRecords: string[];
	/** One sentence that names what the outcome is about. */
	reason: string;
}

/** The outcomes that need words of their own. A failed or stopped session keeps its status's. */
export const sessionOutcomePresentation: Readonly<
	Record<
		Exclude<SessionOutcomeKind, 'completed_with_failures' | 'failed' | 'stopped'>,
		WebRunOutcome
	>
> = {
	done: { label: 'Done', title: 'The session finished its work.', tone: 'emerald' },
	no_work: {
		label: 'Nothing to build',
		title: 'The session found no work it could start.',
		tone: 'neutral',
	},
	ready_for_review: {
		label: 'Ready for your look',
		title: 'The session holds its work on a branch until someone reviews and lands it.',
		tone: 'amber',
	},
	waits_for_decision: {
		label: 'Waits for a decision',
		title: 'The session stopped at something only a person can decide.',
		tone: 'amber',
	},
};
