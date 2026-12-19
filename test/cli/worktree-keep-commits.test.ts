import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { WorktreePlan } from '../../shared/src/plan/types.ts';

import { findKeptWork } from '../../cli/src/orchestrator/run/kept-work.ts';
import { keptSentence } from '../../cli/src/orchestrator/run/kept-work-text.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { commitFile, git, initProject } from './_helpers/held-run-fixture.ts';

// A run that ends without merging, on a clean checkout, with commits only its own branch holds:
// teardown deletes that branch, so the commits are kept first on refs/aidd/kept/<runId> as a W/I
// pair with no changes whose first parent is the run head (remediation-20261219-blocked-run-
// loses-its-commits). The one question is whether the live branch holds the head.

const REF = 'refs/aidd/kept/r1';

interface Run {
	projectDir: string;
	worktree: WorktreePlan;
}

async function withRun(body: (run: Run) => Promise<void>): Promise<void> {
	const root = await testTempDir('aidd-keep-commits-');
	try {
		const projectDir = await initProject(root);
		const worktree = await createRunWorktree(projectDir, 'r1', { baseDir: join(root, 'wt') });
		if (worktree === null) throw new Error('the run worktree was not created');
		await body({ projectDir, worktree });
	} finally {
		await removeTempTree(root);
	}
}

async function refExists(projectDir: string, ref: string): Promise<boolean> {
	return (await git(projectDir, ['for-each-ref', '--format=%(refname)', ref])) === ref;
}

async function branchExists(projectDir: string, branch: string): Promise<boolean> {
	return (await git(projectDir, ['branch', '--list', branch])) !== '';
}

describe('commits only the run branch holds are kept before it is deleted', () => {
	test('a clean run with its own commit keeps it on the kept ref, and the branch goes', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const tip = await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			const teardown = await removeRunWorktree(projectDir, worktree, ['rec-1']);
			expect(teardown.kind).toBe('removed');
			expect(existsSync(worktree.dir)).toBe(false);
			expect(await branchExists(projectDir, worktree.branch)).toBe(false);
			// The pair's first parent is the run tip, and it holds no changes of its own.
			expect(await git(projectDir, ['rev-parse', `${REF}^1`])).toBe(tip);
			expect(await git(projectDir, ['rev-parse', `${REF}^{tree}`])).toBe(
				await git(projectDir, ['rev-parse', `${tip}^{tree}`]),
			);
			expect(await git(projectDir, ['log', '-1', '--format=%s', REF])).toBe(
				'aidd: commits kept from run r1',
			);
			const found = await findKeptWork(projectDir);
			expect(found).toMatchObject([{ kind: 'verified', ref: REF }]);
			expect(teardown.kept).toMatchObject({ parent: tip, records: ['rec-1'], ref: REF });
			expect(teardown.kept && keptSentence(teardown.kept)).toContain(
				`git branch <name> ${REF}^1`,
			);
		});
	});

	test("another run's branch holding the head doesn't count, so the pair is still written", async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const tip = await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			await git(projectDir, ['branch', 'aidd/run-other', tip]);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown.kind).toBe('removed');
			expect(await git(projectDir, ['rev-parse', `${REF}^1`])).toBe(tip);
		});
	});

	test('a run with no commits leaves no kept ref', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({ kind: 'removed' });
			expect(teardown.kept).toBeUndefined();
			expect(await refExists(projectDir, REF)).toBe(false);
		});
	});

	test('a run whose commits the live branch holds leaves no kept ref', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			await git(projectDir, ['merge', '-q', '--ff-only', worktree.branch]);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({ kind: 'removed' });
			expect(await refExists(projectDir, REF)).toBe(false);
		});
	});

	test('the merge target is the branch recorded at start, not the HEAD switched to since', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const target = await git(projectDir, ['symbolic-ref', 'HEAD']);
			expect(worktree.target).toBe(target);
			const tip = await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			// The operator switches the checkout mid-run to a branch that happens to hold the tip.
			await git(projectDir, ['switch', '-q', '-c', 'operator-side', tip]);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({ kind: 'removed' });
			expect(await git(projectDir, ['rev-parse', `${REF}^1`])).toBe(tip);
		});
	});

	test('the recorded target holding the tip leaves no kept ref, whatever HEAD is now', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const tip = await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			await git(projectDir, ['merge', '-q', '--ff-only', worktree.branch]);
			await git(projectDir, ['switch', '-q', '-c', 'operator-side', `${tip}^`]);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({ kind: 'removed' });
			expect(await refExists(projectDir, REF)).toBe(false);
		});
	});

	test('a run with no target and no commits of its own, like a joined hold, keeps nothing', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const joined = { ...worktree };
			delete joined.target;
			const teardown = await removeRunWorktree(projectDir, joined);
			expect(teardown).toMatchObject({ kind: 'removed' });
			expect(teardown.kept).toBeUndefined();
			expect(await refExists(projectDir, REF)).toBe(false);
		});
	});

	test('a run started on a detached checkout keeps its commits', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const tip = await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			const detached = { ...worktree };
			delete detached.target;
			await git(projectDir, ['merge', '-q', '--ff-only', worktree.branch]);
			const teardown = await removeRunWorktree(projectDir, detached);
			expect(teardown).toMatchObject({ kind: 'removed' });
			expect(await git(projectDir, ['rev-parse', `${REF}^1`])).toBe(tip);
		});
	});

	test('a kept ref that cannot be written keeps the branch and the worktree', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const tip = await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			// A ref below the kept ref's name makes git refuse to create it (a directory conflict).
			await git(projectDir, ['update-ref', `${REF}/blocker`, tip]);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown.kind).toBe('kept');
			expect(existsSync(worktree.dir)).toBe(true);
			expect(await git(projectDir, ['rev-parse', worktree.branch])).toBe(tip);
			expect(await refExists(projectDir, REF)).toBe(false);
		});
	});

	test("the checkpoint prune removes the run's checkpoints and leaves the kept ref", async () => {
		await withRun(async ({ projectDir, worktree }) => {
			const tip = await commitFile(worktree.dir, 'src/feature.ts', 'export const x = 1;\n');
			const checkpoint = 'refs/aidd-checkpoints/r1/iteration-1';
			await git(projectDir, ['update-ref', checkpoint, tip]);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown.kind).toBe('removed');
			expect(await refExists(projectDir, checkpoint)).toBe(false);
			expect(await git(projectDir, ['rev-parse', `${REF}^1`])).toBe(tip);
		});
	});
});
