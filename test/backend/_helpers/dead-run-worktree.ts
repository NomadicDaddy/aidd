import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { testTempDir } from '../../_helpers/temp.ts';

/** A dead run's branch, as the orphan-reaper tests record it. */
export const BRANCH = 'aidd/run-dead1';

/** Run git in `cwd`, failing the test on a non-zero exit. */
export function git(cwd: string, ...args: string[]): string {
	const r = Bun.spawnSync(
		['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
		{
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		},
	);
	if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString()}`);
	return r.stdout.toString().trim();
}

/** A project that ignores .aidd, with a run worktree on its own branch at main's tip. */
export async function deadRun(): Promise<{ project: string; root: string; worktree: string }> {
	const root = await testTempDir('aidd-reap-keeps-');
	const project = join(root, 'project');
	await mkdir(project, { recursive: true });
	git(project, 'init', '-q', '-b', 'main');
	await writeFile(join(project, '.gitignore'), '.aidd/\n');
	git(project, 'add', '.');
	git(project, 'commit', '-q', '-m', 'base');
	const worktree = join(root, 'wt', 'dead1');
	git(project, 'worktree', 'add', '-q', '-b', BRANCH, worktree);
	return { project, root, worktree };
}

/** Write one iteration file under `dir`'s .aidd/iterations. */
export async function iterationFile(dir: string, name: string, body: string): Promise<void> {
	await mkdir(join(dir, '.aidd', 'iterations'), { recursive: true });
	await writeFile(join(dir, '.aidd', 'iterations', name), body);
}

export function branchExists(project: string): boolean {
	return git(project, 'branch', '--list', BRANCH) !== '';
}
