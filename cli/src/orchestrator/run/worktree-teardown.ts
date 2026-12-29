// The deleting part of a run's teardown: keep the run's uncommitted work, or commits only its
// branch holds, check the checkout is still the one kept, remove it, then delete the branch only at
// the commit that was checked. It follows the orphan reaper's rules (backend
// worktreeReapRemoval.ts): a refusal git gives before deleting anything leaves the checkout
// intact, any other failure or an overrun is partial and keeps whatever is left, and nothing here
// deletes files outside git.

import type { WorktreePlan } from 'aidd-shared/plan/types';

import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { refusedBeforeDeleting } from 'aidd-shared/lib/git-worktree-refusal';
import { worktreeRemoveArgs } from 'aidd-shared/lib/git-worktree-remove';

import type { KeptWork } from './kept-work.ts';

import { gitTimed, type GitTimedResult } from './git-timed.ts';
import { keepRunWork } from './worktree-keep.ts';
import { listWorktrees } from './worktree-list.ts';
import { type Snapshot, snapshotCheckout } from './worktree-snapshot.ts';

/** What teardown did. `kept`: nothing was removed. `partial`: removal started and did not finish,
 * its reason saying what is left. Either may carry the run's kept work. */
export type Teardown =
	| { kept?: KeptWork | undefined; kind: 'kept' | 'partial'; reason: string }
	| { kept?: KeptWork | undefined; kind: 'removed' };

const PART_MAY_BE_DELETED = 'part of it may already be deleted, so check both';

/** Null when git still registers the checkout as the run's: listed, unlocked, on the run branch,
 * at the HEAD that was kept. Otherwise why it must stay. */
async function registrationChanged(
	projectDir: string,
	worktree: WorktreePlan,
	head: string,
): Promise<null | string> {
	const entries = await listWorktrees(projectDir);
	if (entries === undefined) return 'its lock status could not be read';
	const target = comparablePath(worktree.dir);
	const entry = entries.find(({ path }) => path === target);
	if (entry === undefined) return 'git no longer lists it as a worktree';
	if (entry.lockReason !== undefined) return 'it is locked';
	if (entry.branch !== `refs/heads/${worktree.branch}`)
		return 'it has another branch checked out';
	return entry.head === head ? null : 'its HEAD moved after its work was kept';
}

/** Null when the checkout is still the one kept: its registration, and the same index and
 * working trees. Otherwise why it must stay. */
async function changedSinceKeep(
	projectDir: string,
	worktree: WorktreePlan,
	kept: Snapshot,
): Promise<null | string> {
	const registration = await registrationChanged(projectDir, worktree, kept.head);
	if (registration !== null) return registration;
	// The registration read comes first, so the fresh snapshot's own HEAD is compared too.
	const now = await snapshotCheckout(worktree.dir);
	if ('refused' in now) return `it could not be read again before removal: ${now.refused}`;
	if (now.head !== kept.head) return 'its HEAD moved after its work was kept';
	if (now.indexTree !== kept.indexTree || now.workingTree !== kept.workingTree)
		return 'its files changed after its work was kept';
	return null;
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Delete the run branch only at the tip that was checked, once no worktree has it checked out. */
async function deleteBranchAtTip(
	projectDir: string,
	branch: string,
	tip: string,
): Promise<null | string> {
	const entries = await listWorktrees(projectDir);
	if (entries === undefined)
		return 'its worktree was removed, but whether its branch is in use could not be read';
	if (entries.some((entry) => entry.branch === `refs/heads/${branch}`))
		return 'its worktree was removed, but another worktree has the branch checked out';
	const deleted = await gitTimed(projectDir, ['update-ref', '-d', `refs/heads/${branch}`, tip]);
	if (deleted.code === 0) return null;
	return 'its worktree was removed, but git would not delete the branch at the commit that was checked';
}

/** Why `git worktree remove` failed: a refusal only when git's message is one it gives before
 * deleting anything and the checkout is still the one kept; anything else is partial. */
async function removalFailed(
	projectDir: string,
	worktree: WorktreePlan,
	kept: Snapshot,
	failed: { code: null | number; stderr: string },
): Promise<{ kind: 'kept' | 'partial'; reason: string }> {
	if (failed.code === null)
		return {
			kind: 'partial',
			reason: `git overran its deadline while removing it; ${PART_MAY_BE_DELETED}`,
		};
	const said = failed.stderr.replace(/\s+/g, ' ').slice(0, 400) || 'no message';
	const intact =
		refusedBeforeDeleting(failed.stderr) &&
		(await changedSinceKeep(projectDir, worktree, kept)) === null;
	return intact
		? { kind: 'kept', reason: `git refused to remove it (${said})` }
		: {
				kind: 'partial',
				reason: `git stopped while removing it (${said}); ${PART_MAY_BE_DELETED}`,
			};
}

/** The one deleting git call, `git worktree remove --force`; tests replace it to force git's
 * failure modes (a message that isn't a refusal, an overrun, a throw). */
export type RemoveWorktree = (projectDir: string, dir: string) => Promise<GitTimedResult>;

function removeWorktree(projectDir: string, dir: string): Promise<GitTimedResult> {
	return gitTimed(projectDir, [...worktreeRemoveArgs, '--force', dir]);
}

export async function tearDown(
	projectDir: string,
	worktree: WorktreePlan,
	run: { records: readonly string[]; runId: string },
	remove: RemoveWorktree = removeWorktree,
): Promise<Teardown> {
	const keep = await keepRunWork(
		worktree.dir,
		{
			branch: worktree.branch,
			keptAt: new Date().toISOString(),
			records: [...run.records],
			runId: run.runId,
			worktree: worktree.dir,
		},
		{ base: worktree.baseSha, dir: projectDir, ref: worktree.target },
	);
	if (keep.kind === 'refused') return { kind: 'kept', reason: keep.reason };
	const kept = keep.kind === 'kept' ? keep.kept : undefined;
	// Nothing has been removed before the removal call, so a failure up to it keeps everything;
	// from that call on, anything that goes wrong may have removed part, so it is partial.
	const changed = await changedSinceKeep(projectDir, worktree, keep.snapshot).catch(
		(err: unknown) => `it could not be checked again before removal (${errorText(err)})`,
	);
	if (changed !== null) return { kept, kind: 'kept', reason: changed };
	const outcome = await removeThenDeleteBranch(projectDir, worktree, keep.snapshot, remove).catch(
		(err: unknown) => ({
			kind: 'partial' as const,
			reason: `removing it failed with an error (${errorText(err)}); ${PART_MAY_BE_DELETED}`,
		}),
	);
	return { kept, ...outcome };
}

/** The removal and the branch delete, from the first call that may delete anything. */
async function removeThenDeleteBranch(
	projectDir: string,
	worktree: WorktreePlan,
	kept: Snapshot,
	remove: RemoveWorktree,
): Promise<{ kind: 'kept' | 'partial'; reason: string } | { kind: 'removed' }> {
	const removed = await remove(projectDir, worktree.dir);
	if (removed.code !== 0) return removalFailed(projectDir, worktree, kept, removed);
	const branchLeft = await deleteBranchAtTip(projectDir, worktree.branch, kept.head);
	return branchLeft === null ? { kind: 'removed' } : { kind: 'partial', reason: branchLeft };
}
