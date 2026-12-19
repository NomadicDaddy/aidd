import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreePlan } from '../../shared/src/plan/types.ts';

import { findKeptWork } from '../../cli/src/orchestrator/run/kept-work.ts';
import { keepRunWork } from '../../cli/src/orchestrator/run/worktree-keep.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { commitFile, git, initProject } from './_helpers/held-run-fixture.ts';

// Teardown keeps a run's uncommitted source on refs/aidd/kept/<runId> before it removes anything:
// commit I is exactly what was staged, W what was on disk, `.aidd` is in neither, and the ref
// outlives the branch and the checkpoint refs.

const REF = 'refs/aidd/kept/r1';

interface Run {
	projectDir: string;
	root: string;
	worktree: WorktreePlan;
}

async function withRun(body: (run: Run) => Promise<void>): Promise<void> {
	const root = await testTempDir('aidd-keep-');
	try {
		const projectDir = await initProject(root);
		await commitFile(projectDir, 'src/a.txt', 'a\n');
		const worktree = await createRunWorktree(projectDir, 'r1', { baseDir: join(root, 'wt') });
		if (worktree === null) throw new Error('the run worktree was not created');
		await body({ projectDir, root, worktree });
	} finally {
		await removeTempTree(root);
	}
}

const show = (dir: string, rev: string): Promise<string> => git(dir, ['show', rev]);
const put = (dir: string, name: string, text: string): Promise<void> =>
	writeFile(join(dir, name), text);

