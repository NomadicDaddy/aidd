import type { RunPlan, WorktreePlan } from 'aidd-shared/plan/types';

import type { GitCommitSummary, RunAccumulator } from './types.ts';

import { gitOutput } from './git-exec.ts';
import { listGitCommitsStrict } from './git-log.ts';
import { runBranchTip } from './worktree-manager.ts';

// Which commits the staged-reference guard reads, fail-closed: every answer is either a list git
// produced or the name of a range it could not produce, never an empty list standing in for a read
// that failed.

/** An iteration's commits, as finalize sees them: listed fresh so a failed list is caught. */
export interface CommitRange {
	after: string | undefined;
	before: string | undefined;
	notBeforeMs?: number;
}

/** What the guard reads; `tip`, in a worktree run, is the run branch's commit the list ends at. */
export type GuardCommits =
	{ commits: readonly GitCommitSummary[]; tip?: string } | { unreadable: string };

/**
 * The commits the guard must read. A worktree run's are everything from its base to the run
 * branch's tip, with no timestamp filter: that branch, at that exact commit, is what merge-back
 * takes (mergeRunBack merges the tip the guard checked). In place, they are the iteration's range,
 * or at run end every commit the run saw land, credited or concurrent: one judged concurrent by
 * mistake must not skip the guard.
 */
export async function guardCommits(
	acc: RunAccumulator,
	plan: RunPlan,
	checkoutDir: string,
	range: CommitRange | undefined,
): Promise<GuardCommits> {
	if (plan.worktree !== undefined) return await branchCommits(checkoutDir, plan.worktree);
	if (range === undefined)
		return { commits: [...acc.commitsCreated, ...(acc.concurrentCommits ?? [])] };
	return await listedCommits(checkoutDir, range.before, range.after, range.notBeforeMs);
}

/** A worktree run's commits from its base to its run branch's tip, read from the branch ref itself;
 * a branch git can't resolve leaves the range unread. */
async function branchCommits(checkoutDir: string, worktree: WorktreePlan): Promise<GuardCommits> {
	const label = `${worktree.baseSha}..${worktree.branch}`;
	const tip = await runBranchTip(checkoutDir, worktree.branch);
	if (tip === undefined) return { unreadable: label };
	const commits = await listGitCommitsStrict(checkoutDir, worktree.baseSha, tip);
	return commits === undefined ? { unreadable: label } : { commits, tip };
}

/** The commits from `before` to `after`, resolving an unknown `after` from HEAD again: a HEAD that
 * is unborn has no commits, and one git can't read leaves the range unread. */
async function listedCommits(
	checkoutDir: string,
	before: string | undefined,
	after: string | undefined,
	notBeforeMs: number | undefined,
): Promise<GuardCommits> {
	const label = `${before ?? 'root'}..${after ?? 'HEAD'}`;
	const head = after === undefined ? await readHeadStrict(checkoutDir) : { sha: after };
	if (head === undefined) return { unreadable: label };
	if (head === 'unborn') return { commits: [] };
	const commits = await listGitCommitsStrict(checkoutDir, before, head.sha, notBeforeMs);
	return commits === undefined ? { unreadable: label } : { commits };
}

/** HEAD's commit, 'unborn' when HEAD names a branch with no commit yet, or undefined when git
 * can't say which. */
async function readHeadStrict(
	checkoutDir: string,
): Promise<'unborn' | { sha: string } | undefined> {
	const head = (
		await gitOutput(checkoutDir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
	)?.trim();
	if (head !== undefined && head !== '') return { sha: head };
	return (await headIsUnborn(checkoutDir)) ? 'unborn' : undefined;
}

/** Whether HEAD names a branch that git lists as having no ref yet. */
async function headIsUnborn(checkoutDir: string): Promise<boolean> {
	const branch = (await gitOutput(checkoutDir, ['symbolic-ref', '-q', 'HEAD']))?.trim() ?? '';
	if (branch === '') return false;
	const listed = await gitOutput(checkoutDir, ['for-each-ref', '--format=%(refname)', branch]);
	return listed?.trim() === '';
}
