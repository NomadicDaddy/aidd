import { describe, expect, test } from 'bun:test';
import { cp, lstat, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard, HOOKS_DIR } from '../../shared/src/metadata/history-guard.ts';
import { installCommitCompanions } from '../../shared/src/metadata/history-guard/commit-companions.ts';
import { readExistingHook } from '../../shared/src/metadata/history-guard/install-hook.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// remediation-20261219-history-guard-installs-commit-msg: a project aidd guards gets smokestack's
// commit-msg beside the guard-only pre-commit, so a commit whose pre-commit was killed before the
// leak guard finished is refused. Git for Windows reads a killed hook as a pass; a pre-commit that
// exits 0 and writes no verdict is the state such a kill leaves, as smokestack's own tests model it.
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const tmpRoot = testTempDirSync('guard-commit-msg');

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

async function freshRepository(name: string): Promise<string> {
	const dir = join(tmpRoot, name);
	await mkdir(dir, { recursive: true });
	git(dir, ['init', '-q', '-b', 'main', '.']);
	return dir;
}

/**
 * File symlinks need Developer Mode or elevation on Windows; report and skip where they can't be
 * made, as agent-tools-symlink-glob-dangling.test.ts does.
 */
async function fileLink(target: string, path: string): Promise<boolean> {
	try {
		await symlink(target, path, 'file');
		return true;
	} catch (error) {
		console.warn(`file symlinks unavailable, case skipped: ${String(error)}`);
		return false;
	}
}

/** A tier-2 pattern file whose one pattern cannot match, so tier 1 alone decides. */
async function quietPatterns(): Promise<Record<string, string>> {
	const patterns = join(tmpRoot, 'patterns');
	await writeFile(patterns, 'qq-never-matches-anything-qq\n');
	return { LEAK_GUARD_PATTERNS: patterns };
}

async function commitFile(dir: string, file: string, env: Record<string, string>) {
	await writeFile(join(dir, file), `${file}\n`);
	git(dir, ['add', file]);
	return git(dir, ['commit', '-q', '-m', file], env);
}

describe('ensureHistoryGuard installs commit-msg beside the guard-only pre-commit', () => {
	// Each commit runs the bash hooks; under Git Bash on Windows that takes a few seconds.
	test('a killed pre-commit is refused, and an ordinary commit still goes through', async () => {
		const dir = await freshRepository('killed');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		const staged = git(dir, ['ls-files', '--stage', '--', `${HOOKS_DIR}/commit-msg`]);
		expect(staged.stdout.toString()).toStartWith('100755 ');
		const env = await quietPatterns();

		const ordinary = await commitFile(dir, 'ordinary.txt', env);
		expect(ordinary.stderr.toString()).not.toContain('commit-msg');
		expect(ordinary.exitCode).toBe(0);

		const preCommit = join(dir, HOOKS_DIR, 'pre-commit');
		await writeFile(preCommit, '#!/bin/sh\nexit 0\n');
		const killed = await commitFile(dir, 'killed.txt', env);
		expect(killed.exitCode).not.toBe(0);
		expect(killed.stderr.toString()).toContain(
			'commit-msg: the leak guard has no finished verdict',
		);

		// Control: without commit-msg, as aidd installed before this change, the same commit goes through.
		await rm(join(dir, HOOKS_DIR, 'commit-msg'));
		const unguarded = git(dir, ['commit', '-q', '-m', 'killed.txt'], env);
		expect(unguarded.exitCode).toBe(0);
	}, 120_000);

	test("a project's own commit-msg is never overwritten", async () => {
		const dir = await freshRepository('own-commit-msg');
		const own = '#!/bin/sh\necho "the project\'s own commit-msg"\n';
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		await writeFile(join(dir, HOOKS_DIR, 'commit-msg'), own);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('foreign-commit-hook');
		expect(await readFile(join(dir, HOOKS_DIR, 'commit-msg'), 'utf8')).toBe(own);
	});

	test('nothing is added beside a kept pre-commit that writes no verdict', async () => {
		// An older guard-only hook, ours by its marker, that predates the verdict. commit-msg beside it
		// would refuse every commit, so the pair waits for the fleet sync to bring both up together.
		const dir = await freshRepository('older-pre-commit');
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		await writeFile(
			join(dir, HOOKS_DIR, 'pre-commit'),
			'#!/bin/sh\nhooks_dir="$(dirname "$0")"\nbash "$hooks_dir/leak-guard.sh"\n',
		);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(await Bun.file(join(dir, HOOKS_DIR, 'commit-msg')).exists()).toBe(false);
	});
});