describe('teardown keeps uncommitted work on a named ref', () => {
	test('staged, modified and untracked files all survive removal', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const mainBefore = await git(projectDir, ['rev-parse', 'main']);
			await put(worktree.dir, 'staged.txt', 'staged\n');
			await git(worktree.dir, ['add', '--', 'staged.txt']);
			await put(worktree.dir, 'src/a.txt', 'a modified\n');
			await put(worktree.dir, 'untracked.txt', 'new\n');
			const teardown = await removeRunWorktree(projectDir, worktree, ['rec-1']);
			expect(teardown.kind).toBe('removed');
			expect(teardown.kept?.ref).toBe(REF);
			expect(existsSync(worktree.dir)).toBe(false);
			expect(await show(projectDir, `${REF}:staged.txt`)).toBe('staged');
			expect(await show(projectDir, `${REF}:src/a.txt`)).toBe('a modified');
			expect(await show(projectDir, `${REF}:untracked.txt`)).toBe('new');
			expect(await show(projectDir, `${REF}^2:staged.txt`)).toBe('staged');
			expect(await git(projectDir, ['branch', '--list', worktree.branch])).toBe('');
			expect(await git(projectDir, ['rev-parse', 'main'])).toBe(mainBefore);
			const paths = teardown.kept?.files.working.map((change) => change.path).sort();
			expect(paths).toEqual(['src/a.txt', 'staged.txt', 'untracked.txt']);
		});
	});

	test('a path staged and then edited again keeps both versions', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await put(worktree.dir, 'src/a.txt', 'staged version\n');
			await git(worktree.dir, ['add', '--', 'src/a.txt']);
			await put(worktree.dir, 'src/a.txt', 'edited again\n');
			await removeRunWorktree(projectDir, worktree);
			expect(await show(projectDir, `${REF}^2:src/a.txt`)).toBe('staged version');
			expect(await show(projectDir, `${REF}:src/a.txt`)).toBe('edited again');
		});
	});

	test('a staged addition later deleted from disk is in I and not in W', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await put(worktree.dir, 'gone.txt', 'briefly\n');
			await git(worktree.dir, ['add', '--', 'gone.txt']);
			await rm(join(worktree.dir, 'gone.txt'));
			await put(worktree.dir, 'src/a.txt', 'keeps the keep non-empty\n');
			await removeRunWorktree(projectDir, worktree);
			expect(await show(projectDir, `${REF}^2:gone.txt`)).toBe('briefly');
			const working = await git(projectDir, ['ls-tree', '-r', '--name-only', REF]);
			expect(working.split('\n')).not.toContain('gone.txt');
		});
	});

	test('a staged rename is reported as a rename', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await rename(join(worktree.dir, 'src/a.txt'), join(worktree.dir, 'src/b.txt'));
			await git(worktree.dir, ['add', '-A']);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown.kept?.files.staged).toEqual([
				{ from: 'src/a.txt', path: 'src/b.txt', status: 'R' },
			]);
		});
	});

	test('a clean checkout gets no ref and is removed as before', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toEqual({ kept: undefined, kind: 'removed' });
			expect(await git(projectDir, ['for-each-ref', 'refs/aidd/kept/'])).toBe('');
		});
	});

	test('.aidd and gitignored files are not kept, and .aidd alone counts as clean', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await mkdir(join(worktree.dir, '.aidd'), { recursive: true });
			await put(worktree.dir, '.aidd/note.md', 'tracked metadata\n');
			await git(worktree.dir, ['add', '-f', '--', '.aidd/note.md']);
			await git(worktree.dir, ['commit', '-m', 'track metadata']);
			// The live branch takes that commit, so only the .aidd edits below could count as work.
			await git(projectDir, ['merge', '-q', '--ff-only', worktree.branch]);
			await put(worktree.dir, '.aidd/note.md', 'changed metadata\n');
			await git(worktree.dir, ['add', '-f', '--', '.aidd/note.md']);
			await put(worktree.dir, '.aidd/ignored.md', 'ignored\n');
			const onlyMetadata = await keepRunWork(worktree.dir, trailers(), {
				base: worktree.baseSha,
				dir: projectDir,
				ref: worktree.target,
			});
			expect(onlyMetadata).toMatchObject({ kind: 'none' });
			await put(worktree.dir, 'src/a.txt', 'source\n');
			await git(worktree.dir, ['add', '--', 'src/a.txt']);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(await show(projectDir, `${REF}:.aidd/note.md`)).toBe('tracked metadata');
			expect(await show(projectDir, `${REF}^2:.aidd/note.md`)).toBe('tracked metadata');
			const named = teardown.kept?.files.working.map((change) => change.path);
			expect(named).toEqual(['src/a.txt']);
		});
	});

	test('an edit hidden by assume-unchanged, and a force-added ignored file, are both kept', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await git(worktree.dir, ['update-index', '--assume-unchanged', '--', 'src/a.txt']);
			await put(worktree.dir, 'src/a.txt', 'edited behind the flag\n');
			await put(worktree.dir, '.gitignore', 'build/\n');
			await mkdir(join(worktree.dir, 'build'), { recursive: true });
			await put(worktree.dir, 'build/out.txt', 'forced\n');
			await git(worktree.dir, ['add', '-f', '--', 'build/out.txt']);
			const teardown = await removeRunWorktree(projectDir, worktree, ['rec-1']);
			expect(teardown.kept?.ref).toBe(REF);
			expect(await show(projectDir, `${REF}:src/a.txt`)).toBe('edited behind the flag');
			expect(await show(projectDir, `${REF}:build/out.txt`)).toBe('forced');
			expect(await show(projectDir, `${REF}^2:build/out.txt`)).toBe('forced');
		});
	});

	test('a nested git checkout, untracked or staged, keeps the checkout and its content', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const nested = join(worktree.dir, 'vendor', 'lib');
			await mkdir(nested, { recursive: true });
			await git(nested, ['init', '-q']);
			await put(nested, 'only-here.txt', 'nested bytes\n');
			await put(worktree.dir, 'src/a.txt', 'outer work\n');
			// With no commit of its own, git can't index the nested repo at all.
			const noCommit = await removeRunWorktree(projectDir, worktree, ['rec-1']);
			expect(noCommit.kind).toBe('kept');
			const commit = ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit'];
			await git(nested, [...commit, '-q', '--allow-empty', '-m', 'n']);
			const reason = 'it holds a nested git checkout, which a kept ref cannot restore';
			const untracked = await removeRunWorktree(projectDir, worktree, ['rec-1']);
			expect(untracked).toMatchObject({ kind: 'kept', reason });
			await git(worktree.dir, ['add', '--', 'vendor/lib']);
			const staged = await removeRunWorktree(projectDir, worktree, ['rec-1']);
			expect(staged).toMatchObject({ kind: 'kept', reason });
			expect(existsSync(join(nested, 'only-here.txt'))).toBe(true);
			expect(await git(projectDir, ['for-each-ref', 'refs/aidd/kept/'])).toBe('');
		});
	});

	test('a skip-worktree entry keeps the checkout, with its reason', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await git(worktree.dir, ['update-index', '--skip-worktree', '--', 'src/a.txt']);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({
				kind: 'kept',
				reason: 'the index has skip-worktree entries',
			});
			expect(existsSync(worktree.dir)).toBe(true);
		});
	});

	test('an unmerged index keeps the checkout, with its reason', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const blob = await git(worktree.dir, ['rev-parse', 'HEAD:src/a.txt']);
			const zero = '0'.repeat(40);
			const info = [
				`0 ${zero}\tsrc/a.txt`,
				`100644 ${blob} 1\tsrc/a.txt`,
				`100644 ${blob} 2\tsrc/a.txt`,
				`100644 ${blob} 3\tsrc/a.txt`,
				'',
			].join('\n');
			const fed = Bun.spawnSync(['git', '-C', worktree.dir, 'update-index', '--index-info'], {
				stdin: new TextEncoder().encode(info),
				windowsHide: true,
			});
			expect(fed.exitCode).toBe(0);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({
				kind: 'kept',
				reason: 'the index has unmerged entries',
			});
			expect(existsSync(worktree.dir)).toBe(true);
		});
	});

	test('kept refs verify against their own name and shape', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await put(worktree.dir, 'src/a.txt', 'work\n');
			await removeRunWorktree(projectDir, worktree, ['rec-1']);
			const tip = await git(projectDir, ['rev-parse', REF]);
			await git(projectDir, ['update-ref', 'refs/aidd/kept/other', tip]);
			const head = await git(projectDir, ['rev-parse', 'main']);
			await git(projectDir, ['update-ref', 'refs/aidd/kept/plain', head]);
			const found = await findKeptWork(projectDir);
			const byRef = Object.fromEntries(found.map((item) => [item.ref, item]));
			expect(byRef[REF]?.kind).toBe('verified');
			expect(byRef['refs/aidd/kept/other']).toMatchObject({
				kind: 'unverified',
				reason: 'its run trailer names another run',
			});
			expect(byRef['refs/aidd/kept/plain']).toMatchObject({ kind: 'unverified' });
		});
	});
});

function trailers() {
	return {
		branch: 'aidd/run-r1',
		keptAt: '2026-12-18T00:00:00Z',
		records: [],
		runId: 'r1',
		worktree: '',
	};
}
