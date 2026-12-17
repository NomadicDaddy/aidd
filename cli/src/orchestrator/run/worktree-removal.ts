// Removing a run's worktree. A held run's worktree is locked (`git worktree lock`), and the reaper
// already refuses a locked worktree, but this removal force-removes and then deletes the directory
// outright, which no git lock can stop. So it reads the worktree list first, and keeps any
// worktree it cannot prove is an ordinary, unlocked registration of its own.

import type { WorktreePlan } from 'aidd-shared/plan/types';

import { removeTempTree } from 'aidd-shared/lib/remove-temp-tree';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import { gitOutput, gitSuccess } from './git-exec.ts';

/** The lock reason every held worktree carries, so a person reading `git worktree list` sees why. */
export const HOLD_LOCK_REASON_PREFIX = 'aidd: held for review';

// Per-iteration restore points live under a run-scoped ref namespace in the shared object store
// (not the worktree's index), so they survive worktree removal until explicitly pruned.
export function checkpointNamespace(worktree: WorktreePlan): string {
	const id = worktree.branch.startsWith('aidd/run-')
		? worktree.branch.slice('aidd/run-'.length)
		: worktree.branch.replaceAll('/', '-');
	return `refs/aidd-checkpoints/${id}`;
}

function comparablePath(path: string): string {
	let real = resolve(path);
	try {
		real = realpathSync.native(real);
	} catch {
		// A directory that is already gone compares by its resolved path.
	}
	const slashed = real.replaceAll('\\', '/').replace(/\/+$/, '');
	return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/** One `git worktree list --porcelain` entry: its path and whether it is locked. */
function parseWorktreeList(listing: string): { locked: boolean; path: string }[] {
	return listing
		.split(/\r?\n\r?\n/)
		.map((block) => block.split(/\r?\n/))
		.filter((lines) => lines[0]?.startsWith('worktree '))
		.map((lines) => ({
			locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')),
			path: comparablePath(lines[0]!.slice('worktree '.length)),
		}));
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
	const listing = await gitOutput(projectDir, ['worktree', 'list', '--porcelain']);
	if (listing === undefined) return 'its lock status could not be read';
	const target = comparablePath(dir);
	const entry = parseWorktreeList(listing).find(({ path }) => path === target);
	if (entry?.locked === true) return 'it is locked (a held run keeps its worktree for review)';
	if (entry === undefined && existsSync(dir)) return 'git does not list it as a worktree';
	return undefined;
}

/** Tear down a run's worktree, its branch, and its checkpoint refs. Force-removes (the agent's
 * editors may leave lock files), then retries the directory through the EBUSY-aware remover, since
 * `git worktree remove` can fail while a child still holds a handle on Windows. A worktree
 * `worktreeRemovalBlock` names a reason for is kept, with the reason logged. Best-effort: other
 * failures are swallowed so teardown never fails a run. Returns whether it removed. */
export async function removeRunWorktree(
	projectDir: string,
	worktree: WorktreePlan,
): Promise<boolean> {
	const kept = await worktreeRemovalBlock(projectDir, worktree.dir);
	if (kept !== undefined) {
		console.warn(`[worktree] kept ${worktree.dir} (${worktree.branch}): ${kept}.`);
		return false;
	}
	await gitSuccess(projectDir, ['worktree', 'remove', '--force', worktree.dir]);
	await removeTempTree(worktree.dir).catch(() => {});
	await gitSuccess(projectDir, ['branch', '-D', worktree.branch]);
	await pruneCheckpointRefs(projectDir, worktree);
	await gitSuccess(projectDir, ['worktree', 'prune']);
	return true;
}

// Prune checkpoint refs so a discarded (rolled-back) run leaves nothing keeping its commits
// reachable; on a merged run the commits are already reachable from the project branch.
async function pruneCheckpointRefs(projectDir: string, worktree: WorktreePlan): Promise<void> {
	const namespace = checkpointNamespace(worktree);
	const refs =
		(await gitOutput(projectDir, ['for-each-ref', '--format=%(refname)', namespace])) ?? '';
	for (const ref of refs
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)) {
		await gitSuccess(projectDir, ['update-ref', '-d', ref]);
	}
}
