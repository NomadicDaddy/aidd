import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard } from '../../shared/src/metadata/history-guard.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// remediation-20261218-history-guard-installs-a-broken-commit-hook, criterion 2: the commit hook aidd
// installs in a fresh project runs. Smokestack's leak-guard.sh gained modules it loads from beside
// itself, the install kept copying the old two files, and every commit in such a project failed with
// "leak-guard-scan.sh is missing, so nothing was checked". check:hook-parity holds the file list to
// what the hook loads; this runs the installed hook itself, on the commit an owner makes first.
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const tmpRoot = testTempDirSync('guard-commit-hook');

const git = (cwd: string, args: string[], env: Record<string, string> = {}) =>
	Bun.spawnSync(
		['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args],
		{
			env: { ...process.env, ...env }, // allow-env-spread-policy: git and the hook need PATH and HOME
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		},
	);

describe('the commit hook aidd installs in a fresh project', () => {
	// The hook is bash, run once per commit over everything staged; under Git Bash on Windows each
	// commit takes a few seconds, past bun's default per-test limit.
	test('lets an ordinary first commit through and refuses one that adds a secret', async () => {
		const dir = join(tmpRoot, 'fresh');
		await mkdir(dir, { recursive: true });
		git(dir, ['init', '-q', '-b', 'main', '.']);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');

		// Tier 2 reads this machine's pattern file unless one is named. A file whose one pattern
		// cannot match keeps it configured and quiet, so tier 1 alone decides.
		const patterns = join(tmpRoot, 'patterns');
		await writeFile(patterns, 'qq-never-matches-anything-qq\n');
		const env = { LEAK_GUARD_PATTERNS: patterns };

		// The owner's first commit carries the hooks aidd staged, as it does in a real project.
		await writeFile(join(dir, 'notes.txt'), 'an ordinary file\n');
		git(dir, ['add', 'notes.txt']);
		const ordinary = git(dir, ['commit', '-q', '-m', 'ordinary'], env);
		expect(ordinary.stderr.toString()).not.toContain('is missing');
		expect(ordinary.exitCode).toBe(0);

		// Built here, so this file adds no secret to the repository that commits it.
		await writeFile(join(dir, 'config.txt'), `key=AKIA${'ABCDEFGHIJKLMNOP'}\n`);
		git(dir, ['add', 'config.txt']);
		const secret = git(dir, ['commit', '-q', '-m', 'secret'], env);
		expect(secret.exitCode).toBe(1);
		expect(secret.stderr.toString()).toContain('leak-guard');
		expect(git(dir, ['log', '--format=%s']).stdout.toString().trim()).toBe('ordinary');
	}, 120_000);
});
