import type { WebRunOutcome } from './outcome.ts';

/** The stop reasons of a run whose merge-back parked (exit 77), with how each is shown. Its work
 * waits for a person in a preserved worktree, so it isn't a failure. */
const parkedOutcomes: ReadonlyMap<string, WebRunOutcome> = new Map([
	[
		'held_for_review',
		{
			label: 'Held for review',
			title: 'The run kept its commits on a branch for review instead of merging them.',
			tone: 'amber',
		},
	],
	[
		'merge_conflict_parked',
		{
			label: 'Awaiting merge',
			title: 'Work landed in an isolated worktree but the merge-back is parked for manual resolution.',
			tone: 'amber',
		},
	],
	[
		'merge_hook_refused',
		{
			label: 'Parked: git hook',
			title: 'A git hook, or git itself, refused the merge commit; no file is in conflict. The project was left untouched and the worktree preserved. The summary says what was reported.',
			tone: 'amber',
		},
	],
	// The run is parked before (or, in the rare post-merge race, after) the source merge: canonical
	// metadata was left untouched and the worktree preserved. Distinct from a git merge park: there
	// is no run branch to merge by hand, only metadata to reconcile.
	[
		'metadata_conflict_parked',
		{
			label: 'Parked: metadata conflict',
			title: 'A .aidd metadata file the run changed also changed canonically mid-run; the metadata delta was withheld and the worktree preserved for manual reconciliation.',
			tone: 'amber',
		},
	],
	// Canonical is untouched, and the summary names each commit and whether it came from the run
	// branch or the conflict resolver.
	[
		'staged_reference_landing_refused',
		{
			label: 'Parked: staged reference',
			title: 'Merge-back refused commits that touch skill references aidd staged; canonical was left untouched and the worktree preserved. The summary names each commit and where it came from.',
			tone: 'amber',
		},
	],
]);

/**
 * How a run whose merge-back parked is shown.
 * @param reason The run's stop reason.
 * @returns The outcome, or undefined when the run did not park.
 */
export function parkedRunOutcome(reason: null | string | undefined): undefined | WebRunOutcome {
	return parkedOutcomes.get(reason ?? '');
}

/**
 * Whether a stop reason is one of the parked ones, for the heartbeat and the history view alike.
 * @param reason The run's stop reason.
 * @returns True when the run's work waits for a person in a preserved worktree.
 */
export function isParkedStopReason(reason: null | string | undefined): boolean {
	return parkedRunOutcome(reason) !== undefined;
}
