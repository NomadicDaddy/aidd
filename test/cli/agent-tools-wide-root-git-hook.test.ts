import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	WIDE_ROOT_GUARD_UNAVAILABLE,
	wideRootGitEnv,
} from 'aidd-shared/agent/tools/shell-wide-root-env';

import { bash, git, realFleet } from '../_helpers/wide-root-fleet.ts';

// The shell policy reads only the command it is given. A program that command starts can run git
// itself, so a no-project run's git processes carry a reference-transaction hook that refuses any
// branch, tag or HEAD update outside the run's own repository (#100849, #65722; criterion 4).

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
		const launch = { bash: 'never-started', env: {} };
		expect(await wideRootGitEnv('/apps/lockstep', undefined, launch)).toEqual({ env: {} });
		expect(await wideRootGitEnv('/apps/lockstep', '/apps/lockstep', launch)).toEqual({
			env: {},
		});
	});

	test('a working directory that is not a repository: the command is not run', async () => {
		const { root } = await realFleet();
		const plain = join(root, 'plain');
		await mkdir(plain, { recursive: true });
		expect(await bash('echo ran > ran.txt', plain, root)).toBe(WIDE_ROOT_GUARD_UNAVAILABLE);
		expect(existsSync(join(plain, 'ran.txt'))).toBe(false);
	}, 30_000);
});

// The guard is confirmed with the git the command's own bash finds, not the one aidd resolves for
// itself (Roger #100936). Each case puts another git first on PATH, the way a bash from another
// installation, or a PATH entry ahead of Git's own, would.
