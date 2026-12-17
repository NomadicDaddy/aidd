import { describe, expect, test } from 'bun:test';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreePlan } from 'aidd-shared/plan/types';

import type { MergeCheck } from '../../cli/src/orchestrator/run/staged-reference-landing.ts';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import { checkStagedReferences } from '../../cli/src/orchestrator/run/staged-reference-guard.ts';
import { finalizationOutcome } from '../../cli/src/orchestrator/run/finalization-outcome.ts';
import { finalizeRunWorktree } from '../../cli/src/orchestrator/run/worktree-evidence.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { seedWorktreeMetadata } from '../../cli/src/orchestrator/run/worktree-metadata-session.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { plan } from './_helpers/orchestrator-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// The commit the staged-reference guard checked is the only commit merge-back may take: the guard
// reads the run branch's tip, and finalization merges that exact commit, or nothing when the branch
// has moved on or can't be read.

const stagedReferences = { guarded: ['.aidd/docs/reference/ref.md'] };

async function projectWithRunWorktree(root: string): Promise<{
	projectDir: string;
	worktree: WorktreePlan;
}> {
	const projectDir = join(root, 'project');
	await mkdir(projectDir, { recursive: true });
	await git(projectDir, ['init', '-q', '-b', 'main']);
	await appendFile(
		join(projectDir, '.git', 'config'),
		'[user]\n\temail = test@aidd.local\n\tname = aidd test\n',
	);
	await writeFile(join(projectDir, '.gitignore'), '/.aidd/\n');
	await writeFile(join(projectDir, 'file.txt'), 'base\n');
	await git(projectDir, ['add', '.']);
	await git(projectDir, ['commit', '-q', '-m', 'base']);
	const worktree = await createRunWorktree(projectDir, 'run1', { baseDir: join(root, 'wt') });
	if (worktree === null) throw new Error('no run worktree');
	return { projectDir, worktree };
}

async function commitIn(dir: string, file: string): Promise<string> {
	await writeFile(join(dir, file), `${file}\n`);
	await git(dir, ['add', file]);
	await git(dir, ['commit', '-q', '-m', file]);
	return await git(dir, ['rev-parse', 'HEAD']);
}

function mergeCheck(tip: string | undefined): MergeCheck | undefined {
	return tip === undefined ? undefined : { guarded: stagedReferences.guarded, tip };
}

async function checkedTip(projectDir: string, worktree: WorktreePlan): Promise<string | undefined> {
	const acc = createRunAccumulator('merge_tip_test', Date.now());
	await checkStagedReferences(acc, { ...plan(projectDir), worktree }, { stagedReferences });
	expect(acc.stagedReferenceGuard?.violations).toEqual([]);
	return acc.stagedReferenceGuard?.checkedTip;
}

