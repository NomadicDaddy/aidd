import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { reapRunWorktree } from '../../backend/src/services/run/worktreeReap.ts';
import { KEPT_UNCHECKED } from '../../backend/src/services/run/worktreeReapChecks.ts';
import { keptHeldReason } from '../../backend/src/services/run/worktreeReapHeld.ts';
import { BRANCH, deadRun, git } from './_helpers/dead-run-worktree.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// A held run's worktree waits for a person (worktree-run-holds-branch-for-review): the reaper keeps
// it by its ledger entry, whatever else is true of it, and still reaps its neighbours.

async function holdInLedger(project: string, runId: string, branch: string, dir: string) {
	await mkdir(join(project, '.aidd'), { recursive: true });
	const pin = { base: 'b', branch, dir, guarded: [], head: 'h', mergeStatus: 'held', runId };
	await writeFile(
		join(project, '.aidd', 'runs.jsonl'),
		`${JSON.stringify({ runId, worktree: pin })}\n`,
	);
}

describe('the orphan reaper and held runs', () => {
	test('keeps the held worktree and reaps a clean neighbour', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			const heldBranch = 'aidd/run-held2';
			const heldDir = join(root, 'wt', 'held2');
			git(project, 'worktree', 'add', '-q', '-b', heldBranch, heldDir);
			await holdInLedger(project, 'held2', heldBranch, heldDir);

			expect(await reapRunWorktree(project, heldDir, heldBranch)).toEqual({
				branch: heldBranch,
				kind: 'kept',
				reason: keptHeldReason('held2'),
				worktreePath: heldDir,
			});
			expect(existsSync(heldDir)).toBe(true);
			expect(await reapRunWorktree(project, worktree, BRANCH)).toMatchObject({
				kind: 'removed',
			});
			expect(existsSync(worktree)).toBe(false);
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);

	test('matches a held entry by branch when the recorded folder differs', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			await holdInLedger(project, 'dead1', BRANCH, join(root, 'elsewhere'));
			expect(await reapRunWorktree(project, worktree, BRANCH)).toMatchObject({
				kind: 'kept',
				reason: keptHeldReason('dead1'),
			});
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);

	test('keeps a worktree that only a pin file names', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			const pins = join(project, '.git', 'aidd', 'held');
			await mkdir(pins, { recursive: true });
			const pin = { base: 'b', branch: BRANCH, dir: worktree, guarded: [], head: 'h' };
			const stored = { pin: { ...pin, runId: 'dead1' }, project };
			await writeFile(join(pins, 'dead1.json'), JSON.stringify(stored));
			expect(await reapRunWorktree(project, worktree, BRANCH)).toMatchObject({
				kind: 'kept',
				reason: keptHeldReason('dead1'),
			});
			// A pin it can't read might name any worktree.
			await writeFile(join(pins, 'dead1.json'), '{}');
			expect(await reapRunWorktree(project, worktree, BRANCH)).toMatchObject({
				kind: 'kept',
				reason: KEPT_UNCHECKED,
			});
			expect(existsSync(worktree)).toBe(true);
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);

	test('keeps every worktree when the run ledger cannot be read', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			// A folder where the ledger file should be: reading it fails with something other than ENOENT.
			await mkdir(join(project, '.aidd', 'runs.jsonl'), { recursive: true });
			expect(await reapRunWorktree(project, worktree, BRANCH)).toMatchObject({
				kind: 'kept',
				reason: KEPT_UNCHECKED,
			});
			expect(existsSync(worktree)).toBe(true);
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);
});
