// The git reads and writes `aidd land` makes. Reads run with GIT_OPTIONAL_LOCKS=0 and never use
// `git write-tree`, so a check (and the facts recovery reads) can't write objects or refresh the
// index: a candidate tree is compared with `git diff-index --cached --quiet <tree>` instead.

import { gitExecutable } from 'aidd-shared/lib/executables';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';

export interface GitResult {
	code: number;
	stderr: string;
	stdout: string;
}

async function spawnGit(dir: string, args: string[], probe: boolean): Promise<GitResult> {
	const env = buildProjectCommandEnv();
	if (probe) env['GIT_OPTIONAL_LOCKS'] = '0';
	try {
		const proc = Bun.spawn([gitExecutable(), '-C', dir, ...args], {
			env,
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		const [stdout, stderr] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		return { code: await proc.exited, stderr: stderr.trim(), stdout };
	} catch (err) {
		return { code: -1, stderr: err instanceof Error ? err.message : String(err), stdout: '' };
	}
}

/** A read that must not write: optional locks off. */
export function probeGit(dir: string, args: string[]): Promise<GitResult> {
	return spawnGit(dir, args, true);
}

/** A step that changes the checkout, a ref or a worktree. */
export function changeGit(dir: string, args: string[]): Promise<GitResult> {
	return spawnGit(dir, args, false);
}

async function probeLine(dir: string, args: string[]): Promise<string | undefined> {
	const result = await probeGit(dir, args);
	return result.code === 0 ? result.stdout.trim() : undefined;
}

/** The checked-out branch ref (`refs/heads/main`), or undefined when detached or unreadable. */
export function checkedOutRef(dir: string): Promise<string | undefined> {
	return probeLine(dir, ['symbolic-ref', '-q', 'HEAD']);
}

/** The commit a ref or revision names, or undefined when it doesn't resolve. */
export function commitOf(dir: string, rev: string): Promise<string | undefined> {
	return probeLine(dir, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]);
}

/** The commit of the branch with exactly this ref name. Undefined for every other way to write one,
 * such as another case, a revision of it (`^0`) or an alias that points at another branch. */
export async function branchCommit(dir: string, ref: string): Promise<string | undefined> {
	const format = '--format=%(refname) %(objectname) %(symref)';
	const listed = await probeLine(dir, ['for-each-ref', format, '--', ref]);
	const [name, commit, ...more] = (listed ?? '').split(/\s+/);
	return name === ref && more.length === 0 ? commit : undefined;
}

/** The tree a commit names, or undefined when it doesn't resolve. */
export function treeOf(dir: string, commit: string): Promise<string | undefined> {
	return probeLine(dir, ['rev-parse', '--verify', '-q', `${commit}^{tree}`]);
}

/** Whether `ancestor` is an ancestor of (or equal to) `descendant`; undefined when git can't say. */
export async function isAncestor(
	dir: string,
	ancestor: string,
	descendant: string,
): Promise<boolean | undefined> {
	const { code } = await probeGit(dir, ['merge-base', '--is-ancestor', ancestor, descendant]);
	if (code === 0) return true;
	return code === 1 ? false : undefined;
}

/** Whether the index holds exactly `tree`; undefined when git can't say. */
export async function indexMatches(dir: string, tree: string): Promise<boolean | undefined> {
	const { code } = await probeGit(dir, ['diff-index', '--cached', '--quiet', tree, '--']);
	if (code === 0) return true;
	return code === 1 ? false : undefined;
}

/** Whether the working tree matches the index, with no untracked file outside the ignore rules;
 * undefined when git can't say. Read from status's second column (work tree against index), not
 * `git diff`: diff rewrites a stale index on exit even with GIT_OPTIONAL_LOCKS=0, and status
 * honours it. A staged difference (first column) is expected between read-tree and update-ref. */
export async function workTreeMatchesIndex(dir: string): Promise<boolean | undefined> {
	const lines = await statusLines(dir);
	return lines?.every((line) => line[1] === ' ' && !line.startsWith('??'));
}

/** `git status --porcelain` lines, or undefined when unreadable. */
export async function statusLines(dir: string): Promise<string[] | undefined> {
	const result = await probeGit(dir, ['status', '--porcelain=v1', '--untracked-files=normal']);
	if (result.code !== 0) return undefined;
	return result.stdout.split(/\r?\n/).filter((line) => line.trim() !== '');
}