describe('the checked tip is the merged tip', () => {
	test('finalization merges exactly the commit the guard checked', async () => {
		const root = await testTempDir('staged-merge-tip-same');
		try {
			const { projectDir, worktree } = await projectWithRunWorktree(root);
			const work = await commitIn(worktree.dir, 'a.txt');
			const tip = await checkedTip(projectDir, worktree);
			expect(tip).toBe(work);
			const session = await seedWorktreeMetadata(projectDir, worktree.dir);

			const finalization = await finalizeRunWorktree({
				mergeCheck: mergeCheck(tip),
				exitCode: orchestratorExitCodes.success,
				projectDir,
				session,
				worktree,
			});

			expect(finalization.mergeStatus).toBe('merged');
			expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(work);
		} finally {
			await removeTempTree(root);
		}
	});

	test('a commit added to the run branch after the check is not merged', async () => {
		const root = await testTempDir('staged-merge-tip-moved');
		try {
			const { projectDir, worktree } = await projectWithRunWorktree(root);
			await commitIn(worktree.dir, 'a.txt');
			const tip = await checkedTip(projectDir, worktree);
			const base = await git(projectDir, ['rev-parse', 'HEAD']);
			await commitIn(worktree.dir, 'late.txt');
			const session = await seedWorktreeMetadata(projectDir, worktree.dir);

			const finalization = await finalizeRunWorktree({
				mergeCheck: mergeCheck(tip),
				exitCode: orchestratorExitCodes.success,
				projectDir,
				session,
				worktree,
			});

			expect(finalization.mergeStatus).toBe('blocked');
			expect(finalization.overrideExitCode).toBe(orchestratorExitCodes.mergeConflictParked);
			expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(base);
		} finally {
			await removeTempTree(root);
		}
	});

	test('a run branch git cannot resolve fails the guard', async () => {
		const root = await testTempDir('staged-merge-tip-unreadable');
		try {
			const { projectDir, worktree } = await projectWithRunWorktree(root);
			await commitIn(worktree.dir, 'a.txt');
			await git(worktree.dir, ['update-ref', '-d', `refs/heads/${worktree.branch}`]);
			const acc = createRunAccumulator('merge_tip_test', Date.now());

			await checkStagedReferences(
				acc,
				{ ...plan(projectDir), worktree },
				{ stagedReferences },
			);

			expect(acc.stagedReferenceGuard?.violations).toEqual([
				{ commit: `${worktree.baseSha}..${worktree.branch}` },
			]);
			expect(acc.stagedReferenceGuard?.checkedTip).toBeUndefined();
		} finally {
			await removeTempTree(root);
		}
	});

	// What merge-back takes is the run branch, so the guard reads the branch, not wherever the
	// worktree's HEAD happens to point.
	test('the guard checks the run branch even when the worktree HEAD is elsewhere', async () => {
		const root = await testTempDir('staged-merge-tip-detached');
		try {
			const { projectDir, worktree } = await projectWithRunWorktree(root);
			const work = await commitIn(worktree.dir, 'a.txt');
			await git(worktree.dir, ['checkout', '-q', '--detach', worktree.baseSha]);

			expect(await checkedTip(projectDir, worktree)).toBe(work);
		} finally {
			await removeTempTree(root);
		}
	});

	// With no checked tip (no staged references to guard), merge-back takes the run branch by name,
	// as it always has: work the agent committed on a detached HEAD, off that branch, stays out.
	test('without a checked tip, detached work off the run branch is not merged', async () => {
		const root = await testTempDir('staged-merge-tip-unchecked');
		try {
			const { projectDir, worktree } = await projectWithRunWorktree(root);
			const base = await git(projectDir, ['rev-parse', 'HEAD']);
			await git(worktree.dir, ['checkout', '-q', '--detach']);
			await commitIn(worktree.dir, 'detached.txt');
			const session = await seedWorktreeMetadata(projectDir, worktree.dir);

			await finalizeRunWorktree({
				mergeCheck: undefined,
				exitCode: orchestratorExitCodes.success,
				projectDir,
				session,
				worktree,
			});

			expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(base);
		} finally {
			await removeTempTree(root);
		}
	});
});

