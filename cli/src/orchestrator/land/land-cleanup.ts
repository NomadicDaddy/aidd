// Cleanup after a landing, last and only of what is provably the run's own. The worktree goes only
// when git's registration at the pinned path is this held run's: on its branch, at the landed head,
// locked with its hold reason, and clean. The branch goes only through a ref-checked delete at
// that head, once no worktree has it checked out, wherever that worktree now is. Anything else is
// kept and reported. A kept item never undoes the landing. The run's restore points
// (refs/aidd-checkpoints/<run>/) go with its worktree, and stay with one that is kept.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { hiddenRunFiles } from 'aidd-shared/git/shared-copy-list';
import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { worktreeRemoveArgs } from 'aidd-shared/lib/git-worktree-remove';
import { sourceChanges } from 'aidd-shared/runs/held-branch';
import { removeHeldPinFile } from 'aidd-shared/runs/held-pin-file';
import { changeGit, commitOf, probeGit, statusLines } from 'aidd-shared/runs/land-git';
import { journalPath, removeJournal } from 'aidd-shared/runs/land-journal';
import { existsSync } from 'node:fs';

import { TEARDOWN_STEP_TIMEOUT_MS } from '../run/git-timed.ts';
import { parseWorktreeList, type WorktreeEntry } from '../run/worktree-list.ts';
import { holdLockReason, pruneCheckpointRefs } from '../run/worktree-removal.ts';

async function registrations(projectDir: string): Promise<undefined | WorktreeEntry[]> {
	const listing = await probeGit(projectDir, ['worktree', 'list', '--porcelain']);
	return listing.code === 0 ? parseWorktreeList(listing.stdout) : undefined;
}

// Why the registration at the pinned path isn't provably this held run's worktree.
function identityGap(entry: WorktreeEntry, pin: HeldRunPin): string | undefined {
	if (entry.branch !== `refs/heads/${pin.branch}`)
		return `it is on ${entry.branch ?? 'a detached HEAD'}, not ${pin.branch}`;
	if (entry.head !== pin.head)
		return `its HEAD is ${entry.head ?? 'unreadable'}, not the landed ${pin.head}`;
	if (entry.lockReason !== holdLockReason(pin.runId, pin.branch))
		return 'it is not locked as this held run';
	return undefined;
}

async function hiddenGap(dir: string): Promise<string | undefined> {
	const hidden = await hiddenRunFiles(dir, TEARDOWN_STEP_TIMEOUT_MS).catch(() => undefined);
	if (hidden === undefined) return 'its hidden files could not be checked';
	return hidden.length > 0
		? `the run left ${hidden.join(', ')} there, which git status doesn't show`
		: undefined;
}

async function cleanGap(dir: string): Promise<string | undefined> {
	const status = await statusLines(dir);
	if (status === undefined) return 'its status could not be read';
	return status.length > 0 ? `it has ${status.length} uncommitted change(s)` : hiddenGap(dir);
}

// Whether the pinned path is this held run's worktree or gone, or why it's neither.
async function findOwn(
	projectDir: string,
	pin: HeldRunPin,
): Promise<'gone' | 'own' | { gap: string }> {
	const listed = await registrations(projectDir);
	if (listed === undefined) return { gap: "the worktree list can't be read" };
	const entry = listed.find(({ path }) => path === comparablePath(pin.dir));
	if (entry === undefined)
		return existsSync(pin.dir) ? { gap: 'git does not list it as a worktree' } : 'gone';
	const gap = identityGap(entry, pin);
	return gap === undefined ? 'own' : { gap };
}

/** Why closing the hold would lose something in its worktree, or undefined. Its `.aidd` was published
 * with the hold, so changes there don't count. */
export async function worktreeBlock(
	projectDir: string,
	pin: HeldRunPin,
): Promise<string | undefined> {
	const found = await findOwn(projectDir, pin);
	if (found === 'gone') return undefined;
	if (found !== 'own') return found.gap;
	const status = await statusLines(pin.dir);
	if (status === undefined) return 'its status could not be read';
	const changes = sourceChanges(status.join('\n')).map((line) => line.slice(3));
	return changes.length > 0
		? `it has uncommitted changes: ${changes.join(', ')}`
		: hiddenGap(pin.dir);
}

/** Remove the run's worktree when it is provably its own; the line to report and whether it's gone. */
async function removeWorktree(projectDir: string, pin: HeldRunPin): Promise<[string, boolean]> {
	const found = await findOwn(projectDir, pin);
	if (found === 'gone') return [`worktree ${pin.dir} was already gone`, true];
	const keep = found === 'own' ? await cleanGap(pin.dir) : found.gap;
	if (keep !== undefined) return [`kept worktree ${pin.dir}: ${keep}`, false];
	await changeGit(projectDir, ['worktree', 'unlock', pin.dir]);
	const removed = await changeGit(projectDir, [...worktreeRemoveArgs, pin.dir]);
	if (removed.code === 0) return [`removed worktree ${pin.dir}`, true];
	// Put the lock back, so nothing else removes what this couldn't.
	const reason = holdLockReason(pin.runId, pin.branch);
	await changeGit(projectDir, ['worktree', 'lock', '--reason', reason, pin.dir]);
	return [`kept worktree ${pin.dir}: git worktree remove failed (${removed.stderr})`, false];
}

// A branch any worktree still has checked out stays, even when the pinned directory is gone.
async function checkedOutAt(projectDir: string, branch: string): Promise<string | undefined> {
	const listed = await registrations(projectDir);
	if (listed === undefined) return "the worktree list can't be read";
	const holder = listed.find((entry) => entry.branch === `refs/heads/${branch}`);
	return holder === undefined ? undefined : `it is checked out in ${holder.path}`;
}

async function deleteBranch(projectDir: string, pin: HeldRunPin): Promise<string> {
	const ref = `refs/heads/${pin.branch}`;
	const tip = await commitOf(projectDir, ref);
	if (tip === undefined) return `branch ${pin.branch} was already gone`;
	if (tip !== pin.head) return `kept branch ${pin.branch}: it moved to ${tip}`;
	const held = await checkedOutAt(projectDir, pin.branch);
	if (held !== undefined) return `kept branch ${pin.branch}: ${held}`;
	const deleted = await changeGit(projectDir, ['update-ref', '-d', ref, pin.head]);
	return deleted.code === 0
		? `deleted branch ${pin.branch}`
		: `kept branch ${pin.branch}: ${deleted.stderr}`;
}

/** Clean up after a landing; one line per item, each saying what was removed or kept and why. */
export async function cleanUpLanding(projectDir: string, pin: HeldRunPin): Promise<string[]> {
	const [worktreeLine, worktreeGone] = await removeWorktree(projectDir, pin);
	if (!worktreeGone) return [worktreeLine, `kept branch ${pin.branch}: its worktree is kept`];
	await pruneCheckpointRefs(projectDir, pin.runId);
	return [worktreeLine, await deleteBranch(projectDir, pin)];
}

/** Clean up, then drop the journal and the pin file: the landing is recorded, so nothing is left that
 * a later land could misread. */
export async function finishCleanup(projectDir: string, pin: HeldRunPin): Promise<string[]> {
	const cleanup = await cleanUpLanding(projectDir, pin);
	const path = await journalPath(projectDir, pin.runId);
	if (path !== undefined) await removeJournal(path);
	await removeHeldPinFile(projectDir, pin.runId);
	return cleanup;
}