// The incomplete-install paths (Roger #109041): reported as 'skipped', never thrown, since the
// scaffold and import callers don't catch.
describe('an install that cannot place commit-msg reports itself incomplete', () => {
	test('a source without commit-msg, beside a pre-commit that writes the verdict', async () => {
		const root = join(tmpRoot, 'root-without-commit-msg');
		await cp(join(AIDD_ROOT, HOOKS_DIR), join(root, HOOKS_DIR), { recursive: true });
		await rm(join(root, HOOKS_DIR, 'commit-msg'));
		const dir = await freshRepository('no-companion-source');
		expect(await ensureHistoryGuard(dir, root)).toBe('skipped');
		expect(await Bun.file(join(dir, HOOKS_DIR, 'commit-msg')).exists()).toBe(false);
	});

	test('a commit hook that cannot be read', async () => {
		// A directory where the hook should be: it exists, and reading it fails.
		const dir = await freshRepository('unreadable-pre-commit');
		await mkdir(join(dir, HOOKS_DIR, 'pre-commit'), { recursive: true });
		const source = join(AIDD_ROOT, HOOKS_DIR);
		expect(await installCommitCompanions(dir, source, HOOKS_DIR, 'pre-commit')).toBe('skipped');
		expect(await Bun.file(join(dir, HOOKS_DIR, 'commit-msg')).exists()).toBe(false);
	});

	test('a commit-msg that is there but cannot be read is left untouched (Roger #109069)', async () => {
		// Only a missing hook may be installed over. A directory is the unreadable case a test can
		// build on every platform; its contents show nothing was written over or into it.
		const dir = await freshRepository('unreadable-commit-msg');
		const inside = join(dir, HOOKS_DIR, 'commit-msg', 'theirs');
		await mkdir(join(dir, HOOKS_DIR, 'commit-msg'), { recursive: true });
		await writeFile(inside, 'not ours\n');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect(await readFile(inside, 'utf8')).toBe('not ours\n');
	});

	test('a commit-msg link whose target is gone is left in place (Roger #109099)', async () => {
		// Reading through the link reports ENOENT, as for no hook at all; the entry itself is there.
		const dir = await freshRepository('dangling-commit-msg');
		const link = join(dir, HOOKS_DIR, 'commit-msg');
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		if (!(await fileLink(join(dir, 'nowhere'), link))) return;
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect((await lstat(link)).isSymbolicLink()).toBe(true);
		expect(await Bun.file(join(dir, 'nowhere')).exists()).toBe(false);
	});
});

describe('readExistingHook', () => {
	const dir = join(tmpRoot, 'read-existing');

	test('only a missing entry is none; a directory there is unreadable', async () => {
		await mkdir(join(dir, 'a-directory'), { recursive: true });
		await writeFile(join(dir, 'a-hook'), '#!/bin/sh\n');
		expect(await readExistingHook(join(dir, 'missing'))).toBeNull();
		expect(await readExistingHook(join(dir, 'a-hook'))).toBe('#!/bin/sh\n');
		expect(await readExistingHook(join(dir, 'a-directory'))).toBeUndefined();
	});

	test('a link is read through to its target, and one whose target is gone is unreadable', async () => {
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, 'a-target'), '#!/bin/sh\n');
		if (!(await fileLink(join(dir, 'a-target'), join(dir, 'a-link')))) return;
		if (!(await fileLink(join(dir, 'nowhere'), join(dir, 'a-dangling-link')))) return;
		expect(await readExistingHook(join(dir, 'a-link'))).toBe('#!/bin/sh\n');
		expect(await readExistingHook(join(dir, 'a-dangling-link'))).toBeUndefined();
	});
});
