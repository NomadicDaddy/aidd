import { describe, expect, test } from 'bun:test';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard, HOOKS_DIR } from '../../shared/src/metadata/history-guard.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// Part of smokestack-061 criteria 3 and 4: a repository whose core.hooksPath is set to smokestack's
// managed folder is guarded, not foreign, and with its hooks complete the guard leaves every hook
// file and index entry as it was. It does still rewrite core.hooksPath on each call (Roger #74750);
// whether that and the healing of missing hooks are allowed is the open part of criterion 3. A
// genuinely foreign hooks path is still refused (the Husky case in history-guard-install).
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const tmpRoot = testTempDirSync('guard-managed-path');

const git = (cwd: string, args: string[]): { code: number; out: string } => {
	const p = Bun.spawnSync(
		[
			'git',
			'-C',
			cwd,
			'-c',
			'user.name=aidd test',
			'-c',
			'user.email=test@example.invalid',
			...args,
		],
		{ windowsHide: true },
	);
	return { code: p.exitCode, out: new TextDecoder().decode(p.stdout).trim() };
};

const snapshot = (dir: string): Record<string, string> => {
	const hooks = join(dir, HOOKS_DIR);
	return Object.fromEntries(
		readdirSync(hooks)
			.sort()
			.map((name) => [name, readFileSync(join(hooks, name), 'utf8')]),
	);
};

describe('ensureHistoryGuard on a repository already on smokestack’s managed hooks', () => {
	test('reports it guarded and leaves its complete hooks and their index entries alone', async () => {
		const dir = join(tmpRoot, 'managed');
		await mkdir(dir, { recursive: true });
		expect(git(dir, ['init', '-q', '-b', 'main', '.']).code).toBe(0);
		// The managed layout as a delivery leaves it: every hook in place and staged, hooksPath set.
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(git(dir, ['config', '--local', 'core.hooksPath']).out).toBe(HOOKS_DIR);
		// A repository's own smokestack delivery can be another version than aidd's pinned copy, so
		// mark every file as that delivery: a guard that rewrote any of them would now show.
		const hooks = join(dir, HOOKS_DIR);
		for (const name of readdirSync(hooks)) {
			appendFileSync(
				join(hooks, name),
				'# delivered by this repository’s own smokestack version\n',
			);
		}
		expect(git(dir, ['add', HOOKS_DIR]).code).toBe(0);
		const before = snapshot(dir);
		expect(Object.keys(before)).toContain('pre-push');
		const index = git(dir, ['ls-files', '-s', HOOKS_DIR]).out;
		const status = git(dir, ['status', '--porcelain']).out;
		expect(index).not.toBe('');

		const outcome = await ensureHistoryGuard(dir, AIDD_ROOT);
		expect(outcome).not.toBe('foreign-hooks-path');
		expect(outcome).toBe('installed');
		// No hook rewritten: the same files and bytes, the same index entries, the same status.
		expect(snapshot(dir)).toEqual(before);
		expect(git(dir, ['ls-files', '-s', HOOKS_DIR]).out).toBe(index);
		expect(git(dir, ['status', '--porcelain']).out).toBe(status);
		expect(git(dir, ['config', '--local', 'core.hooksPath']).out).toBe(HOOKS_DIR);
	});

	test('the same path with a trailing slash is still the managed folder', async () => {
		const dir = join(tmpRoot, 'managed-slash');
		await mkdir(dir, { recursive: true });
		expect(git(dir, ['init', '-q', '-b', 'main', '.']).code).toBe(0);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(git(dir, ['config', 'core.hooksPath', `${HOOKS_DIR}/`]).code).toBe(0);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
	});
});
