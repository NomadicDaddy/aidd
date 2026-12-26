import type { AgentEvent } from 'aidd-shared/backends/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import { runRepoDir } from 'aidd-shared/plan/types';

import type { GitCommitSummary } from './commit-types.ts';
import type { RunAccumulator } from './types.ts';

import { attributeCommits } from './commit-attribution.ts';
import { listWindowCommits } from './git-log.ts';

/** One iteration: its HEAD before and after, and when it began and ended. */
interface IterationWindow {
	after: string | undefined;
	before: string | undefined;
	endedAtMs: number;
	startedAtMs: number;
}

/** How many concurrent commits the run summary names; the ledger line lists them all. */
const namedCommitLimit = 10;

/**
 * The iteration's own commits. The others that landed in its window are noted on the accumulator as
 * concurrent, so they are reported and still read by the staged-reference guard. A read-only
 * iteration gets its whole window back: it commits nothing, and accumulateIterationCommits reports
 * what landed there.
 */
export async function ownIterationCommits(
	acc: RunAccumulator,
	plan: RunPlan,
	events: readonly AgentEvent[],
	window: IterationWindow,
): Promise<GitCommitSummary[]> {
	const { after, before, endedAtMs, startedAtMs } = window;
	const commits = (await listWindowCommits(runRepoDir(plan), before, after, startedAtMs)) ?? [];
	if (plan.mode === 'audit' || plan.prompt.customDirectiveReadonly === true) {
		return commits.map(({ hash, subject }) => ({ hash, subject }));
	}
	const { concurrent, own } = attributeCommits({
		commits,
		endedAtMs,
		events,
		ownBranch: plan.worktree !== undefined,
	});
	if (concurrent.length > 0) {
		(acc.concurrentCommits ??= []).push(...concurrent);
		console.warn(
			`[orchestrator] ${concurrent.length} commit(s) landed during this iteration that this run did not make: ${nameCommits(concurrent)}`,
		);
	}
	return own;
}

/** Whether a commit of the run's own has landed since `before`, for the wait after a completion: a
 * concurrent writer's commit must not end it. */
export async function ownCommitLanded(
	target: { cwd: string; gitHeadBefore: string | undefined; ownBranch: boolean },
	head: string,
	events: readonly AgentEvent[],
): Promise<boolean> {
	const { cwd, gitHeadBefore, ownBranch } = target;
	const commits = (await listWindowCommits(cwd, gitHeadBefore, head)) ?? [];
	const { own } = attributeCommits({ commits, endedAtMs: Date.now(), events, ownBranch });
	return own.length > 0;
}

/** The run summary's line on commits that landed while the run was live and are not its own. */
export function concurrentCommitFindings(acc: RunAccumulator): string[] {
	const commits = acc.concurrentCommits ?? [];
	if (commits.length === 0) return [];
	return [
		`concurrent_commits: ${commits.length} commit(s) landed during this run that it did not make: ${nameCommits(commits)}`,
	];
}

/** Each commit's short hash and subject, for a line in the run summary. */
export function nameCommits(commits: readonly GitCommitSummary[]): string {
	const named = commits
		.slice(0, namedCommitLimit)
		.map(({ hash, subject }) => `${hash.slice(0, 10)} "${subject}"`)
		.join(', ');
	const more = commits.length - namedCommitLimit;
	return more > 0 ? `${named} and ${more} more` : named;
}
