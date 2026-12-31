import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { resolveBashExecutable, resolvedBash } from 'aidd-shared/agent/tools/bash-runtime';
import {
	WIDE_ROOT_GUARD_UNAVAILABLE,
	WIDE_ROOT_PROBE_TIMEOUT_MS,
} from 'aidd-shared/agent/tools/shell-wide-root-env';
import { gitExecutable } from 'aidd-shared/lib/executables';

import { allowProcessStops } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { bash, git, realFleet } from '../_helpers/wide-root-fleet.ts';

// The probe that gets no answer stops the bash and the git it started.
allowProcessStops();

// Git for Windows' bin\bash.exe is a launcher that puts Git's own folders first on the PATH, so no
// other git could come before Git's. These tests run the bash behind it, which keeps the order.
const savedBash = process.env.AIDD_BASH;
let bashDirs = '';
beforeAll(() => {
	if (process.platform !== 'win32') return;
	const launcher = resolveBashExecutable();
	if ('error' in launcher) throw new Error(launcher.error);
	const root = launcher.path.replace(/(?:\\usr)?\\bin\\bash\.exe$/i, '');
	process.env.AIDD_BASH = join(root, 'usr', 'bin', 'bash.exe');
	// Already on the PATH, after the other git, so aidd does not put them first.
	const dirs = [join(root, 'mingw64', 'bin'), dirname(process.env.AIDD_BASH), join(root, 'bin')];
	bashDirs = dirs.map((dir) => `${dir}${delimiter}`).join('');
});
afterAll(() => {
	if (savedBash === undefined) delete process.env.AIDD_BASH;
	else process.env.AIDD_BASH = savedBash;
});

// The guard is confirmed with the git the command's own bash finds, not the one aidd resolves for
// itself (Roger #100936). Each case puts another git first on PATH, the way a bash from another
// installation, or a PATH entry ahead of Git's own, would.
describe('the guard is confirmed with the git the command itself runs', () => {
	test.if(process.platform === 'win32')(
		'the bash behind the launcher is the one that runs',
		() => {
			expect(resolvedBash()).toEqual({ path: process.env.AIDD_BASH ?? '' });
		},
	);

	const realGit = gitExecutable().replaceAll('\\', '/');

	async function withOtherGitFirst<T>(script: string, work: () => Promise<T>): Promise<T> {
		const bin = await testTempDir('aidd-other-git-');
		await writeFile(join(bin, 'git'), `#!/bin/sh\n${script}\nexec '${realGit}' "$@"\n`, {
			mode: 0o755,
		});
		const saved = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${bashDirs}${saved ?? ''}`;
		try {
			return await work();
		} finally {
			process.env.PATH = saved;
		}
	}

	test('a git without config-defined hooks: the command is not run', async () => {
		const { root, run } = await realFleet();
		const output = await withOtherGitFirst(
			'[ "$1" = hook ] && { echo "git: \'hook\' is not a git command" >&2; exit 1; }',
			() => bash('echo ran > ran.txt', run, root),
		);
		expect(output).toBe(WIDE_ROOT_GUARD_UNAVAILABLE);
		expect(existsSync(join(run, 'ran.txt'))).toBe(false);
	}, 30_000);

	test('a git that does not answer within the deadline: the command is not run', async () => {
		const { root, run } = await realFleet();
		const started = Date.now();
		const output = await withOtherGitFirst('[ "$1" = hook ] && exec sleep 60', () =>
			bash('echo ran > ran.txt', run, root),
		);
		expect(output).toBe(WIDE_ROOT_GUARD_UNAVAILABLE);
		expect(existsSync(join(run, 'ran.txt'))).toBe(false);
		// Stopped at the deadline, not when the hanging git gave up.
		expect(Date.now() - started).toBeGreaterThanOrEqual(WIDE_ROOT_PROBE_TIMEOUT_MS - 500);
		expect(Date.now() - started).toBeLessThan(40_000);
	}, 45_000);

	test('a git that passes the same probes still runs the command under the guard', async () => {
		const { app, root, run } = await realFleet();
		const before = git(app, 'rev-parse', 'HEAD');
		const output = await withOtherGitFirst('echo "other git: $1" >&2', () =>
			bash(
				'git log -1 --oneline; bun child.ts ../../../lockstep; echo ran > ran.txt',
				run,
				root,
			),
		);
		expect(existsSync(join(run, 'ran.txt'))).toBe(true);
		expect(git(app, 'rev-parse', 'HEAD')).toBe(before);
		expect(output).toContain('other git: log');
		expect(output).toContain('refused a ref update');
	}, 30_000);
});
