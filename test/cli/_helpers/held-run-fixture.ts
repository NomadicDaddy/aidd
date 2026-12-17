// A project with one run held for review: a main branch with `.aidd` ignored, the run's worktree
// on `aidd/run-<id>` with one commit beyond base, locked with the hold reason, and the run ledger's
// held pin, exactly as finalizeHeldWorktree leaves them.

import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { HeldRunPin } from '../../../shared/src/runs/held-runs.ts';

import { createRunWorktree } from '../../../cli/src/orchestrator/run/worktree-manager.ts';
import { HOLD_LOCK_REASON_PREFIX } from '../../../cli/src/orchestrator/run/worktree-removal.ts';
import { testTempDir } from '../../_helpers/temp.ts';

export async function git(cwd: string, args: string[]): Promise<string> {
	const proc = Bun.spawn(['git', '-C', cwd, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr || stdout}`);
	return stdout.trim();
}

export async function commitFile(dir: string, name: string, contents: string): Promise<string> {
	await mkdir(join(dir, name, '..'), { recursive: true });
	await writeFile(join(dir, name), contents);
	await git(dir, ['add', '--', name]);
	await git(dir, ['commit', '-m', `add ${name}`]);
	return git(dir, ['rev-parse', 'HEAD']);
}

/** A git project with one commit on main and `.aidd/` ignored. */
export async function initProject(root: string): Promise<string> {
	const projectDir = join(root, 'project');
	await mkdir(projectDir, { recursive: true });
	await git(projectDir, ['init', '-b', 'main']);
	await appendFile(
		join(projectDir, '.git', 'config'),
		'[user]\n\temail = test@aidd.local\n\tname = aidd test\n',
	);
	await writeFile(join(projectDir, 'file.txt'), 'base\n');
	await git(projectDir, ['add', '--', 'file.txt']);
	await commitFile(projectDir, '.gitignore', '.aidd/\n');
	return projectDir;
}

export interface HeldRunFixture {
	pin: HeldRunPin;
	projectDir: string;
	root: string;
}

/** A project with a held run whose branch carries one commit (`held.txt`). */
export async function makeHeldRun(
	runId = 'held1',
	options: { guarded?: string[] } = {},
): Promise<HeldRunFixture> {
	const root = await testTempDir('aidd-land-');
	const projectDir = await initProject(root);
	const worktree = await createRunWorktree(projectDir, runId, { baseDir: join(root, 'wt') });
	if (worktree === null) throw new Error('the fixture worktree was not created');
	const head = await commitFile(worktree.dir, 'held.txt', 'held work\n');
	const reason = `${HOLD_LOCK_REASON_PREFIX} (run ${runId}, ${worktree.branch})`;
	await git(projectDir, ['worktree', 'lock', '--reason', reason, worktree.dir]);
	const pin: HeldRunPin = {
		base: worktree.baseSha,
		branch: worktree.branch,
		dir: worktree.dir,
		guarded: options.guarded ?? [],
		head,
		runId,
	};
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	const line = {
		runId,
		stopReason: 'held_for_review',
		worktree: { ...pin, mergeStatus: 'held' },
	};
	await appendFile(join(projectDir, '.aidd', 'runs.jsonl'), `${JSON.stringify(line)}\n`);
	return { pin, projectDir, root };
}
