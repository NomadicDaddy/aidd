import type { RunPlan } from 'aidd-shared/plan/types';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { runRepoDir } from 'aidd-shared/plan/types';

import type { MergeCheck } from './staged-reference-landing.ts';
import type { GitCommitSummary, OrchestratorDeps, RunAccumulator } from './types.ts';

import { gitCommitPathChangesStrict } from './git-file-changes.ts';
import { filterRunAttributedCommits } from './git.ts';
import { type CommitRange, guardCommits } from './staged-reference-range.ts';

// Layer 2 of runs-never-commit-staged-skill-references: a run whose own commits add, change or
// delete a path aidd staged as a reference is never accepted. It ends non-success naming each path
// and commit, so a worktree run's merge is refused; aidd never rewrites the run's history. A commit
// whose changes can't be read fails the guard too, since a commit it can't see might hold one.

export interface StagedReferenceViolation {
	/** The commit, or the commit range that couldn't be listed. */
	commit: string;
	/** The repository path, or undefined when the commit or range itself couldn't be read. */
	path?: string;
	status?: string;
}

export interface StagedReferenceGuardState {
	checked: Set<string>;
	/** In a worktree run, the run branch commit the last pass read up to: the commit merge-back
	 * may take, and no other (finalizeRunWorktree). */
	checkedTip?: string | undefined;
	violations: StagedReferenceViolation[];
}

/**
 * Read the run's commits not checked yet and record each one that touches a guarded path. Finalize
 * passes the iteration's range before it awards anything; the run-end check reads everything the
 * run accumulated. In a worktree run every commit counts, because the checkout is private and the
 * merge takes all of them. In place only the run's attributed commits count, and a commit that
 * attribution leaves out stays unchecked, so the run-end pass reads it again against the final
 * feature set.
 */
export async function checkStagedReferences(
	acc: RunAccumulator,
	plan: RunPlan,
	deps: Pick<OrchestratorDeps, 'stagedReferences'>,
	range?: CommitRange,
): Promise<void> {
	const guarded = new Set(deps.stagedReferences?.guarded ?? []);
	if (guarded.size === 0) return;
	const state = guardState(acc);
	const checkoutDir = runRepoDir(plan);
	const listed = await guardCommits(acc, plan, checkoutDir, range);
	if ('unreadable' in listed) {
		// Keyed in `checked` like a commit, so each pass that can't list the range names it once.
		if (!state.checked.has(listed.unreadable))
			state.violations.push({ commit: listed.unreadable });
		state.checked.add(listed.unreadable);
		return;
	}
	const fresh = listed.commits.filter((commit) => !state.checked.has(commit.hash));
	for (const commit of await ownedCommits(acc, plan, checkoutDir, fresh)) {
		state.checked.add(commit.hash);
		state.violations.push(...(await commitViolations(checkoutDir, commit.hash, guarded)));
	}
	state.checkedTip = listed.tip;
}

function guardState(acc: RunAccumulator): StagedReferenceGuardState {
	acc.stagedReferenceGuard ??= { checked: new Set(), violations: [] };
	return acc.stagedReferenceGuard;
}

/** Every commit in a worktree run, whose merge takes them all; the attributed ones in place. */
async function ownedCommits(
	acc: RunAccumulator,
	plan: RunPlan,
	checkoutDir: string,
	commits: readonly GitCommitSummary[],
): Promise<readonly GitCommitSummary[]> {
	if (plan.worktree !== undefined) return commits;
	return await attributedCommits(acc, checkoutDir, commits);
}

/** The run's own commits among these, the same attribution the run-close stamp reads. */
async function attributedCommits(
	acc: RunAccumulator,
	checkoutDir: string,
	commits: readonly GitCommitSummary[],
): Promise<GitCommitSummary[]> {
	if (commits.length === 0) return [];
	return await filterRunAttributedCommits(
		checkoutDir,
		[...commits],
		new Set([...acc.selectedFeatures, ...acc.completedFeatures]),
		acc.forcedAttributionCommits,
	);
}

/** One commit's touches of guarded paths, a merge read against its first parent, or one violation
 * with no path when the commit can't be read. */
async function commitViolations(
	checkoutDir: string,
	hash: string,
	guarded: ReadonlySet<string>,
): Promise<StagedReferenceViolation[]> {
	const changes = await gitCommitPathChangesStrict(checkoutDir, hash, { firstParent: true });
	if (changes === undefined) return [{ commit: hash }];
	return changes
		.filter(({ path }) => guarded.has(path))
		.map(({ path, status }) => ({ commit: hash, path, status }));
}

/** The merge check finalization hands to merge-back: the run branch commit the guard checked and
 * the guarded paths, or undefined when no tip was checked (no references, or not a worktree run). */
export function stagedReferenceMergeCheck(
	acc: RunAccumulator,
	deps: Pick<OrchestratorDeps, 'stagedReferences'>,
): MergeCheck | undefined {
	const tip = acc.stagedReferenceGuard?.checkedTip;
	const guarded = deps.stagedReferences?.guarded;
	return tip === undefined || guarded === undefined ? undefined : { guarded, tip };
}

export function stagedReferenceViolated(acc: RunAccumulator): boolean {
	return (acc.stagedReferenceGuard?.violations.length ?? 0) > 0;
}

/** A run that would have kept its work ends with the guard's own code instead. */
export function settleStagedReferenceOutcome<T extends string>(
	acc: RunAccumulator,
	exitCode: number,
	stopReason: T,
): { exitCode: number; stopReason: 'exit_error' | T } {
	if (!stagedReferenceViolated(acc)) return { exitCode, stopReason };
	const keepsWork =
		exitCode === orchestratorExitCodes.success || exitCode === orchestratorExitCodes.flailing;
	if (!keepsWork) return { exitCode, stopReason };
	return { exitCode: orchestratorExitCodes.stagedReferenceCommitted, stopReason: 'exit_error' };
}

/** The run summary's line for the violations, naming each path and commit. */
export function stagedReferenceFindings(acc: RunAccumulator): string[] {
	const violations = acc.stagedReferenceGuard?.violations ?? [];
	if (violations.length === 0) return [];
	const named = violations
		.map(({ commit, path, status }) =>
			path === undefined
				? `${commit} (could not be read)`
				: `${path} (${status ?? '?'} in ${commit.slice(0, 8)})`,
		)
		.join(', ');
	return [
		`staged_reference_committed: the run's own commits touched skill references aidd staged, so it isn't accepted: ${named}. aidd didn't rewrite those commits; drop the copies from them before reusing the work.`,
	];
}

/** The run ledger's record of the violations, for anything that decides from the ledger. */
export function stagedReferenceLedgerFields(acc: RunAccumulator): {
	stagedReferenceViolations?: StagedReferenceViolation[];
} {
	const violations = acc.stagedReferenceGuard?.violations ?? [];
	return violations.length === 0 ? {} : { stagedReferenceViolations: violations };
}
