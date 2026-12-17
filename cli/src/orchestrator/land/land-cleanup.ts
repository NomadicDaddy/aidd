// Cleanup after a landing, last and only of what is provably the run's own: the worktree is
// unlocked and removed only when it is clean and still at the landed head, and the branch is
// deleted only through a ref-checked delete at that head, once its worktree is gone. Anything else
// is kept and reported. A kept item never undoes the landing.

import type { HeldRunPin } from 'aidd-shared/runs/held-runs';

import { existsSync } from 'node:fs';

import { HOLD_LOCK_REASON_PREFIX } from '../run/worktree-removal.ts';
import { changeGit, commitOf, statusLines } from './land-git.ts';

async function worktreeKeepReason(pin: HeldRunPin): Promise<string | undefined> {
	const head = await commitOf(pin.dir, 'HEAD');
	if (head !== pin.head) return `its HEAD is ${head ?? 'unreadable'}, not the landed ${pin.head}`;
	const status = await statusLines(pin.dir);
	if (status === undefined) return 'its status could not be read';
	return status.length > 0 ? `it has ${status.length} uncommitted change(s)` : undefined;
}

/** Remove the run's worktree when it is provably its own; the line to report and whether it's gone. */
async function removeWorktree(projectDir: string, pin: HeldRunPin): Promise<[string, boolean]> {
	if (!existsSync(pin.dir)) return [`worktree ${pin.dir} was already gone`, true];
	const keep = await worktreeKeepReason(pin);
	if (keep !== undefined) return [`kept worktree ${pin.dir}: ${keep}`, false];
	await changeGit(projectDir, ['worktree', 'unlock', pin.dir]);
	const removed = await changeGit(projectDir, [
		'-c',
		'core.longpaths=true',
		'worktree',
		'remove',
		pin.dir,
	]);
	if (removed.code === 0) return [`removed worktree ${pin.dir}`, true];
	// Put the lock back, so nothing else removes what this couldn't.
	const reason = `${HOLD_LOCK_REASON_PREFIX} (run ${pin.runId}, ${pin.branch})`;
	await changeGit(projectDir, ['worktree', 'lock', '--reason', reason, pin.dir]);
	return [`kept worktree ${pin.dir}: git worktree remove failed (${removed.stderr})`, false];
}

async function deleteBranch(projectDir: string, pin: HeldRunPin): Promise<string> {
	const ref = `refs/heads/${pin.branch}`;
	const tip = await commitOf(projectDir, ref);
	if (tip === undefined) return `branch ${pin.branch} was already gone`;
	if (tip !== pin.head) return `kept branch ${pin.branch}: it moved to ${tip}`;
	const deleted = await changeGit(projectDir, ['update-ref', '-d', ref, pin.head]);
	return deleted.code === 0
		? `deleted branch ${pin.branch}`
		: `kept branch ${pin.branch}: ${deleted.stderr}`;
}

/** Clean up after a landing; one line per item, each saying what was removed or kept and why. */
export async function cleanUpLanding(projectDir: string, pin: HeldRunPin): Promise<string[]> {
	const [worktreeLine, worktreeGone] = await removeWorktree(projectDir, pin);
	if (!worktreeGone) return [worktreeLine, `kept branch ${pin.branch}: its worktree is kept`];
	return [worktreeLine, await deleteBranch(projectDir, pin)];
}
