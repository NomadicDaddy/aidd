import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { planReap } from '../../backend/src/services/run/worktreeReap.ts';
import {
	carryOutReap,
	PART_MAY_BE_DELETED,
} from '../../backend/src/services/run/worktreeReapRemoval.ts';
import { refusedBeforeDeleting } from '../../shared/src/lib/git-worktree-refusal.ts';
import { BRANCH, branchExists, deadRun, git } from './_helpers/dead-run-worktree.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// `git worktree remove` can exit non-zero after it has deleted part of the checkout and its
// registration. Only a refusal git gives before deleting anything may be reported as "kept,
// nothing was deleted"; any other failure is partial and carries git's message (Roger #101174).

describe('which git messages are refusals before anything is deleted', () => {
	test.each([
		[
			"fatal: cannot remove a locked working tree;\nuse 'remove -f -f' to override or unlock first",
			true,
		],
		["fatal: '/x/wt' contains modified or untracked files, use --force to delete it", true],
		['fatal: validation failed, cannot remove working tree: /x/wt/.git does not exist', true],
		["fatal: '/x' is a main working tree", true],
		["error: failed to delete '/x/wt': Permission denied", false],
		['', false],
	])('%p', (stderr, refused) => {
		expect(refusedBeforeDeleting(stderr)).toBe(refused);
	});
});

// A process whose working directory is inside the checkout stops Windows deleting that folder, so
// git deletes the files around it, drops the registration and then fails.
test.if(process.platform === 'win32')(
	'a removal that fails part way through is partial, with git’s message',
	async () => {
		const { project, root, worktree } = await deadRun();
		await mkdir(join(worktree, 'held'));
		await writeFile(join(worktree, 'held', 'keep.txt'), 'tracked\n');
		git(worktree, 'add', '.');
		git(worktree, 'commit', '-q', '-m', 'held');
		git(project, 'merge', '-q', '--ff-only', BRANCH);
		const holder = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 20000)'], {
			cwd: join(worktree, 'held'),
			stderr: 'ignore',
			stdout: 'ignore',
			windowsHide: true,
		});
		try {
			const plan = await planReap(project, worktree, BRANCH);
			if (plan.kind !== 'plan')
				throw new Error(`expected a plan, got ${JSON.stringify(plan)}`);
			const outcome = await carryOutReap(project, plan);
			expect(outcome).toMatchObject({ kind: 'partial' });
			const reason = outcome.kind === 'partial' ? outcome.reason : '';
			expect(reason).toContain('git stopped while removing it (error: failed to delete');
			expect(reason).toContain(PART_MAY_BE_DELETED);
			expect(branchExists(project)).toBe(true);
		} finally {
			holder.kill();
			await holder.exited;
			await removeTempTree(root);
		}
	},
	30_000,
);
