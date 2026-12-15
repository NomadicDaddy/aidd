import type { RunPlan } from 'aidd-shared/plan/types';

import type { GitCommitSummary, RunAccumulator } from './types.ts';

import { gitOutput } from './git-exec.ts';
import { listGitCommitsStrict } from './git.ts';

// Which commits the staged-reference guard reads, fail-closed: every answer is either a list git
// produced or the name of a range it could not produce, never an empty list standing in for a read
// that failed.

/** An iteration's commits, as finalize sees them: listed fresh so a failed list is caught. */
export interface CommitRange {
	after: string | undefined;
	before: string | undefined;
	notBeforeMs?: number;
}

export type GuardCommits = { commits: readonly GitCommitSummary[] } | { unreadable: string };

/**
 * The commits the guard must read. A worktree run's are everything from its base to the worktree's
 * HEAD, with no timestamp filter, since that whole range is what the merge takes. In place, they
 * are the iteration's range, or at run end what the run recorded.
 */
export async function guardCommits(
	acc: RunAccumulator,
	plan: RunPlan,
	checkoutDir: string,
	range: CommitRange | undefined,
): Promise<GuardCommits> {
	if (plan.worktree !== undefined) {
		return await listedCommits(checkoutDir, plan.worktree.baseSha, undefined, undefined);
	}
	if (range === undefined) return { commits: acc.commitsCreated };
	return await listedCommits(checkoutDir, range.before, range.after, range.notBeforeMs);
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
