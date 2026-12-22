import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard, HOOKS_DIR } from '../../shared/src/metadata/history-guard.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// aidd-history-guard, "Commit-msg companion": a merge git finishes by itself runs pre-merge-commit,
// never pre-commit, and commit-msg refuses it without a verdict. A project aidd guards therefore
// gets both, so its merges go through and what they bring in is scanned.
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const tmpRoot = testTempDirSync('guard-merge');
const MERGE_HOOK = `${HOOKS_DIR}/pre-merge-commit`;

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

/** Commits one file with the hooks skipped, to build the history a merge starts from. */
async function commitUnchecked(dir: string, file: string, text: string): Promise<void> {
	await writeFile(join(dir, file), text);
	git(dir, ['add', file]);
	expect(git(dir, ['commit', '-q', '--no-verify', '-m', file]).exitCode).toBe(0);
}

/** A guarded repository whose main and side branches have each moved on, so a merge is needed. */
async function divergedRepository(name: string, sideText: string): Promise<string> {
	const dir = join(tmpRoot, name);
	await mkdir(dir, { recursive: true });
	git(dir, ['init', '-q', '-b', 'main', '.']);
	expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
	await commitUnchecked(dir, 'base.txt', 'base\n');
	git(dir, ['switch', '-q', '-c', 'side']);
	await commitUnchecked(dir, 'side.txt', sideText);
	git(dir, ['switch', '-q', 'main']);
	await commitUnchecked(dir, 'main.txt', 'main\n');
	return dir;
}

/** Merges side into main. The one tier-2 pattern cannot match, so tier 1 alone decides. */
async function mergeSide(dir: string): Promise<ReturnType<typeof git>> {
	const patterns = join(tmpRoot, 'patterns');
	await writeFile(patterns, 'qq-never-matches-anything-qq\n');
	return git(dir, ['merge', '--no-edit', 'side'], { LEAK_GUARD_PATTERNS: patterns });
}

function parentCount(dir: string): number {
	return git(dir, ['log', '-1', '--format=%P']).stdout.toString().trim().split(' ').length;
}

describe('ensureHistoryGuard installs pre-merge-commit beside commit-msg', () => {
	// Each merge runs the bash hooks; under Git Bash on Windows that takes a few seconds.
	test('a clean merge goes through, and is refused without pre-merge-commit', async () => {
		const dir = await divergedRepository('clean', 'side\n');
		const staged = git(dir, ['ls-files', '--stage', '--', MERGE_HOOK]);
		expect(staged.stdout.toString()).toStartWith('100755 ');

		// Control: with commit-msg alone, as aidd would install without this change.
		const hook = await readFile(join(dir, MERGE_HOOK));
		await rm(join(dir, MERGE_HOOK));
		const refused = await mergeSide(dir);
		expect(refused.exitCode).not.toBe(0);
		expect(refused.stderr.toString()).toContain(
			'commit-msg: the leak guard has no finished verdict',
		);
		git(dir, ['merge', '--abort']);

		await writeFile(join(dir, MERGE_HOOK), hook, { mode: 0o755 });
		expect((await mergeSide(dir)).exitCode).toBe(0);
		expect(parentCount(dir)).toBe(2);
	}, 120_000);

	test('a merge that brings in a secret is refused', async () => {
		// Built here, so this file adds no secret to the repository that commits it.
		const dir = await divergedRepository('secret', `key=AKIA${'ABCDEFGHIJKLMNOP'}\n`);
		const merged = await mergeSide(dir);
		expect(merged.exitCode).not.toBe(0);
		expect(merged.stderr.toString()).toContain('leak-guard');
		expect(parentCount(dir)).toBe(1);
	}, 120_000);

	test("a project's own pre-merge-commit is kept, and commit-msg is not added beside it", async () => {
		// Its hook writes no verdict, so commit-msg would refuse every clean merge.
		const dir = join(tmpRoot, 'own-pre-merge-commit');
		const own = '#!/bin/sh\necho "the project\'s own pre-merge-commit"\n';
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		git(dir, ['init', '-q', '-b', 'main', '.']);
		await writeFile(join(dir, MERGE_HOOK), own);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('foreign-commit-hook');
		expect(await readFile(join(dir, MERGE_HOOK), 'utf8')).toBe(own);
		expect(await Bun.file(join(dir, HOOKS_DIR, 'commit-msg')).exists()).toBe(false);
	});
});
