import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	carryOutReap,
	KEPT_BRANCH_MOVED,
	planReap,
	reapRunWorktree,
} from '../../backend/src/services/run/worktreeReap.ts';
import {
	KEPT_FOREIGN,
	KEPT_UNCHECKED,
	KEPT_UNCOMMITTED,
	KEPT_UNMERGED,
} from '../../backend/src/services/run/worktreeReapChecks.ts';
import { KEPT_UNPERSISTED } from '../../backend/src/services/run/worktreeReapEvidence.ts';
import { BRANCH, branchExists, deadRun, git, iterationFile } from './_helpers/dead-run-worktree.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// The orphan sweeper used to force-remove a dead run's checkout and delete its branch with no
// checks, losing unmerged commits and the only copy of its iteration logs
// (audit-git-destructive-safety-1792505776). It now deletes only what it can account for, and
// leaves git's own refusals in force when it deletes.

type Arrange = (project: string, worktree: string) => Promise<unknown> | unknown;

const kept: [string, string, Arrange][] = [
	[
		'an unmerged commit on its branch',
		KEPT_UNMERGED,
		(_p, w) => git(w, 'commit', '-q', '--allow-empty', '-m', 'x'),
	],
	[
		'an unmerged HEAD whose recorded branch is gone',
		KEPT_UNMERGED,
		(p, w) => {
			git(w, 'checkout', '-q', '--detach');
			git(w, 'commit', '-q', '--allow-empty', '-m', 'x');
			git(p, 'branch', '-D', BRANCH);
		},
	],
	[
		'an unmerged branch while its HEAD is merged',
		KEPT_UNMERGED,
		(_p, w) => {
			git(w, 'checkout', '-q', '--detach');
			git(w, 'commit', '-q', '--allow-empty', '-m', 'x');
			git(w, 'branch', '-f', BRANCH, 'HEAD');
			git(w, 'checkout', '-q', '--detach', 'HEAD~1');
		},
	],
	[
		'an uncommitted file',
		KEPT_UNCOMMITTED,
		(_p, w) => writeFile(join(w, 'half-done.txt'), 'work\n'),
	],
	[
		'an iteration log with no copy',
		KEPT_UNPERSISTED,
		(_p, w) => iterationFile(w, '001.log', 'only copy\n'),
	],
	[
		'a log and json copied onto different stems',
		KEPT_UNPERSISTED,
		async (p, w) => {
			await iterationFile(w, '001.log', 'log\n');
			await iterationFile(w, '001.json', '{"i":1}\n');
			await iterationFile(p, '007.log', 'log\n');
			await iterationFile(p, '008.log', 'other\n');
			await iterationFile(p, '008.json', '{"i":1}\n');
		},
	],
	[
		'iteration evidence that cannot be read',
		KEPT_UNCHECKED,
		async (_p, w) => {
			await mkdir(join(w, '.aidd'), { recursive: true });
			await writeFile(join(w, '.aidd', 'iterations'), 'not a folder\n');
		},
	],
];

describe('the orphan reaper keeps a dead run’s worktree and branch when deleting would lose work', () => {
	test.each(kept)(
		'%s',
		async (_name, reason, arrange) => {
			const { project, root, worktree } = await deadRun();
			try {
				await arrange(project, worktree);
				const outcome = await reapRunWorktree(project, worktree, BRANCH);
				expect(outcome).toEqual({
					branch: BRANCH,
					kind: 'kept',
					reason,
					worktreePath: worktree,
				});
				expect(existsSync(worktree)).toBe(true);
			} finally {
				await removeTempTree(root);
			}
		},
		30_000,
	);

	test('a folder that is not a linked worktree of the project', async () => {
		const { project, root } = await deadRun();
		try {
			const stray = join(root, 'stray');
			await mkdir(stray);
			expect(await reapRunWorktree(project, stray, null)).toMatchObject({
				kind: 'kept',
				reason: KEPT_FOREIGN,
			});
			expect(existsSync(stray)).toBe(true);
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);

	test('a check that misses its deadline', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			expect(await planReap(project, worktree, BRANCH, 1)).toMatchObject({
				kind: 'kept',
				reason: KEPT_UNCHECKED,
			});
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);
});

describe('deleting leaves git’s own refusals in force', () => {
	const late: [string, Arrange, 'kept' | 'partial', boolean][] = [
		[
			'an edit made after the checks',
			(_p, w) => writeFile(join(w, 'late.txt'), 'late\n'),
			'kept',
			true,
		],
		['a locked worktree', (p, w) => git(p, 'worktree', 'lock', w), 'kept', true],
		[
			'a branch moved after the checks',
			(_p, w) => git(w, 'commit', '-q', '--allow-empty', '-m', 'late'),
			'partial',
			false,
		],
	];
	test.each(late)(
		'%s',
		async (_name, arrange, kind, worktreeStays) => {
			const { project, root, worktree } = await deadRun();
			try {
				const plan = await planReap(project, worktree, BRANCH);
				expect(plan.kind).toBe('plan');
				if (plan.kind !== 'plan') return;
				await arrange(project, worktree);
				const outcome = await carryOutReap(project, plan);
				expect(outcome.kind).toBe(kind);
				if (kind === 'partial')
					expect(outcome).toMatchObject({ reason: KEPT_BRANCH_MOVED });
				else
					expect(outcome).toMatchObject({
						reason: expect.stringMatching(/^git refused to remove it/),
					});
				expect(existsSync(worktree)).toBe(worktreeStays);
				expect(branchExists(project)).toBe(true);
			} finally {
				await removeTempTree(root);
			}
		},
		30_000,
	);

	test('a merged run whose evidence pairs already have copies is removed with its branch', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			await iterationFile(worktree, '001.log', 'the run\n');
			await iterationFile(worktree, '001.json', '{"i":1}\n');
			// Finalization renumbers the pair onto the project's next free stem.
			await iterationFile(project, '007.log', 'the run\n');
			await iterationFile(project, '007.json', '{"i":1}\n');
			expect(await reapRunWorktree(project, worktree, BRANCH)).toEqual({ kind: 'removed' });
			expect(existsSync(worktree)).toBe(false);
			expect(branchExists(project)).toBe(false);
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);
});