// A conflict resolver writes a merge commit the guard never saw, and canonical fast-forwards onto
// it. Every commit that landing would bring is checked against canonical's tip first.
describe('the landing after a resolved conflict', () => {
	async function conflictedRun(root: string): Promise<{
		live: string;
		projectDir: string;
		tip: string;
		worktree: WorktreePlan;
	}> {
		const { projectDir, worktree } = await projectWithRunWorktree(root);
		await writeFile(join(worktree.dir, 'file.txt'), 'from the run\n');
		await git(worktree.dir, ['commit', '-q', '-am', 'run edit']);
		const tip = await checkedTip(projectDir, worktree);
		if (tip === undefined) throw new Error('the guard checked no tip');
		await writeFile(join(projectDir, 'file.txt'), 'from canonical\n');
		await git(projectDir, ['commit', '-q', '-am', 'canonical edit']);
		return { live: await git(projectDir, ['rev-parse', 'HEAD']), projectDir, tip, worktree };
	}

	function resolver(addStagedCopy: boolean) {
		return async (scratch: string): Promise<boolean> => {
			await writeFile(join(scratch, 'file.txt'), 'resolved\n');
			await git(scratch, ['add', 'file.txt']);
			if (addStagedCopy) {
				await mkdir(join(scratch, '.aidd', 'docs', 'reference'), { recursive: true });
				await writeFile(join(scratch, stagedReferences.guarded[0] ?? ''), '# ref\n');
				await git(scratch, ['add', '-f', stagedReferences.guarded[0] ?? '']);
			}
			await git(scratch, ['commit', '-q', '--no-edit']);
			return true;
		};
	}

	for (const addStagedCopy of [false, true]) {
		test(
			addStagedCopy
				? 'a resolver commit that adds a staged copy is refused'
				: 'an ordinary resolved conflict lands',
			async () => {
				const root = await testTempDir(`staged-merge-resolved-${String(addStagedCopy)}`);
				try {
					const { live, projectDir, tip, worktree } = await conflictedRun(root);
					const session = await seedWorktreeMetadata(projectDir, worktree.dir);

					const finalization = await finalizeRunWorktree({
						exitCode: orchestratorExitCodes.success,
						mergeCheck: mergeCheck(tip),
						projectDir,
						resolveConflict: resolver(addStagedCopy),
						session,
						worktree,
					});

					if (addStagedCopy) {
						expect(finalization.mergeStatus).toBe('refused');
						expect(
							finalization.landingRefusal?.refused.map(({ origin }) => origin),
						).toEqual(['conflict-resolution']);
						expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(live);
					} else {
						expect(finalization.mergeStatus).toBe('merged');
						expect(await git(projectDir, ['rev-parse', 'HEAD^1'])).toBe(live);
						expect(await git(projectDir, ['rev-parse', 'HEAD^2'])).toBe(tip);
					}
				} finally {
					await removeTempTree(root);
				}
			},
		);
	}

	// Roger #100138: git's own clean merge can bring a guarded path, here by moving a file the run
	// added into a folder canonical renamed. It's the scratch merge's, not a resolver's.
	test('a guarded path from a clean scratch merge is credited to it, not a resolver', async () => {
		const root = await testTempDir('staged-merge-dir-rename');
		try {
			const { projectDir, worktree } = await projectWithRunWorktree(root);
			await git(projectDir, ['config', 'merge.directoryRenames', 'true']);
			await mkdir(join(projectDir, 'stage'), { recursive: true });
			await commitIn(projectDir, 'stage/a.md');
			await commitIn(projectDir, 'stage/b.md');
			await git(worktree.dir, ['merge', '-q', '--ff-only', 'main']);
			await mkdir(join(projectDir, '.aidd', 'docs'), { recursive: true });
			await git(projectDir, ['mv', 'stage', '.aidd/docs/reference']);
			await git(projectDir, ['commit', '-q', '-m', 'move stage under the staged references']);
			const live = await git(projectDir, ['rev-parse', 'HEAD']);
			await mkdir(join(worktree.dir, 'stage'), { recursive: true });
			const tip = await commitIn(worktree.dir, 'stage/ref.md');
			const session = await seedWorktreeMetadata(projectDir, worktree.dir);

			const finalization = await finalizeRunWorktree({
				exitCode: orchestratorExitCodes.success,
				mergeCheck: mergeCheck(tip),
				projectDir,
				resolveConflict: async () => {
					throw new Error('a clean merge never calls the resolver');
				},
				session,
				worktree,
			});

			expect(finalization.mergeStatus).toBe('refused');
			expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(live);
			const refused = finalization.landingRefusal?.refused ?? [];
			expect(refused.map(({ origin, path }) => ({ origin, path }))).toEqual([
				{ origin: 'scratch-merge', path: '.aidd/docs/reference/ref.md' },
			]);
			const { summary } = finalizationOutcome('run', finalization, 77, projectDir);
			expect(summary).toContain('(scratch merge) touches .aidd/docs/reference/ref.md');
			expect(summary).toContain('the scratch merge commit was discarded');
			expect(summary).not.toContain('resolver');
		} finally {
			await removeTempTree(root);
		}
	});
});
