import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import {
	removeRunWorktree,
	worktreeRemovalBlock,
} from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { rollbackWorktreeRun } from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { git, type HeldRunFixture, makeHeldRun } from './_helpers/held-run-fixture.ts';
import { inPlacePlan } from './_helpers/run-close-fixture.ts';

// Removal never takes a worktree it can't prove is the run's own unlocked checkout: a held run's
// is locked, so neither teardown nor a rollback after the lock removes it.

async function using(body: (fixture: HeldRunFixture) => Promise<void>): Promise<void> {
	const fixture = await makeHeldRun();
	try {
		await body(fixture);
	} finally {
		await removeTempTree(fixture.root);
	}
}

function plan(fixture: HeldRunFixture) {
	const { pin } = fixture;
	return { baseSha: pin.base, branch: pin.branch, dir: pin.dir };
}

describe('removeRunWorktree keeps what it cannot prove it owns', () => {
	test('a locked worktree is kept, with its branch', async () => {
		await using(async (fixture) => {
			expect((await removeRunWorktree(fixture.projectDir, plan(fixture))).kind).toBe('kept');
			expect(existsSync(fixture.pin.dir)).toBe(true);
			expect(await git(fixture.projectDir, ['rev-parse', fixture.pin.branch])).toBe(
				fixture.pin.head,
			);
		});
	});

	test('a rollback after the lock keeps the held worktree', async () => {
		await using(async (fixture) => {
			const runPlan = { ...inPlacePlan(fixture.projectDir), worktree: plan(fixture) };
			await rollbackWorktreeRun(runPlan, async () => undefined);
			expect(existsSync(fixture.pin.dir)).toBe(true);
		});
	});

	test('a folder git does not list is kept', async () => {
		await using(async (fixture) => {
			const stray = join(fixture.root, 'stray');
			await mkdir(stray);
			expect(await worktreeRemovalBlock(fixture.projectDir, stray)).toBe(
				'git does not list it as a worktree',
			);
			const teardown = await removeRunWorktree(fixture.projectDir, {
				...plan(fixture),
				dir: stray,
			});
			expect(teardown.kind).toBe('kept');
			expect(existsSync(stray)).toBe(true);
		});
	});

	test('an unreadable worktree list keeps it', async () => {
		await using(async (fixture) => {
			const notRepo = join(fixture.root, 'not-a-repo');
			await mkdir(notRepo);
			expect(await worktreeRemovalBlock(notRepo, fixture.pin.dir)).toBe(
				'its lock status could not be read',
			);
		});
	});

	test('an unlocked, listed worktree is removed', async () => {
		await using(async (fixture) => {
			await git(fixture.projectDir, ['worktree', 'unlock', fixture.pin.dir]);
			expect((await removeRunWorktree(fixture.projectDir, plan(fixture))).kind).toBe(
				'removed',
			);
			expect(existsSync(fixture.pin.dir)).toBe(false);
		});
	});
});
