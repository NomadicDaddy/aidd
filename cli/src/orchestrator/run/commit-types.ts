/** How a commit came to be credited to the run: `proven`, `inferred`, or `unknown` when the backend
 * reported no shell call at all, so nothing can tell the run's commits from anyone else's. */
export type CommitCredit = 'inferred' | 'proven' | 'unknown';

export interface GitCommitSummary {
	/** Set on a commit credited to the run (commit-attribution.ts). */
	credit?: CommitCredit;
	hash: string;
	subject: string;
}

export interface WindowCommit extends GitCommitSummary {
	committedAtMs: number;
}
