// Removing a run's worktree. A held run's worktree is locked (`git worktree lock`), and the reaper
// already refuses a locked worktree, but this removal force-removes, which no git lock can stop.
// So it reads the worktree list first, and keeps any worktree it cannot prove is an ordinary,
// unlocked registration of its own. Its uncommitted work is kept on a ref before anything goes.

import type { WorktreePlan } from 'aidd-shared/plan/types';

import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { existsSync } from 'node:fs';

import { gitOutput, gitSuccess } from './git-exec.ts';
import { keptSentence } from './kept-work-text.ts';
import { listWorktrees } from './worktree-list.ts';
import { tearDown, type Teardown } from './worktree-teardown.ts';

/** The lock reason every held worktree carries, so a person reading `git worktree list` sees why. */
const HOLD_LOCK_REASON_PREFIX = 'aidd: held for review';

/** The lock reason a held run's worktree carries; aidd land matches it exactly before cleanup. */
export function holdLockReason(runId: string, branch: string): string {
	return `${HOLD_LOCK_REASON_PREFIX} (run ${runId}, ${branch})`;
}

/** The run id a worktree's refs are named by: the run branch without its `aidd/run-` prefix. */
export function runIdOf(worktree: WorktreePlan): string {
	return worktree.branch.startsWith('aidd/run-')
		? worktree.branch.slice('aidd/run-'.length)
		: worktree.branch.replaceAll('/', '-');
}

// Per-iteration restore points live under a run-scoped ref namespace in the shared object store
// (not the worktree's index), so they survive worktree removal until explicitly pruned.
export function checkpointNamespace(worktree: WorktreePlan): string {
	return checkpointRefsOf(runIdOf(worktree));
}

function checkpointRefsOf(runId: string): string {
	return `refs/aidd-checkpoints/${runId}`;
}

/**
 * Why a run's worktree must be kept rather than removed, or undefined when it may go: the
 * worktree list can't be read, the worktree is locked (a held run's is), or the directory exists
 * but git doesn't list it, so nothing proves it is the run's own unlocked checkout.
 */
export async function worktreeRemovalBlock(
	projectDir: string,
	dir: string,
): Promise<string | undefined> {
	const entries = await listWorktrees(projectDir);
	if (entries === undefined) return 'its lock status could not be read';
	const target = comparablePath(dir);
	const entry = entries.find(({ path }) => path === target);
	if (entry?.lockReason !== undefined)
		return 'it is locked (a held run keeps its worktree for review)';
	if (entry === undefined && existsSync(dir)) return 'git does not list it as a worktree';
	return undefined;
}

/**
 * Tear down a run's worktree, its branch and its checkpoint refs, keeping its uncommitted work
 * first (worktree-teardown.ts). A worktree `worktreeRemovalBlock` names a reason for is kept.
 * Never throws: a failure keeps what is left and says why, so teardown never fails a run.
 * @param records - The records the run selected, written into the kept ref's trailers.
 */
export async function removeRunWorktree(
	projectDir: string,
	worktree: WorktreePlan,
	records: readonly string[] = [],
): Promise<Teardown> {
	const blocked = await worktreeRemovalBlock(projectDir, worktree.dir);
	// tearDown reports anything that goes wrong from the removal call on as partial itself, so an
	// error reaching here came before anything was deleted, and the checkout is still whole.
	const teardown: Teardown =
		blocked === undefined
			? await tearDown(projectDir, worktree, { records, runId: runIdOf(worktree) }).catch(
					(err: unknown): Teardown => ({
						kind: 'kept',
						reason: `teardown failed (${err instanceof Error ? err.message : String(err)})`,
					}),
				)
			: { kind: 'kept', reason: blocked };
	if (teardown.kind === 'removed') {
		await pruneCheckpointRefs(projectDir, runIdOf(worktree));
		await gitSuccess(projectDir, ['worktree', 'prune']);
	} else {
		console.warn(
			`[worktree] ${teardown.kind} ${worktree.dir} (${worktree.branch}): ${teardown.reason}.`,
		);
	}
	if (teardown.kept !== undefined) console.warn(`[worktree] ${keptSentence(teardown.kept)}`);
	return teardown;
}

// Prune a removed run's checkpoint refs. On a merged run the commits are reachable from the project
// branch; on a discarded one, teardown has already kept any commits only its branch held, with its
// uncommitted work, under refs/aidd/kept/, outside this namespace, so pruning never reaches it. A
// landed run's commits are in the branch it landed on. Git matches the namespace up to a slash, so
// another run whose id starts the same keeps its refs.
export async function pruneCheckpointRefs(projectDir: string, runId: string): Promise<void> {
	// A damaged pin can carry an empty id, and git would then list every run's refs.
	if (runId === '') return;
	const namespace = checkpointRefsOf(runId);
	const refs =
		(await gitOutput(projectDir, ['for-each-ref', '--format=%(refname)', namespace])) ?? '';
	for (const ref of refs
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)) {
		await gitSuccess(projectDir, ['update-ref', '-d', ref]);
	}
}
