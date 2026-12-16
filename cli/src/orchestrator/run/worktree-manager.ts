// Per-run git worktree isolation. When a run executes in a worktree, the agent's edits,
// commits, and `.aidd/` metadata writes land on a throwaway branch in a separate checkout —
// the live project tree is never touched until an explicit merge-back. This gives free
// rollback (discard the worktree) and is the foundation for concurrent runs per project.
//
// `projectDir` stays canonical: it is the merge target and the planning-mirror source.
// `runRepoDir(plan)` (aidd-shared/plan/types) returns the worktree dir when one is active.

import type { WorktreePlan } from 'aidd-shared/plan/types';

import { removeTempTree } from 'aidd-shared/lib/remove-temp-tree';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { MergeConflictResolver } from './merge-resolver.ts';

import { gitOutput, gitSuccess, readGitHead } from './git-exec.ts';
import {
	describeRefusal,
	labelRefusedLanding,
	landingRefusal,
	type LandingTouch,
	type MergeCheck,
	type RefusedLanding,
} from './staged-reference-landing.ts';

// Per-iteration restore points live under a run-scoped ref namespace in the shared object store
// (not the worktree's index), so they survive worktree removal until explicitly pruned.
function checkpointNamespace(worktree: WorktreePlan): string {
	const id = worktree.branch.startsWith('aidd/run-')
		? worktree.branch.slice('aidd/run-'.length)
		: worktree.branch.replaceAll('/', '-');
	return `refs/aidd-checkpoints/${id}`;
}

export interface CreateRunWorktreeOptions {
	/** Parent directory the per-run worktree is created under. Defaults to a temp dir.
	 * Web runs pass `<web.dataDir>/worktrees` so the worktree shares the run's data root. */
	baseDir?: string;
}

/** Create an isolated worktree for a run, branched off the project's current HEAD.
 *
 * Returns `null` when the project has no resolvable HEAD (a fresh `git init` with no commits,
 * i.e. the initializer phase) — worktree isolation is meaningless there, so the caller falls
 * back to running against the live tree. The web launcher omits `--worktree` in that case, so
 * admission does not count the run as isolated.
 *
 * Throws when a worktree was possible but could not be made (a stale directory or lock blocks
 * `worktree add`, or the branch switch fails). Falling back to the live tree there would run a
 * mutating run beside its siblings in one checkout while admission counts it as isolated, which is
 * exactly what the per-project ceiling exists to prevent. */
export async function createRunWorktree(
	projectDir: string,
	runId: string,
	options: CreateRunWorktreeOptions = {},
): Promise<null | WorktreePlan> {
	const baseSha = await readGitHead(projectDir);
	if (baseSha === undefined) return null;

	const parent = options.baseDir ?? join(tmpdir(), 'aidd-worktrees');
	await mkdir(parent, { recursive: true });
	const dir = join(parent, runId);
	const branch = `aidd/run-${runId}`;

	// Pin the worktree to an explicit SHA (not a moving ref) via --detach, then create the
	// run branch inside it. This avoids the "branch already checked out" failure class and
	// makes the base unambiguous for merge-base and rollback.
	if (!(await gitSuccess(projectDir, ['worktree', 'add', '--detach', dir, baseSha]))) {
		throw new Error(
			`Could not create the run's worktree at ${dir} (git worktree add failed; a stale directory or lock?). Not falling back to the live tree.`,
		);
	}
	if (!(await gitSuccess(dir, ['switch', '-c', branch]))) {
		await gitSuccess(projectDir, ['worktree', 'remove', '--force', dir]);
		throw new Error(
			`Could not create branch ${branch} in the run's worktree. Not falling back to the live tree.`,
		);
	}
	// Disable auto-gc in the worktree so a sibling run's gc can't prune our in-flight objects.
	await gitSuccess(dir, ['config', 'gc.auto', '0']);
	return { baseSha, branch, dir };
}

/** Record a restorable per-iteration checkpoint at the worktree's current HEAD. Lightweight
 * (an O(1) ref update); the namespace is pruned at teardown. Best-effort. */
export async function recordIterationCheckpoint(
	worktree: WorktreePlan,
	iteration: number,
): Promise<void> {
	await gitSuccess(worktree.dir, [
		'update-ref',
		`${checkpointNamespace(worktree)}/iter-${iteration}`,
		'HEAD',
	]);
}

/** Tear down a run's worktree, its branch, and its checkpoint refs. Always force-removes (the
 * agent's editors may leave lock files); the directory removal then retries through the
 * EBUSY-aware remover since `git worktree remove` itself can fail while a child still holds a
 * handle on Windows. Best-effort: failures are swallowed so teardown never fails a run. */
