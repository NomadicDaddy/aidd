/**
 * What the orphan sweeper must know before it deletes a dead run's worktree and branch
 * (audit-git-destructive-safety-1792505776). A check that cannot answer (git missing, a deadline
 * passed, a folder that can't be read) is a reason to keep the worktree: deleting is the one step
 * here that can't be undone.
 */
import { boundedGitProbe } from 'aidd-shared/run-provenance-resolve';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export const KEPT_FOREIGN = 'it is not a linked worktree of this project';
export const KEPT_UNCOMMITTED = 'it has uncommitted changes';
export const KEPT_UNMERGED = "its commits are not in the project's HEAD";
export const KEPT_UNCHECKED = 'its work could not be checked';

/** Where a dead run's checkout stands, from `git worktree list --porcelain` in the project. */
export type LinkedWorktree =
	{ head: null | string; kind: 'linked' } | { kind: 'absent' } | { kind: 'kept'; reason: string };

function normalPath(path: string): string {
	const slashed = resolve(path).replaceAll('\\', '/').replace(/\/+$/, '');
	return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/**
 * Whether `worktreePath` is one of the project's linked worktrees (never its main one), and the
 * commit it has checked out. A folder there that git doesn't list as linked is kept untouched.
 * @param projectPath - The project's canonical checkout.
 * @param worktreePath - The run's worktree.
 * @param timeoutMs - The probe's deadline.
 * @returns Linked with its HEAD, absent when there is nothing there, or kept with the reason.
 */
export async function linkedWorktree(
	projectPath: string,
	worktreePath: string,
	timeoutMs: number,
): Promise<LinkedWorktree> {
	const listed = await boundedGitProbe(
		['worktree', 'list', '--porcelain'],
		projectPath,
		timeoutMs,
	);
	if (listed.exitCode !== 0) return { kind: 'kept', reason: KEPT_UNCHECKED };
	const wanted = `worktree ${normalPath(worktreePath)}`;
	const entry = listed.stdout
		.split(/\r?\n\r?\n/)
		.slice(1)
		.map((block) => block.split(/\r?\n/))
		.find((lines) =>
			lines.some(
				(l) => l.startsWith('worktree ') && `worktree ${normalPath(l.slice(9))}` === wanted,
			),
		);
	if (entry) {
		const head = entry.find((l) => l.startsWith('HEAD '))?.slice(5) ?? null;
		return { head, kind: 'linked' };
	}
	return existsSync(worktreePath) ? { kind: 'kept', reason: KEPT_FOREIGN } : { kind: 'absent' };
}

/**
 * Uncommitted or untracked files in the checkout. A checkout that is already gone has none.
 * @param worktreePath - The run's worktree.
 * @param timeoutMs - The probe's deadline.
 * @returns Null when it is clean or gone, else why it is kept.
 */
export async function uncommittedWork(
	worktreePath: string,
	timeoutMs: number,
): Promise<null | string> {
	if (!existsSync(worktreePath)) return null;
	const status = await boundedGitProbe(
		['status', '--porcelain', '--untracked-files=all'],
		worktreePath,
		timeoutMs,
	);
	if (status.exitCode !== 0) return KEPT_UNCHECKED;
	return status.stdout.trim() === '' ? null : KEPT_UNCOMMITTED;
}

/**
 * The commit a branch points at: null when the branch doesn't exist, undefined when git can't
 * say. for-each-ref exits 0 either way, so a failed probe can't pass for a missing branch.
 * @param projectPath - The project's canonical checkout.
 * @param branch - The branch, without refs/heads/.
 * @param timeoutMs - The probe's deadline.
 * @returns The commit, null, or undefined.
 */
export async function branchTip(
	projectPath: string,
	branch: string,
	timeoutMs: number,
): Promise<null | string | undefined> {
	const ref = await boundedGitProbe(
		['for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`],
		projectPath,
		timeoutMs,
	);
	if (ref.exitCode !== 0) return undefined;
	return ref.stdout.trim() || null;
}

/**
 * Whether a commit is in the project's HEAD.
 * @param projectPath - The project's canonical checkout.
 * @param tip - The commit.
 * @param timeoutMs - The probe's deadline.
 * @returns Null when it is, else why the worktree is kept.
 */
export async function unmergedTip(
	projectPath: string,
	tip: string,
	timeoutMs: number,
): Promise<null | string> {
	const ancestor = await boundedGitProbe(
		['merge-base', '--is-ancestor', tip, 'HEAD'],
		projectPath,
		timeoutMs,
	);
	if (ancestor.exitCode === 0) return null;
	return ancestor.exitCode === 1 ? KEPT_UNMERGED : KEPT_UNCHECKED;
}
