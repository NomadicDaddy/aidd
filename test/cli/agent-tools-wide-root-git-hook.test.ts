import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { executeTool } from 'aidd-shared/agent/tools/index';
import {
	WIDE_ROOT_GUARD_UNAVAILABLE,
	wideRootGitEnv,
} from 'aidd-shared/agent/tools/shell-wide-root-env';

import { testTempDir } from '../_helpers/temp.ts';

// The shell policy reads only the command it is given. A program that command starts can run git
// itself, so a no-project run's git processes carry a reference-transaction hook that refuses any
// branch, tag or HEAD update outside the run's own repository (#100849, #65722; criterion 4).

function git(repo: string, ...rest: string[]): string {
	const result = spawnSync('git', ['-C', repo, ...rest], { encoding: 'utf8', windowsHide: true });
	return result.stdout.trim();
}

async function realFleet(): Promise<{ app: string; root: string; run: string }> {
	const root = await testTempDir('aidd-wide-root-hook-');
	const run = join(root, 'aidd', 'data', 'scheduled-no-project');
	const app = join(root, 'lockstep');
	for (const repo of [run, app]) {
		await mkdir(repo, { recursive: true });
		git(repo, 'init', '-q');
		git(
			repo,
			'-c',
			'user.name=t',
			'-c',
			'user.email=t@t',
			'commit',
			'-q',
			'--allow-empty',
			'-m',
			'init',
		);
	}
	// A program the run writes and starts, which runs git where it is told to.
	const child = [
		'const [repo] = process.argv.slice(2);',
		"const id = ['-c', 'user.name=t', '-c', 'user.email=t@t'];",
		"const r = Bun.spawnSync(['git', '-C', repo, ...id, 'commit', '--allow-empty', '-m', 'child']);",
		"console.log('child git exit', r.exitCode, r.stderr.toString());",
	].join('\n');
	await writeFile(join(run, 'child.ts'), `${child}\n`);
	return { app, root, run };
}

async function bash(command: string, run: string, root: string): Promise<string> {
	return executeTool('bash', JSON.stringify({ command }), run, false, undefined, root);
}

describe('git started by a program the run runs, under a wider root', () => {
	test('a commit in another repository is refused at the ref update', async () => {
		const { app, root, run } = await realFleet();
		const before = git(app, 'rev-parse', 'HEAD');
		const output = await bash('bun child.ts ../../../lockstep', run, root);
		expect(output).toContain('child git exit 128');
		expect(output).toContain('refused a ref update');
		expect(git(app, 'rev-parse', 'HEAD')).toBe(before);
	}, 30_000);

	test('the run’s own repository still commits, and other repositories can still be read', async () => {
		const { app, root, run } = await realFleet();
		const output = await bash('bun child.ts .', run, root);
		expect(output).toContain('child git exit 0');
		expect(git(run, 'rev-list', '--count', 'HEAD')).toBe('2');
		const log = await bash('env -C ../../../lockstep git log --oneline', run, root);
		expect(log).toContain('init');
		expect(git(app, 'rev-list', '--count', 'HEAD')).toBe('1');
	}, 30_000);

	test('the run’s own hooks still run: its own pre-commit can still refuse a commit (#100903, #100904)', async () => {
		const { root, run } = await realFleet();
		// The run repository's own hooks folder, as data/scheduled-no-project sets core.hooksPath.
		await mkdir(join(run, 'own-hooks'), { recursive: true });
		await writeFile(
			join(run, 'own-hooks', 'pre-commit'),
			'#!/bin/sh\necho "own pre-commit refused" >&2\nexit 1\n',
			{ mode: 0o755 },
		);
		git(run, 'config', 'core.hooksPath', 'own-hooks');
		const output = await bash(
			'git -c user.name=t -c user.email=t@t commit --allow-empty -m blocked',
			run,
			root,
		);
		expect(output).toContain('own pre-commit refused');
		expect(git(run, 'rev-list', '--count', 'HEAD')).toBe('1');
		// The guard still sits beside it: a commit elsewhere is refused at the ref update.
		expect(await bash('bun child.ts ../../../lockstep', run, root)).toContain(
			'refused a ref update',
		);
	}, 30_000);

	test('a project run, or a root equal to the working directory, adds nothing', async () => {
		expect(await wideRootGitEnv('/apps/lockstep', undefined)).toEqual({ env: {} });
		expect(await wideRootGitEnv('/apps/lockstep', '/apps/lockstep')).toEqual({ env: {} });
	});

	test('when git cannot confirm the run’s repository or the guard, the command is not run', async () => {
		const { root, run } = await realFleet();
		const plain = join(root, 'plain');
		await mkdir(plain, { recursive: true });
		// Not a repository: there is no own git directory to allow.
		expect(await wideRootGitEnv(plain, root)).toEqual({ error: WIDE_ROOT_GUARD_UNAVAILABLE });
		// A probe past its deadline counts as unconfirmed.
		expect(await wideRootGitEnv(run, root, 1)).toEqual({ error: WIDE_ROOT_GUARD_UNAVAILABLE });
		expect(await bash('echo ran > ran.txt', plain, root)).toBe(WIDE_ROOT_GUARD_UNAVAILABLE);
	}, 30_000);
});
