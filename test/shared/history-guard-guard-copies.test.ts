import { describe, expect, spyOn, test } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { link, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard, HOOKS_DIR } from '../../shared/src/metadata/history-guard.ts';
import { writeEntry } from '../../shared/src/metadata/history-guard/guard-entries.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// The guard bodies the history guard delivers beside a hook are never written through what is at
// their names. A link there, a guard file with a second hard link, or a hooks folder reached through
// a junction would put the copy outside the project's own hooks folder, so each is refused with the
// install reported `skipped`.
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const SOURCE = join(AIDD_ROOT, HOOKS_DIR);
const tmpRoot = testTempDirSync('guard-copies');
// The push hook's guards, in the order the installer delivers them.
const FIRST = 'force-push-guard.sh';
const LAST = 'screenshot-guard.sh';
const OUTSIDE = 'outside content\n';

const git = (cwd: string, args: string[]) =>
	Bun.spawnSync(['git', '-C', cwd, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});

async function freshRepository(name: string): Promise<string> {
	const dir = join(tmpRoot, name, 'repo');
	await mkdir(join(dir, HOOKS_DIR), { recursive: true });
	git(dir, ['init', '-q', '-b', 'main', '.']);
	return dir;
}

/** A repository the guard installed into, with hooksPath unset again so the next run keeps the hook. */
async function keptRepository(name: string): Promise<string> {
	const dir = await freshRepository(name);
	expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
	git(dir, ['config', '--unset', 'core.hooksPath']);
	return dir;
}

/** A file outside the repository that a planted entry leads to. */
async function outsideFile(name: string): Promise<string> {
	await mkdir(join(tmpRoot, name), { recursive: true });
	const path = join(tmpRoot, name, 'outside.sh');
	await writeFile(path, OUTSIDE);
	return path;
}

/**
 * File symlinks need Developer Mode or elevation on Windows; report and skip where they can't be
 * made, as history-guard-commit-msg.test.ts does.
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

function hooksPath(dir: string, name: string): string {
	return join(dir, HOOKS_DIR, name);
}

/** Whether anything, a dangling link included, is at the path. */
function exists(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		() => false,
	);
}

describe('a fresh install refuses a guard name it would write through', () => {
	test('a link that resolves', async () => {
		const dir = await freshRepository('fresh-link');
		const target = await outsideFile('fresh-link');
		if (!(await fileLink(target, hooksPath(dir, LAST)))) return;
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect(await readFile(target, 'utf8')).toBe(OUTSIDE);
		expect((await lstat(hooksPath(dir, LAST))).isSymbolicLink()).toBe(true);
		expect(await exists(hooksPath(dir, FIRST))).toBe(false);
		expect(await exists(hooksPath(dir, 'pre-push'))).toBe(false);
	});

	test('a link whose target is gone', async () => {
		const dir = await freshRepository('fresh-dangling');
		const target = join(tmpRoot, 'fresh-dangling', 'gone.sh');
		if (!(await fileLink(target, hooksPath(dir, LAST)))) return;
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect(await exists(target)).toBe(false);
		expect((await lstat(hooksPath(dir, LAST))).isSymbolicLink()).toBe(true);
		expect(await exists(hooksPath(dir, FIRST))).toBe(false);
	});

	test('an ordinary file with a second hard link', async () => {
		const dir = await freshRepository('fresh-hardlink');
		const other = await outsideFile('fresh-hardlink');
		await link(other, hooksPath(dir, LAST));
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect(await readFile(other, 'utf8')).toBe(OUTSIDE);
		expect((await lstat(other)).nlink).toBe(2);
		expect(await exists(hooksPath(dir, FIRST))).toBe(false);
	});

	test('a directory, with no earlier guard copied', async () => {
		const dir = await freshRepository('fresh-directory');
		await mkdir(hooksPath(dir, LAST));
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect((await lstat(hooksPath(dir, LAST))).isDirectory()).toBe(true);
		expect(await exists(hooksPath(dir, FIRST))).toBe(false);
		expect(await exists(hooksPath(dir, 'pre-push'))).toBe(false);
	});

	test('still overwrites a leftover ordinary single-link guard file', async () => {
		const dir = await freshRepository('fresh-leftover');
		await writeFile(hooksPath(dir, LAST), 'leftover\n');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(await readFile(hooksPath(dir, LAST), 'utf8')).toBe(
			await readFile(join(SOURCE, LAST), 'utf8'),
		);
		// Every file was put in place from a copy beside it; none of those copies is left.
		const names = await readdir(join(dir, HOOKS_DIR));
		expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
		expect((await lstat(hooksPath(dir, FIRST))).nlink).toBe(1);
	});
});

