import { describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard, HOOKS_DIR } from '../../shared/src/metadata/history-guard.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// smokestack-061 criteria 3 and 4, as Phillip decided (#74778, A on #74770): a repository whose
// core.hooksPath is set to smokestack's managed folder is reported 'smokestack-managed', never
// 'foreign-hooks-path', and aidd writes nothing there. No hook or guard is added or replaced, even
// when one is missing, and core.hooksPath is not rewritten. A genuinely foreign hooks path is
// still refused (the Husky case in history-guard-install).
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const tmpRoot = testTempDirSync('guard-managed-path');
let seq = 0;

const git = (cwd: string, args: string[]): { code: null | number; out: string } => {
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

/** Everything a write could change: the hook files, their index entries, status and .git/config. */
const state = (dir: string): Record<string, unknown> => {
	const hooks = join(dir, HOOKS_DIR);
	const config = join(dir, '.git', 'config');
	return {
		config: readFileSync(config, 'utf8'),
		configMtime: statSync(config).mtimeMs,
		hooks: Object.fromEntries(
			readdirSync(hooks)
				.sort()
				.map((name) => [name, readFileSync(join(hooks, name), 'utf8')]),
		),
		index: git(dir, ['ls-files', '-s', HOOKS_DIR]).out,
		status: git(dir, ['status', '--porcelain']).out,
	};
};

/** A repository on the managed layout as a delivery leaves it, each file marked as its own copy. */
const managedRepo = async (name: string): Promise<string> => {
	const dir = join(tmpRoot, `${name}-${seq++}`);
	await mkdir(dir, { recursive: true });
	expect(git(dir, ['init', '-q', '-b', 'main', '.']).code).toBe(0);
	expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
	expect(git(dir, ['config', '--local', 'core.hooksPath']).out).toBe(HOOKS_DIR);
	// A repository's own delivery can be another smokestack version than aidd's pinned copy, so a
	// guard that rewrote any file would show.
	const hooks = join(dir, HOOKS_DIR);
	for (const file of readdirSync(hooks)) {
		appendFileSync(
			join(hooks, file),
			'# delivered by this repository’s own smokestack version\n',
		);
	}
	expect(git(dir, ['add', HOOKS_DIR]).code).toBe(0);
	return dir;
};

/** Past Windows' file-time tick, so a rewrite of .git/config would move its mtime. */
const tick = (): Promise<void> => Bun.sleep(100);

describe('ensureHistoryGuard on a repository already on smokestack’s managed hooks', () => {
	test('reports it smokestack-managed and writes nothing', async () => {
		const dir = await managedRepo('managed');
		const before = state(dir);
		await tick();

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('smokestack-managed');
		expect(state(dir)).toEqual(before);
	});

	test('adds nothing when a hook or guard is missing, the push wrapper included', async () => {
		// Install-hook copies every guard over existing bodies when the wrapper is missing (Roger
		// #74750); a managed folder never reaches it. The gap is smokestack's delivery to fix.
		const dir = await managedRepo('managed-missing');
		await rm(join(dir, HOOKS_DIR, 'pre-push'));
		await rm(join(dir, HOOKS_DIR, 'screenshot-guard.sh'));
		const before = state(dir);
		await tick();

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('smokestack-managed');
		expect(state(dir)).toEqual(before);
		expect(existsSync(join(dir, HOOKS_DIR, 'pre-push'))).toBe(false);
		expect(existsSync(join(dir, HOOKS_DIR, 'screenshot-guard.sh'))).toBe(false);
	});

	test('the same path with a trailing slash is the managed folder, and is not rewritten', async () => {
		const dir = await managedRepo('managed-slash');
		expect(git(dir, ['config', 'core.hooksPath', `${HOOKS_DIR}/`]).code).toBe(0);
		const before = state(dir);
		await tick();

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('smokestack-managed');
		expect(state(dir)).toEqual(before);
		expect(git(dir, ['config', '--local', 'core.hooksPath']).out).toBe(`${HOOKS_DIR}/`);
	});
});
