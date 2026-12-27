import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreePlan } from '../../shared/src/plan/types.ts';

import { gitTimed } from '../../cli/src/orchestrator/run/git-timed.ts';
import { findKeptWork } from '../../cli/src/orchestrator/run/kept-work.ts';
import { keptWorkNote } from '../../cli/src/orchestrator/run/kept-work-text.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { type RemoveWorktree, tearDown } from '../../cli/src/orchestrator/run/worktree-teardown.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { pastDeadline } from '../_helpers/missed-deadline.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { git, initProject } from './_helpers/held-run-fixture.ts';

// Every way teardown can fail after the work is kept leaves what is left in place and says so:
// git's own deadline, a message that is not a refusal, a throw, and a branch that moved. The kept
// ref is found again from its own trailers, with no pointer or ledger line.

const REF = 'refs/aidd/kept/r1';
const RUN = { records: ['rec-1'], runId: 'r1' };
const CHECKPOINT = 'refs/aidd-checkpoints/r1/iteration-1';

interface Run {
	projectDir: string;
	worktree: WorktreePlan;
}

async function withDirtyRun(body: (run: Run) => Promise<void>): Promise<void> {
	const root = await testTempDir('aidd-teardown-fail-');
	try {
		const projectDir = await initProject(root);
		const worktree = await createRunWorktree(projectDir, 'r1', { baseDir: join(root, 'wt') });
		if (worktree === null) throw new Error('the run worktree was not created');
		await git(projectDir, ['update-ref', CHECKPOINT, worktree.baseSha]);
		await writeFile(join(worktree.dir, 'file.txt'), 'uncommitted\n');
		await body({ projectDir, worktree });
	} finally {
		await removeTempTree(root);
	}
}

async function everythingSurvives({ projectDir, worktree }: Run): Promise<void> {
	expect(existsSync(worktree.dir)).toBe(true);
	expect(await git(projectDir, ['branch', '--list', worktree.branch])).not.toBe('');
	expect(await git(projectDir, ['for-each-ref', '--format=%(refname)', CHECKPOINT])).toBe(
		CHECKPOINT,
	);
	expect(await git(projectDir, ['for-each-ref', '--format=%(refname)', REF])).toBe(REF);
}

const answering =
	(result: Awaited<ReturnType<RemoveWorktree>>): RemoveWorktree =>
	async () =>
		result;

describe('a removal that does not finish keeps what is left', () => {
	test('a message that is not a refusal is partial', async () => {
		await withDirtyRun(async (run) => {
			const failed = answering({
				code: 1,
				stderr: 'error: something else broke',
				stdout: '',
			});
			const teardown = await tearDown(run.projectDir, run.worktree, RUN, failed);
			expect(teardown).toMatchObject({ kind: 'partial' });
			expect('reason' in teardown ? teardown.reason : '').toContain('something else broke');
			await everythingSurvives(run);
		});
	});

	test('an overrun is partial', async () => {
		await withDirtyRun(async (run) => {
			const overran = answering({ code: null, stderr: '', stdout: '' });
			const teardown = await tearDown(run.projectDir, run.worktree, RUN, overran);
			expect(teardown).toMatchObject({ kind: 'partial' });
			expect('reason' in teardown ? teardown.reason : '').toContain('overran its deadline');
			await everythingSurvives(run);
		});
	});

	test('a refusal git gives before deleting anything, with the checkout unchanged, is kept', async () => {
		await withDirtyRun(async (run) => {
			const refused = answering({
				code: 128,
				stderr: 'fatal: cannot remove a locked working tree',
				stdout: '',
			});
			const teardown = await tearDown(run.projectDir, run.worktree, RUN, refused);
			expect(teardown).toMatchObject({ kind: 'kept' });
			await everythingSurvives(run);
		});
	});

	test('git really overruns a deadline: the call is killed and reports no exit code', async () => {
		await withDirtyRun(async ({ projectDir }) => {
			const result = await pastDeadline((timeoutMs) =>
				gitTimed(projectDir, ['status'], { timeoutMs }),
			);
			expect(result.code).toBeNull();
		});
	});

	test('a branch moved after the recheck is not deleted', async () => {
		await withDirtyRun(async (run) => {
			const moved = await git(run.projectDir, ['rev-parse', 'main']);
			const removeThenMove: RemoveWorktree = async (projectDir, dir) => {
				const removed = await gitTimed(projectDir, ['worktree', 'remove', '--force', dir]);
				await git(projectDir, [
					'commit-tree',
					'-p',
					moved,
					'-m',
					'moved',
					`${moved}^{tree}`,
				]).then((commit) =>
					git(projectDir, ['update-ref', `refs/heads/${run.worktree.branch}`, commit]),
				);
				return removed;
			};
			const teardown = await tearDown(run.projectDir, run.worktree, RUN, removeThenMove);
			expect(teardown).toMatchObject({ kind: 'partial' });
			expect('reason' in teardown ? teardown.reason : '').toContain(
				'would not delete the branch',
			);
			expect(await git(run.projectDir, ['branch', '--list', run.worktree.branch])).not.toBe(
				'',
			);
		});
	});
});

describe('kept work is found again from its own trailers', () => {
	test('removal throws after the keep: partial, with the kept ref, and the next run finds it', async () => {
		await withDirtyRun(async (run) => {
			const throwing: RemoveWorktree = async () => {
				throw new Error('injected crash');
			};
			const teardown = await tearDown(run.projectDir, run.worktree, RUN, throwing);
			expect(teardown).toMatchObject({ kept: { ref: REF }, kind: 'partial' });
			expect('reason' in teardown ? teardown.reason : '').toContain('injected crash');
			await everythingSurvives(run);
			const note = keptWorkNote(await findKeptWork(run.projectDir), 'rec-1') ?? '';
			expect(note).toContain(`\`${REF}\` holds work an earlier run (r1) left on your record`);
		});
	});

	test('removal succeeds with no pointer or ledger line: the next run still offers the ref', async () => {
		await withDirtyRun(async ({ projectDir, worktree }) => {
			await removeRunWorktree(projectDir, worktree, ['rec-1']);
			expect(existsSync(worktree.dir)).toBe(false);
			const found = await findKeptWork(projectDir);
			expect(found).toMatchObject([{ kind: 'verified', ref: REF }]);
			expect(keptWorkNote(found, 'rec-1')).toContain('left on your record `rec-1`');
		});
	});
});
