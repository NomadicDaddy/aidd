import type { RunPlan } from 'aidd-shared/plan/types';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { runRepoDir } from 'aidd-shared/plan/types';

import type { GitCommitSummary, OrchestratorDeps, RunAccumulator } from './types.ts';

import { gitCommitPathChangesStrict } from './git-file-changes.ts';
import { filterRunAttributedCommits } from './git.ts';

// Layer 2 of runs-never-commit-staged-skill-references: a run whose own commits add, change or
// delete a path aidd staged as a reference is never accepted. It ends non-success naming each path
// and commit, so a worktree run's merge is refused; aidd never rewrites the run's history. A commit
// whose changes can't be read fails the guard too, since a commit it can't see might hold one.

export interface StagedReferenceViolation {
	commit: string;
	/** The repository path, or undefined when the commit itself couldn't be read. */
	path?: string;
	status?: string;
}

export interface StagedReferenceGuardState {
	checked: Set<string>;
	violations: StagedReferenceViolation[];
}

/** Read every attributed commit not checked yet and record each one that touches a guarded path.
 * Finalize passes the iteration's own commits before it awards anything; the run-end check reads
 * everything the run accumulated. */
export async function checkStagedReferences(
	acc: RunAccumulator,
	plan: RunPlan,
	deps: Pick<OrchestratorDeps, 'stagedReferences'>,
	commits: readonly GitCommitSummary[] = acc.commitsCreated,
): Promise<void> {
	const guarded = new Set(deps.stagedReferences?.guarded ?? []);
	if (guarded.size === 0) return;
	const state = guardState(acc);
	const fresh = commits.filter((commit) => !state.checked.has(commit.hash));
	for (const commit of fresh) state.checked.add(commit.hash);
	const checkoutDir = runRepoDir(plan);
	for (const commit of await attributedCommits(acc, checkoutDir, fresh)) {
		state.violations.push(...(await commitViolations(checkoutDir, commit.hash, guarded)));
	}
}

function guardState(acc: RunAccumulator): StagedReferenceGuardState {
	acc.stagedReferenceGuard ??= { checked: new Set(), violations: [] };
	return acc.stagedReferenceGuard;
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

/** One commit's touches of guarded paths, or one violation with no path when it can't be read. */
async function commitViolations(
	checkoutDir: string,
	hash: string,
	guarded: ReadonlySet<string>,
): Promise<StagedReferenceViolation[]> {
	const changes = await gitCommitPathChangesStrict(checkoutDir, hash);
	if (changes === undefined) return [{ commit: hash }];
	return changes
		.filter(({ path }) => guarded.has(path))
		.map(({ path, status }) => ({ commit: hash, path, status }));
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
				? `${commit.slice(0, 8)} (its changes could not be read)`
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