export async function removeRunWorktree(projectDir: string, worktree: WorktreePlan): Promise<void> {
	await gitSuccess(projectDir, ['worktree', 'remove', '--force', worktree.dir]);
	// Belt-and-suspenders: clear any residue git left behind under EBUSY.
	await removeTempTree(worktree.dir).catch(() => {});
	await gitSuccess(projectDir, ['branch', '-D', worktree.branch]);
	// Prune checkpoint refs so a discarded (rolled-back) run leaves nothing keeping its commits
	// reachable; on a merged run the commits are already reachable from the project branch.
	const namespace = checkpointNamespace(worktree);
	const refs =
		(await gitOutput(projectDir, ['for-each-ref', '--format=%(refname)', namespace])) ?? '';
	for (const ref of refs
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)) {
		await gitSuccess(projectDir, ['update-ref', '-d', ref]);
	}
	await gitSuccess(projectDir, ['worktree', 'prune']);
}

export type MergeBackStatus = 'blocked' | 'conflict' | 'merged' | 'noop' | 'refused';

export interface MergeBackResult {
	/** Present when status is 'refused': every offending commit and path. */
	refused?: RefusedLanding[];
	status: MergeBackStatus;
}

// Build the merge commit in a scratch worktree pinned to the live tip, so a conflict and any
// agent resolving it never touch the operator's checkout. Returns the merge commit's SHA and whether
// the resolver made it, or undefined when the merge conflicted and was not resolved.
async function buildMergeCommit(
	projectDir: string,
	worktree: WorktreePlan,
	liveHead: string,
	source: string,
	resolveConflict: MergeConflictResolver | undefined,
): Promise<{ commit: string; resolved: boolean } | undefined> {
	const scratch = `${worktree.dir}-merge`;
	if (!(await gitSuccess(projectDir, ['worktree', 'add', '--detach', scratch, liveHead]))) {
		return undefined;
	}
	try {
		const clean = await gitSuccess(scratch, ['merge', '--no-ff', '--no-edit', source]);
		if (!clean && !(resolveConflict && (await resolveConflict(scratch, worktree.branch)))) {
			return undefined;
		}
		const commit = (await gitOutput(scratch, ['rev-parse', '--verify', 'HEAD']))?.trim();
		return commit ? { commit, resolved: !clean } : undefined;
	} finally {
		await gitSuccess(projectDir, ['worktree', 'remove', '--force', scratch]);
		await removeTempTree(scratch).catch(() => {});
	}
}

/** The commit a run branch points at, or undefined when git can't resolve it. */
export async function runBranchTip(
	checkoutDir: string,
	branch: string,
): Promise<string | undefined> {
	const ref = `refs/heads/${branch}^{commit}`;
	const tip = (await gitOutput(checkoutDir, ['rev-parse', '--verify', '-q', ref]))?.trim();
	return tip === undefined || tip === '' ? undefined : tip;
}

/** What merge-back takes. With a checked tip, that one commit, while the run branch still points at
 * it, and 'moved' once the branch is unreadable or has moved past it. Without one, the run branch by
 * name, its advance read from the worktree's HEAD, as before staged-reference checking. */
async function mergeSource(
	worktree: WorktreePlan,
	checkedTip: string | undefined,
): Promise<'moved' | { merge: string; tip: string | undefined }> {
	if (checkedTip === undefined) {
		const head = await gitOutput(worktree.dir, ['rev-parse', '--verify', 'HEAD']);
		return { merge: worktree.branch, tip: head?.trim() || undefined };
	}
	if ((await runBranchTip(worktree.dir, worktree.branch)) === checkedTip) {
		return { merge: checkedTip, tip: checkedTip };
	}
	console.warn(
		`[worktree] run branch ${worktree.branch} is unreadable or no longer at the commit the staged-reference guard checked (${checkedTip}); merge not attempted.`,
	);
	return 'moved';
}

/**
 * Fast-forward canonical from `live` onto `destination`. With a merge check, every commit that
 * would newly reach canonical is read first, and canonical moves only if none touches a guarded
 * path and its tip is still `live`. Commits that touch guarded paths come back as the list of every
 * offending path; a landing that couldn't be checked, or a branch that moved during the check, is
 * 'blocked'. Either way canonical is untouched. 'not-fast-forward' is git's own refusal, which the
 * caller answers with a scratch merge.
 */
