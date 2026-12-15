import type { SelectedWork } from 'aidd-shared/modes/types';

import type { GitCommitSummary, RunAccumulator } from './types.ts';

/** What the run-close stamp needs to know about a run, gathered as its iterations finalize. The
 * stamp runs once, at the run's effective successful outcome, and dates only what this records. */
export interface RunCloseEvidence {
	/** Feature ids whose completion aidd accepted this run: the mode result named the feature and
	 * the scope audit took it, or marker recovery committed it. Never an extra or unaccepted one. */
	accepted: Set<string>;
	/** Commit hashes per feature, from every iteration that worked on that feature. */
	featureCommits: Map<string, string[]>;
	/** Repository-relative paths that only the git fallback supplied, for an iteration whose backend
	 * reported no file events. They prove nothing in a shared checkout: the fallback reads every
	 * commit in the iteration's range, a concurrent one included. */
	inferredRepoPaths: Set<string>;
	/** Paths the backend's tool events or the mode result reported, as recorded. */
	reportedPaths: Set<string>;
}

export function runCloseEvidence(acc: RunAccumulator): RunCloseEvidence {
	acc.runClose ??= {
		accepted: new Set<string>(),
		featureCommits: new Map<string, string[]>(),
		inferredRepoPaths: new Set<string>(),
		reportedPaths: new Set<string>(),
	};
	return acc.runClose;
}

export function recordFeatureCommits(
	acc: RunAccumulator,
	featureId: string,
	hashes: readonly string[],
): void {
	if (hashes.length === 0) return;
	const commits = runCloseEvidence(acc).featureCommits;
	commits.set(featureId, [...(commits.get(featureId) ?? []), ...hashes]);
}

/** An iteration's commits, filed under the feature it worked on. Phase and generic work have no
 * feature record to stamp. */
export function recordWorkCommits(
	acc: RunAccumulator,
	work: SelectedWork,
	commits: readonly GitCommitSummary[],
): void {
	if (work.kind !== 'feature') return;
	recordFeatureCommits(
		acc,
		work.id,
		commits.map((commit) => commit.hash),
	);
}

export function recordReportedPaths(acc: RunAccumulator, paths: Iterable<string>): void {
	const reported = runCloseEvidence(acc).reportedPaths;
	for (const path of paths) reported.add(path);
}

export function recordInferredRepoPaths(acc: RunAccumulator, paths: Iterable<string>): void {
	const inferred = runCloseEvidence(acc).inferredRepoPaths;
	for (const path of paths) inferred.add(path);
}