describe('beside a kept hook', () => {
	test('a guard link whose target is gone is refused, and nothing is created there', async () => {
		const dir = await keptRepository('kept-dangling');
		const target = join(tmpRoot, 'kept-dangling', 'gone.sh');
		await rm(hooksPath(dir, LAST));
		if (!(await fileLink(target, hooksPath(dir, LAST)))) return;
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect(await exists(target)).toBe(false);
		expect((await lstat(hooksPath(dir, LAST))).isSymbolicLink()).toBe(true);
	});

	test('a directory is refused, with no earlier missing guard copied', async () => {
		const dir = await keptRepository('kept-directory');
		await rm(hooksPath(dir, FIRST));
		await rm(hooksPath(dir, LAST));
		await mkdir(hooksPath(dir, LAST));
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('skipped');
		expect(await exists(hooksPath(dir, FIRST))).toBe(false);
	});

	test('a present guard is left as it is, whatever it is, and a missing one delivered', async () => {
		const dir = await keptRepository('kept-present');
		const other = await outsideFile('kept-present');
		await rm(hooksPath(dir, FIRST));
		await writeFile(hooksPath(dir, 'aidd-history-guard.sh'), 'own copy\n');
		await rm(hooksPath(dir, LAST));
		await link(other, hooksPath(dir, LAST));
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(await readFile(hooksPath(dir, FIRST), 'utf8')).toBe(
			await readFile(join(SOURCE, FIRST), 'utf8'),
		);
		expect(await readFile(hooksPath(dir, 'aidd-history-guard.sh'), 'utf8')).toBe('own copy\n');
		expect(await readFile(other, 'utf8')).toBe(OUTSIDE);
		expect((await lstat(other)).nlink).toBe(2);
	});

	test('a guard link that resolves is left as it is', async () => {
		const dir = await keptRepository('kept-link');
		const target = await outsideFile('kept-link');
		await rm(hooksPath(dir, LAST));
		if (!(await fileLink(target, hooksPath(dir, LAST)))) return;
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(await readFile(target, 'utf8')).toBe(OUTSIDE);
		expect((await lstat(hooksPath(dir, LAST))).isSymbolicLink()).toBe(true);
	});
});

describe('a hooks folder reached through a junction gets nothing written into it', () => {
	// Directory junctions need no privilege on Windows, and `junction` is a plain directory link
	// elsewhere, so these run everywhere.
	// [label, the component that is a junction, whether the rest of the hooks folder exists under it]
	for (const [label, linked, tail] of [
		['at scripts', 'scripts', true],
		['at scripts, with the hooks folder still to be made', 'scripts', false],
		['at the hooks folder itself', HOOKS_DIR, true],
	] as const) {
		test(label, async () => {
			const dir = join(tmpRoot, `junction-${label.replaceAll(/\W+/g, '-')}`, 'repo');
			await mkdir(dir, { recursive: true });
			git(dir, ['init', '-q', '-b', 'main', '.']);
			const elsewhere = join(dir, '..', 'elsewhere');
			const below = tail ? HOOKS_DIR.slice(linked.length) : '';
			await mkdir(join(elsewhere, below), { recursive: true });
			await mkdir(join(dir, linked, '..'), { recursive: true });
			await symlink(elsewhere, join(dir, linked), 'junction');
			const entries = () => [
				...new Bun.Glob('**/*').scanSync({ cwd: elsewhere, onlyFiles: false }),
			];
			const before = entries();
			const outcome = await ensureHistoryGuard(dir, AIDD_ROOT);
			// The entries first, so a failure names whatever landed in the junction's target.
			expect(entries()).toEqual(before);
			expect(outcome).toBe('skipped');
		});
	}
});

describe('writeEntry never writes through what is at its destination', () => {
	test('an exclusive create fails on an existing file and leaves it, with no copy left beside it', async () => {
		const to = await outsideFile('excl-file');
		await expect(writeEntry(join(SOURCE, FIRST), to, 'create')).rejects.toThrow();
		expect(await readFile(to, 'utf8')).toBe(OUTSIDE);
		expect(await readdir(join(tmpRoot, 'excl-file'))).toEqual(['outside.sh']);
	});

	test('a create leaves one name with one link, and no copy beside it', async () => {
		await mkdir(join(tmpRoot, 'excl-new'), { recursive: true });
		const to = join(tmpRoot, 'excl-new', 'guard.sh');
		await writeEntry(join(SOURCE, FIRST), to, 'create');
		expect(await readdir(join(tmpRoot, 'excl-new'))).toEqual(['guard.sh']);
		expect((await lstat(to)).nlink).toBe(1);
	});

	test('a copy that fails part-way leaves nothing behind', async () => {
		await mkdir(join(tmpRoot, 'copy-fails'), { recursive: true });
		const to = join(tmpRoot, 'copy-fails', 'guard.sh');
		// A full disk: some bytes reach the copy beside the name, then the copy throws.
		const copy = spyOn(fsp, 'copyFile').mockImplementation(async (_from, dest) => {
			await writeFile(String(dest), 'partial');
			throw new Error('injected: no space left on device');
		});
		try {
			await expect(writeEntry(join(SOURCE, FIRST), to, 'create')).rejects.toThrow('injected');
		} finally {
			copy.mockRestore();
		}
		expect(await readdir(join(tmpRoot, 'copy-fails'))).toEqual([]);
	});

	test('an exclusive create fails on a link whose target is gone', async () => {
		await mkdir(join(tmpRoot, 'excl-dangling'), { recursive: true });
		const target = join(tmpRoot, 'excl-dangling', 'gone.sh');
		const to = join(tmpRoot, 'excl-dangling', 'guard.sh');
		if (!(await fileLink(target, to))) return;
		await expect(writeEntry(join(SOURCE, FIRST), to, 'create')).rejects.toThrow();
		expect(await exists(target)).toBe(false);
	});

	test('a replace renames over a link, leaving its target as it was', async () => {
		const target = await outsideFile('replace-link');
		const to = join(tmpRoot, 'replace-link', 'guard.sh');
		if (!(await fileLink(target, to))) return;
		await writeEntry(join(SOURCE, FIRST), to, 'replace');
		expect(await readFile(target, 'utf8')).toBe(OUTSIDE);
		expect((await lstat(to)).isSymbolicLink()).toBe(false);
		expect(await readFile(to, 'utf8')).toBe(await readFile(join(SOURCE, FIRST), 'utf8'));
	});
});
