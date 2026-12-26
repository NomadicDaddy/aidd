import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { keptMetadataDir } from '../../cli/src/orchestrator/run/worktree-metadata-keep.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { rollbackWorktreeRun } from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	canonicalStore,
	discardedRun,
	discardedRunRoots,
	featurePath,
} from './_helpers/discarded-run-fixture.ts';
import { gitHeavyPlan } from './_helpers/orchestrator-fixture.ts';

// A coding run whose orchestration throws never reaches finalization; app.ts rolls it back. Its
// .aidd edits are kept as a discarded run's are.

afterAll(async () => {
	for (const root of discardedRunRoots) await removeTempTree(root);
});

describe('a coding run rolled back after a thrown error', () => {
	/** The rollback app.ts runs when the orchestration throws. */
	async function rollBack(run: Awaited<ReturnType<typeof discardedRun>>): Promise<string> {
		const { projectDir } = run.canonical;
		const plan = gitHeavyPlan(projectDir, []);
		plan.worktree = run.worktree;
		await rollbackWorktreeRun(plan, () => Promise.resolve(undefined), { session: run.session });
		return keptMetadataDir(projectDir, 'run1');
	}

	test('keeps its changed files and the deleted list, and the store is unchanged', async () => {
		const run = await discardedRun('throw');
		const before = await canonicalStore(run.canonical.projectDir);
		const kept = await rollBack(run);
		expect(await readFile(join(kept, 'files', 'CHANGELOG.md'), 'utf8')).toBe('## run entry\n');
		expect(await readFile(join(kept, 'files', featurePath), 'utf8')).toContain('run edit');
		expect(await readFile(join(kept, 'deleted.txt'), 'utf8')).toBe('old-notes.md\n');
		expect(existsSync(run.worktree.dir)).toBe(false);
		expect(await canonicalStore(run.canonical.projectDir)).toEqual(before);
	});

	test('keeps the worktree when the copy fails', async () => {
		const run = await discardedRun('throw-copy-fails');
		const target = keptMetadataDir(run.canonical.projectDir, 'run1');
		await mkdir(join(target, '..'), { recursive: true });
		await writeFile(target, 'a file where the folder belongs');
		await rollBack(run);
		expect(existsSync(join(run.worktree.dir, '.aidd', 'CHANGELOG.md'))).toBe(true);
	});

	test('keeps the worktree when its .aidd cannot be listed', async () => {
		const run = await discardedRun('throw-unlisted', false);
		await removeTempTree(join(run.worktree.dir, '.aidd'));
		await writeFile(join(run.worktree.dir, '.aidd'), 'not a folder');
		await rollBack(run);
		expect(existsSync(run.worktree.dir)).toBe(true);
	});

	test('removes the worktree as before when nothing changed', async () => {
		const run = await discardedRun('throw-no-edits', false);
		const kept = await rollBack(run);
		expect(existsSync(kept)).toBe(false);
		expect(existsSync(run.worktree.dir)).toBe(false);
	});

	test('writes no copy when finalization had already removed the worktree', async () => {
		const run = await discardedRun('throw-after-teardown');
		await removeRunWorktree(run.canonical.projectDir, run.worktree);
		expect(existsSync(await rollBack(run))).toBe(false);
	});
});
