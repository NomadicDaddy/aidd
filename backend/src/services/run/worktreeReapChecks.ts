/**
 * What the orphan sweeper must know before it deletes a dead run's worktree and branch
 * (audit-git-destructive-safety-1792505776). A check that cannot answer (git missing, a deadline
 * passed, a folder that can't be read) is a reason to keep the worktree: deleting is the one step
 * here that can't be undone.
 */
import { hiddenRunFiles } from 'aidd-shared/git/shared-copy-list';
import { boundedGitProbe } from 'aidd-shared/run-provenance-resolve';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export const KEPT_FOREIGN = 'it is not a linked worktree of this project';
export const KEPT_UNCOMMITTED = 'it has uncommitted changes';
export const KEPT_UNMERGED = "its commits are not in the project's HEAD";
export const KEPT_UNCHECKED = 'its work could not be checked';

/** Where a dead run's checkout stands, from `git worktree list --porcelain` in the project. */
export type LinkedWorktree =
	{ head: string; kind: 'linked' } | { kind: 'absent' } | { kind: 'kept'; reason: string };

function normalPath(path: string): string {
	const slashed = resolve(path).replaceAll('\\', '/').replace(/\/+$/, '');
	return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/**
 * The project's worktrees from `git worktree list --porcelain`, one array of lines each, its main
 * worktree first.
 * @param projectPath - The project's canonical checkout.
 * @param timeoutMs - The probe's deadline.
 * @returns The entries, or null when git can't list them.
 */
async function worktreeEntries(projectPath: string, timeoutMs: number): Promise<null | string[][]> {
	const listed = await boundedGitProbe(
		['worktree', 'list', '--porcelain'],
		projectPath,
		timeoutMs,
	);
	if (listed.exitCode !== 0) return null;
	return listed.stdout
		.split(/\r?\n\r?\n/)
		.map((block) => block.split(/\r?\n/))
		.filter((lines) => lines[0]?.startsWith('worktree '));
}

/**
 * Whether `worktreePath` is one of the project's linked worktrees (never its main one), and the
 * commit it has checked out. A folder there that git doesn't list as linked is kept untouched.
 * @param projectPath - The project's canonical checkout.
 * @param worktreePath - The run's worktree.
 * @param timeoutMs - The probe's deadline.
 * @returns Linked with its HEAD, absent when there is nothing there, or kept with the reason (a
 *   linked entry whose HEAD git doesn't give is kept: what it holds can't be checked).
 */
export async function linkedWorktree(
	projectPath: string,
	worktreePath: string,
	timeoutMs: number,
): Promise<LinkedWorktree> {
	const entries = await worktreeEntries(projectPath, timeoutMs);
	if (entries === null) return { kind: 'kept', reason: KEPT_UNCHECKED };
	const wanted = normalPath(worktreePath);
	const entry = entries.slice(1).find((lines) => normalPath(lines[0]?.slice(9) ?? '') === wanted);
	if (entry) {
		const head = entry.find((l) => l.startsWith('HEAD '))?.slice(5);
		return head ? { head, kind: 'linked' } : { kind: 'kept', reason: KEPT_UNCHECKED };
	}
	return existsSync(worktreePath) ? { kind: 'kept', reason: KEPT_FOREIGN } : { kind: 'absent' };
}

/**
 * Whether any of the project's worktrees, its main one included, has `branch` checked out.
 * @param projectPath - The project's canonical checkout.
 * @param branch - The branch, without refs/heads/.
 * @param timeoutMs - The probe's deadline.
 * @returns True or false, or undefined when git can't list the worktrees.
 */
export async function branchCheckedOut(
	projectPath: string,
	branch: string,
	timeoutMs: number,
): Promise<boolean | undefined> {
	const entries = await worktreeEntries(projectPath, timeoutMs);
	if (entries === null) return undefined;
	return entries.some((lines) => lines.includes(`branch refs/heads/${branch}`));
}

/**
 * Uncommitted or untracked files in the checkout, also those a shared copy's line hides from git.
 * A checkout that is already gone has none.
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
	if (status.stdout.trim() !== '') return KEPT_UNCOMMITTED;
	const hidden = await hiddenRunFiles(worktreePath, timeoutMs).catch(() => undefined);
	if (hidden === undefined) return KEPT_UNCHECKED;
	return hidden.length === 0 ? null : KEPT_UNCOMMITTED;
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
