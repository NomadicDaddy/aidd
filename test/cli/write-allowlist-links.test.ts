import { link as hardLink, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import {
	allowlistLinkEscape,
	captureWriteGuardSnapshot,
	diffWriteViolations,
} from '../../shared/src/pipeline/writeAllowlist';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The write guard granted a path by its spelling. A junction at .aidd/link to a folder outside the
// checkout let a write change that outside file while git reported only .aidd/link/target.txt, an
// allowed path (audit GIT-DESTRUCTIVE-SAFETY 1793588552). Each case builds a disposable repository
// beside a folder standing for "outside"; a directory link is a junction on Windows and a
// directory symlink elsewhere.

async function git(cwd: string, ...args: string[]): Promise<void> {
	const proc = Bun.spawn(['git', ...args], {
		cwd,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if ((await proc.exited) !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${await new Response(proc.stderr).text()}`);
	}
}

interface Fixture {
	outside: string;
	repo: string;
}

async function withRepo(run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const base = await testTempDir('aidd-allowlist-links-');
	const repo = join(base, 'repo');
	const outside = join(base, 'outside');
	try {
		await mkdir(join(repo, '.aidd'), { recursive: true });
		await mkdir(outside, { recursive: true });
		await writeFile(join(outside, 'target.txt'), 'before\n', 'utf8');
		await git(repo, 'init');
		await git(repo, 'config', 'user.email', 'test@test');
		await git(repo, 'config', 'user.name', 'test');
		await writeFile(join(repo, 'tracked.ts'), 'original\n', 'utf8');
		await git(repo, 'add', 'tracked.ts');
		await git(repo, 'commit', '-m', 'init');
		await run({ outside, repo });
	} finally {
		await removeTempTree(base);
	}
}

const link = (target: string, path: string) => symlink(target, path, 'junction');

describe('write-allowlist links that leave the repository', () => {
	test('an escaping link under .aidd refuses the boundary before anything runs', async () => {
		await withRepo(async ({ outside, repo }) => {
			await link(outside, join(repo, '.aidd', 'link'));
			expect(allowlistLinkEscape(repo, ['.aidd'])).toBe(join(repo, '.aidd', 'link'));
		});
	});

	test('an escaping link is found however deep, and when git ignores it', async () => {
		await withRepo(async ({ outside, repo }) => {
			await mkdir(join(repo, '.aidd', 'reports', 'deep'), { recursive: true });
			await writeFile(join(repo, '.gitignore'), '/.aidd/\n', 'utf8');
			await link(outside, join(repo, '.aidd', 'reports', 'deep', 'link'));
			expect(allowlistLinkEscape(repo, ['.aidd/'])).toBe(
				join(repo, '.aidd', 'reports', 'deep', 'link'),
			);
		});
	});

	// Morticia's review of 75b5022e: a hard link has no reparse point to see, and a missing root
	// was only checked after the run had already written through its linked ancestor.
	test('a hard-linked file in an allowlisted folder is refused', async () => {
		await withRepo(async ({ outside, repo }) => {
			await hardLink(join(outside, 'target.txt'), join(repo, '.aidd', 'h.txt'));
			expect(allowlistLinkEscape(repo, ['.aidd'])).toBe(join(repo, '.aidd', 'h.txt'));
		});
	});

	test('a missing root under an escaping ancestor, and a dangling root, are refused', async () => {
		await withRepo(async ({ outside, repo }) => {
			await link(outside, join(repo, 'docs'));
			expect(allowlistLinkEscape(repo, ['docs/notes'])).toBe(join(repo, 'docs'));
			const gone = join(outside, 'gone');
			await mkdir(gone);
			await link(gone, join(repo, 'pages'));
			await rm(gone, { recursive: true });
			expect(allowlistLinkEscape(repo, ['pages'])).toBe(join(repo, 'pages'));
		});
	});

	test('an allowlisted root that is itself an escaping link is refused', async () => {
		await withRepo(async ({ outside, repo }) => {
			await link(outside, join(repo, 'docs'));
			expect(allowlistLinkEscape(repo, ['docs'])).toBe(join(repo, 'docs'));
		});
	});

	test('a dangling link is refused rather than assumed to stay inside', async () => {
		await withRepo(async ({ outside, repo }) => {
			const gone = join(outside, 'gone');
			await mkdir(gone);
			await link(gone, join(repo, '.aidd', 'link'));
			await rm(gone, { recursive: true });
			expect(allowlistLinkEscape(repo, ['.aidd'])).toBe(join(repo, '.aidd', 'link'));
		});
	});

	test('ordinary folders, links within the folder, and a missing root are accepted', async () => {
		await withRepo(async ({ repo }) => {
			await mkdir(join(repo, '.aidd', 'features', 'x'), { recursive: true });
			await link(join(repo, '.aidd', 'features'), join(repo, '.aidd', 'f'));
			// A loop inside the folder is not followed, and `..cache` is a name, not a step up.
			await link(join(repo, '.aidd', 'features'), join(repo, '.aidd', 'features', 'self'));
			await mkdir(join(repo, '.aidd', '..cache'), { recursive: true });
			await link(join(repo, '.aidd', '..cache'), join(repo, '.aidd', 'c'));
			expect(allowlistLinkEscape(repo, ['.aidd', 'not-yet-created'])).toBeNull();
			expect(await captureWriteGuardSnapshot(repo)).not.toBeNull();
		});
	});

	// Git for Windows lists a write through a link into .git as the allowed spelling, and never
	// lists an ignored target, so a link to anywhere else in the repository is refused too
	// (Morticia, 4e41da5c; Roger, 75b5022e).
	test('a link elsewhere in the repository, into .git, or to the root is refused', async () => {
		await withRepo(async ({ outside, repo }) => {
			await mkdir(join(repo, 'shared'), { recursive: true });
			await link(outside, join(repo, 'shared', 'escape'));
			for (const [name, target] of [
				['inside', join(repo, 'shared')],
				['g', join(repo, '.git')],
				['h', join(repo, '.git', 'hooks')],
				['root', repo],
			] as const) {
				await link(target, join(repo, '.aidd', name));
				expect(allowlistLinkEscape(repo, ['.aidd'])).toBe(join(repo, '.aidd', name));
				await rm(join(repo, '.aidd', name));
			}
		});
	});

	test('an allowlisted folder that is itself a link inside the repository is refused', async () => {
		await withRepo(async ({ repo }) => {
			await rm(join(repo, '.aidd'), { recursive: true });
			await link(join(repo, '.git'), join(repo, '.aidd'));
			expect(allowlistLinkEscape(repo, ['.aidd'])).toBe(join(repo, '.aidd'));
		});
	});

	test('a link out of the repository made during the run leaves the boundary unverified', async () => {
		await withRepo(async ({ outside, repo }) => {
			const baseline = await captureWriteGuardSnapshot(repo);
			if (baseline === null) throw new Error('baseline');
			await link(outside, join(repo, '.aidd', 'link'));
			await writeFile(join(repo, '.aidd', 'link', 'target.txt'), 'after\n', 'utf8');
			expect(await diffWriteViolations(repo, ['.aidd'], baseline)).toBeNull();
		});
	});
});