async function fastForwardChecked(
	projectDir: string,
	live: string | undefined,
	destination: string,
	check: MergeCheck | undefined,
): Promise<'blocked' | 'landed' | 'not-fast-forward' | LandingTouch[]> {
	if (check !== undefined) {
		if (live === undefined)
			return refuse('the project branch tip could not be read', 'blocked');
		const refusal = await landingRefusal(projectDir, live, destination, check.guarded);
		if ((await readGitHead(projectDir)) !== live)
			return refuse('the project branch moved during the check', 'blocked');
		if (refusal !== undefined)
			return refuse(
				describeRefusal(refusal),
				'reason' in refusal ? 'blocked' : refusal.touched,
			);
	}
	const landed = await gitSuccess(projectDir, ['merge', '--ff-only', destination]);
	return landed ? 'landed' : 'not-fast-forward';
}

function refuse<T>(why: string, outcome: T): T {
	console.warn(`[worktree] merge-back refused: ${why}; canonical left untouched.`);
	return outcome;
}

// A refused landing labelled by origin; without the tips to label it, it stays 'blocked'.
async function refusedLanding(
	projectDir: string,
	live: string | undefined,
	tip: string | undefined,
	touched: LandingTouch[],
	resolved = false,
): Promise<MergeBackResult> {
	if (live === undefined || tip === undefined) return { status: 'blocked' };
	const refused = await labelRefusedLanding(projectDir, live, tip, touched, resolved);
	return refused === undefined ? { status: 'blocked' } : { refused, status: 'refused' };
}

/** Merge a run's worktree branch back into the project branch.
 *
 * - `noop`     — the branch never advanced past its base (nothing to merge).
 * - `blocked`  — the live project tree is dirty, the run branch is unreadable or has moved past
 *                the checked tip, the landing couldn't be checked, or canonical moved during the
 *                check; canonical is left untouched.
 * - `refused`  — commits the landing would bring touch staged-reference paths: every one is in
 *                `refused`, labelled run branch, conflict resolution or scratch merge; canonical
 *                is untouched.
 * - `merged`   — fast-forwarded, a clean `--no-ff` merge, or an AI-resolved conflict.
 * - `conflict` — a real merge conflict that wasn't resolved; the branch is left intact for
 *                manual resolution (the caller parks the run, exit 77).
 *
 * With a merge check, it merges the checked tip, the commit the staged-reference guard read the
 * run's commits up to, never the moving branch name, and each fast-forward first checks every
 * commit it would bring to canonical, the conflict resolver's included. Without one it merges the
 * run branch.
 *
 * The live checkout only ever fast-forwards: a `--no-ff` merge, and any conflict an optional
 * `resolveConflict` agent works through, happen in a scratch worktree, and the live tree then
 * fast-forwards onto the finished commit. If the live tip moved meanwhile, that fast-forward
 * fails and the run parks rather than merging onto work it never saw. Always merges, never
 * rebases/squashes — the run ledger records commit SHAs on the worktree branch and a rebase
 * would make them unreachable. */
export async function mergeRunBack(
	projectDir: string,
	worktree: WorktreePlan,
	resolveConflict?: MergeConflictResolver,
	check?: MergeCheck,
): Promise<MergeBackResult> {
	const source = await mergeSource(worktree, check?.tip);
	if (source === 'moved') return { status: 'blocked' };
	if (!source.tip || source.tip === worktree.baseSha) return { status: 'noop' };

	// A clean live tree means no tracked changes AND no non-ignored untracked files — an
	// untracked operator file the merge would create still counts as dirty and must block.
	const status = await gitOutput(projectDir, [
		'status',
		'--porcelain=v1',
		'--untracked-files=normal',
	]);
	if (status === undefined || status.trim() !== '') return { status: 'blocked' };

	const liveHead = await readGitHead(projectDir);
	const direct = await fastForwardChecked(projectDir, liveHead, source.merge, check);
	if (Array.isArray(direct)) return refusedLanding(projectDir, liveHead, check?.tip, direct);
	if (direct !== 'not-fast-forward')
		return { status: direct === 'landed' ? 'merged' : 'blocked' };
	if (liveHead === undefined) return { status: 'conflict' };
	const scratchMerge = await buildMergeCommit(
		projectDir,
		worktree,
		liveHead,
		source.merge,
		resolveConflict,
	);
	if (scratchMerge === undefined) return { status: 'conflict' };
	const merged = await fastForwardChecked(projectDir, liveHead, scratchMerge.commit, check);
	if (Array.isArray(merged))
		return refusedLanding(projectDir, liveHead, check?.tip, merged, scratchMerge.resolved);
	if (merged === 'blocked') return { status: 'blocked' };
	return { status: merged === 'landed' ? 'merged' : 'conflict' };
}
