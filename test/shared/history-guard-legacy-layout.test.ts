import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard, HOOKS_DIR } from '../../shared/src/metadata/history-guard.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// A repository on the old .githooks/ layout, in any of its states, is the fleet sweep's to move:
// the move retires its copies too. ensureHistoryGuard leaves it exactly as it is, because topping
// .githooks up, or installing the managed layout beside it, is how the old layout kept spreading
// (Phillip #37401). The tracked hooks decide the layout, whatever core.hooksPath says.
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const tmpRoot = testTempDirSync('guard-legacy');
let seq = 0;

const git = (cwd: string, args: string[]): string => {
	const p = Bun.spawnSync(['git', '-C', cwd, ...args], { windowsHide: true });
	return new TextDecoder().decode(p.stdout).trim();
};

const makeRepo = async (name: string): Promise<string> => {
	const dir = join(tmpRoot, `${name}-${seq++}`);
	await mkdir(dir, { recursive: true });
	git(dir, ['init', '-q', '-b', 'main', '.']);
	return dir;
};

/** Writes an old-layout hook into the repository and stages it, as a clone would track it. */
async function trackLegacyHook(dir: string, hook: string): Promise<void> {
	await mkdir(join(dir, '.githooks'), { recursive: true });
	await writeFile(join(dir, '.githooks', hook), '#!/bin/sh\n# aidd history guard\n');
	git(dir, ['add', `.githooks/${hook}`]);
}

describe('ensureHistoryGuard leaves an old-layout repository for the sweep', () => {
	test('a repository still on .githooks is left untouched', async () => {
		const dir = await makeRepo('legacy');
		await mkdir(join(dir, '.githooks'), { recursive: true });
		await writeFile(join(dir, '.githooks', 'pre-push'), '#!/bin/sh\n# aidd history guard\n');
		git(dir, ['config', 'core.hooksPath', '.githooks']);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('legacy-layout');
		expect(git(dir, ['config', 'core.hooksPath'])).toBe('.githooks');
		expect(existsSync(join(dir, HOOKS_DIR))).toBe(false);
		expect(existsSync(join(dir, '.githooks', 'pre-commit'))).toBe(false);
		expect(git(dir, ['diff', '--cached', '--name-only'])).toBe('');
		expect(git(dir, ['diff', '--cached', '--name-only'])).toBe('');
	});

	test('a fresh clone, with no hooksPath yet, is left alone too', async () => {
		// A clone has no core.hooksPath until its `prepare` runs. Installing here staged the managed
		// hooks beside the tracked .githooks/ (Morticia M-1 on 6c353a55).
		for (const hook of ['pre-push', 'pre-commit']) {
			const dir = await makeRepo(`fresh-clone-${hook}`);
			await trackLegacyHook(dir, hook);
			expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('legacy-layout');
			expect(git(dir, ['config', 'core.hooksPath'])).toBe('');
			expect(existsSync(join(dir, HOOKS_DIR))).toBe(false);
			expect(git(dir, ['diff', '--cached', '--name-only'])).toBe(`.githooks/${hook}`);
		}
	});

	test('a repository mid-move, already pointed at the managed folder, is left alone', async () => {
		// Its prepare has run, so hooksPath names the managed folder, but the old hooks are still
		// tracked (Roger #37465).
		const dir = await makeRepo('mid-move');
		await trackLegacyHook(dir, 'pre-push');
		git(dir, ['config', 'core.hooksPath', HOOKS_DIR]);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('legacy-layout');
		expect(existsSync(join(dir, HOOKS_DIR))).toBe(false);
		expect(git(dir, ['diff', '--cached', '--name-only'])).toBe('.githooks/pre-push');
	});

	test('the ai-cleaner shape — managed hooks in place, .githooks still tracked — gets nothing written', async () => {
		// ai-cleaner moved to the managed hooks but keeps .githooks/pre-push because its own tests
		// read it. Even a managed guard missing from disk is not healed while .githooks is tracked.
		const dir = await makeRepo('ai-cleaner-shape');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		await trackLegacyHook(dir, 'pre-push');
		await rm(join(dir, HOOKS_DIR, 'screenshot-guard.sh'));
		const before = git(dir, ['diff', '--cached', '--name-only']);

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('legacy-layout');
		expect(existsSync(join(dir, HOOKS_DIR, 'screenshot-guard.sh'))).toBe(false);
		expect(git(dir, ['diff', '--cached', '--name-only'])).toBe(before);
	});
});
