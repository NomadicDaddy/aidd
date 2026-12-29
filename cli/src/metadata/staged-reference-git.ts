import { gitExecutable } from 'aidd-shared/lib/executables';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';
import { isAbsolute, join } from 'node:path';

// The git reads staging needs about a project's repository: where it is, which staged targets it
// already tracks or holds edits for, and which of them its effective ignore rules would still show
// to `git add`. Each read reports its own exit status, because `git check-ignore` exits 1 for "none
// ignored", which is an answer here, not a failure.

const PATHS_PER_COMMAND = 100;
const RUN_BRANCH = 'aidd/run-';

export interface RepoLayout {
	/** The repository's common git dir, absolute (shared by every worktree). */
	commonDir: string;
	/** The common dir's info/exclude, absolute. */
	excludeFile: string;
	/** The project's path below the repository root, with a trailing slash, or '' at the root. */
	prefix: string;
	/** The repository root, absolute. */
	root: string;
}

export interface VisibleTarget {
	/** Repository-relative path. */
	path: string;
	/** The rule that leaves it visible, as `source:line:pattern`, or '' when no rule matches. */
	rule: string;
}

async function git(
	cwd: string,
	args: string[],
	stdin?: string,
): Promise<{ code: number; stdout: string }> {
	const proc = Bun.spawn([gitExecutable(), '-C', cwd, ...args], {
		env: buildProjectCommandEnv(),
		stderr: 'pipe',
		stdin: stdin === undefined ? 'ignore' : new Blob([stdin]),
		stdout: 'pipe',
		windowsHide: true,
	});
	const stdout = await new Response(proc.stdout).text();
	return { code: await proc.exited, stdout };
}

/** The project's repository, or undefined when it isn't in one (or git can't be run). */
export async function repoLayout(projectDir: string): Promise<RepoLayout | undefined> {
	const read = await git(projectDir, [
		'rev-parse',
		'--show-toplevel',
		'--show-prefix',
		'--git-common-dir',
	]).catch(() => undefined);
	if (read === undefined || read.code !== 0) return undefined;
	const [root, prefixLine, common] = read.stdout.split(/\r?\n/u);
	if (!root || common === undefined) return undefined;
	const commonDir = isAbsolute(common) ? common : join(projectDir, common);
	return {
		commonDir,
		excludeFile: join(commonDir, 'info', 'exclude'),
		prefix: prefixLine ?? '',
		root,
	};
}

/** Which of these repository paths the index tracks. */
export async function trackedPaths(root: string, paths: string[]): Promise<Set<string>> {
	const tracked = new Set<string>();
	// In batches, because a shared directory can name more files than one command line holds.
	for (let index = 0; index < paths.length; index += PATHS_PER_COMMAND) {
		const batch = paths.slice(index, index + PATHS_PER_COMMAND);
		const read = await git(root, ['ls-files', '-z', '--', ...batch]);
		if (read.code !== 0) throw new Error(`git ls-files failed (exit ${read.code}) in ${root}`);
		for (const path of read.stdout.split('\0').filter(Boolean)) tracked.add(path);
	}
	return tracked;
}

/** The roots of the repository's checkouts, without the worktrees aidd made for its own runs. */
export async function personCheckouts(root: string): Promise<string[]> {
	const read = await git(root, ['worktree', 'list', '--porcelain', '-z']);
	if (read.code !== 0) throw new Error(`git worktree list failed (exit ${read.code}) in ${root}`);
	return read.stdout
		.split('\0\0')
		.map((entry) => entry.split('\0'))
		.filter(
			(lines) => !lines.some((line) => line.startsWith(`branch refs/heads/${RUN_BRANCH}`)),
		)
		.flatMap((lines) => lines.filter((line) => line.startsWith('worktree ')))
		.map((line) => line.slice('worktree '.length));
}

/** Which of these tracked paths have an edit in the working tree or the index. */
export async function pendingPaths(root: string, paths: string[]): Promise<Set<string>> {
	if (paths.length === 0) return new Set();
	const read = await git(root, ['status', '--porcelain=v1', '-z', '--', ...paths]);
	if (read.code !== 0) throw new Error(`git status failed (exit ${read.code}) in ${root}`);
	return new Set(
		read.stdout
			.split('\0')
			.filter((entry) => entry.length > 3)
			.map((entry) => entry.slice(3)),
	);
}

/**
 * The paths the repository's effective ignore rules leave visible to `git add`: no rule matches, or
 * the matching rule is a negation such as `!.aidd/docs/`. Read with `check-ignore --no-index`, so a
 * path's tracked state doesn't hide the answer.
 */
export async function visibleTargets(root: string, paths: string[]): Promise<VisibleTarget[]> {
	if (paths.length === 0) return [];
	const read = await git(
		root,
		['check-ignore', '--no-index', '--verbose', '--non-matching', '--stdin', '-z'],
		`${paths.join('\0')}\0`,
	);
	if (read.code !== 0 && read.code !== 1) {
		throw new Error(`git check-ignore failed (exit ${read.code}) in ${root}`);
	}
	return parseVisible(read.stdout);
}

/** check-ignore's -z --verbose --non-matching records: source, line, pattern and path per path. */
function parseVisible(stdout: string): VisibleTarget[] {
	const fields = stdout.split('\0');
	const visible: VisibleTarget[] = [];
	for (let index = 0; index + 3 < fields.length; index += 4) {
		const [source, line, pattern, path] = fields.slice(index, index + 4) as [
			string,
			string,
			string,
			string,
		];
		if (pattern === '') visible.push({ path, rule: '' });
		else if (pattern.startsWith('!'))
			visible.push({ path, rule: `${source}:${line}:${pattern}` });
	}
	return visible;
}
