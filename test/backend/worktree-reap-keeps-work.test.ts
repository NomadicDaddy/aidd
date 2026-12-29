import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { planReap, reapRunWorktree } from '../../backend/src/services/run/worktreeReap.ts';
import {
	carryOutReap,
	KEPT_BRANCH_IN_USE,
	KEPT_BRANCH_MOVED,
	KEPT_CHANGED,
} from '../../backend/src/services/run/worktreeReapRemoval.ts';
import {
	KEPT_FOREIGN,
	KEPT_UNCHECKED,
	KEPT_UNCOMMITTED,
	KEPT_UNMERGED,
} from '../../backend/src/services/run/worktreeReapChecks.ts';
import { KEPT_UNPERSISTED } from '../../backend/src/services/run/worktreeReapEvidence.ts';
import {
	EXCLUDE_BLOCK_END,
	EXCLUDE_BLOCK_START,
	excludePattern,
} from '../../shared/src/git/exclude-block.ts';
import { SHARED_COPY_LIST } from '../../shared/src/git/shared-copy-list.ts';
import { BRANCH, branchExists, deadRun, git, iterationFile } from './_helpers/dead-run-worktree.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { pastDeadline } from '../_helpers/missed-deadline.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';

// A check that misses its deadline stops the git it started.
allowProcessStops();

// The orphan sweeper used to force-remove a dead run's checkout and delete its branch with no
// checks, losing unmerged commits and the only copy of its iteration logs
// (audit-git-destructive-safety-1792505776). It now deletes only what it can account for, and
// leaves git's own refusals in force when it deletes.

/** Names `path` as a shared copy's in the repository, as a run's setup does. */
async function hideInRepository(project: string, path: string): Promise<void> {
	const info = join(project, '.git', 'info');
	await mkdir(info, { recursive: true });
	const block = [EXCLUDE_BLOCK_START, excludePattern(path), EXCLUDE_BLOCK_END];
	await writeFile(join(info, 'exclude'), `${block.join('\n')}\n`);
	const list = { copies: [], lines: [path] };
	await writeFile(join(info, SHARED_COPY_LIST), JSON.stringify(list));
}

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
		"a file a shared copy's line hides from git",
		KEPT_UNCOMMITTED,
		async (p, w) => {
			await hideInRepository(p, 'AGENTS.md');
			await writeFile(join(w, 'AGENTS.md'), '# the run wrote this\n');
		},
	],
	[
		'an uncommitted file it could not look for',
		KEPT_UNCHECKED,
		async (p) => {
			await hideInRepository(p, 'AGENTS.md');
			await writeFile(join(p, '.git', 'info', SHARED_COPY_LIST), 'not a list\n');
		},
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
			expect(
				await pastDeadline((ms) => planReap(project, worktree, BRANCH, ms)),
			).toMatchObject({ kind: 'kept', reason: KEPT_UNCHECKED });
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);
});

describe('deleting leaves git’s own refusals in force', () => {
	const REFUSED = expect.stringMatching(/^git refused to remove it/);
	const detach: Arrange = (_p, w) => git(w, 'checkout', '-q', '--detach');
	const late: [string, Arrange | null, Arrange, 'kept' | 'partial', unknown, boolean][] = [
		[
			'an edit made after the checks',
			null,
			(_p, w) => writeFile(join(w, 'late.txt'), 'late\n'),
			'kept',
			REFUSED,
			true,
		],
		['a locked worktree', null, (p, w) => git(p, 'worktree', 'lock', w), 'kept', REFUSED, true],
		[
			'a clean commit on its branch after the checks',
			null,
			(_p, w) => git(w, 'commit', '-q', '--allow-empty', '-m', 'late'),
			'kept',
			KEPT_CHANGED,
			true,
		],
		[
			'a clean detached commit after the checks, its branch unchanged',
			detach,
			(_p, w) => git(w, 'commit', '-q', '--allow-empty', '-m', 'late'),
			'kept',
			KEPT_CHANGED,
			true,
		],
		[
			'a branch moved after the checks, its detached checkout unchanged',
			detach,
			(p) =>
				git(
					p,
					'update-ref',
					`refs/heads/${BRANCH}`,
					git(p, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'late'),
				),
			'partial',
			KEPT_BRANCH_MOVED,
			false,
		],
		[
			'its branch checked out in another worktree at the same commit',
			detach,
			(p, w) => git(p, 'worktree', 'add', '-q', join(w, '..', 'other'), BRANCH),
			'partial',
			KEPT_BRANCH_IN_USE,
			false,
		],
	];
	test.each(late)(
		'%s',
		async (_name, before, arrange, kind, reason, worktreeStays) => {
			const { project, root, worktree } = await deadRun();
			try {
				await before?.(project, worktree);
				const plan = await planReap(project, worktree, BRANCH);
				expect(plan.kind).toBe('plan');
				if (plan.kind !== 'plan') return;
				await arrange(project, worktree);
				expect(await carryOutReap(project, plan)).toMatchObject({ kind, reason });
				expect(existsSync(worktree)).toBe(worktreeStays);
				expect(branchExists(project)).toBe(true);
			} finally {
				await removeTempTree(root);
			}
		},
		30_000,
	);

	test('a removal that misses its deadline keeps everything', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			const plan = await planReap(project, worktree, BRANCH);
			if (plan.kind !== 'plan') throw new Error('expected a plan');
			expect(await pastDeadline((ms) => carryOutReap(project, plan, ms))).toMatchObject({
				kind: 'kept',
				reason: KEPT_UNCHECKED,
			});
			expect(existsSync(worktree)).toBe(true);
			expect(branchExists(project)).toBe(true);
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);

	test('another worktree’s stale registration is left alone', async () => {
		const { project, root, worktree } = await deadRun();
		try {
			const other = join(root, 'wt', 'other');
			git(project, 'worktree', 'add', '-q', '--detach', other);
			await removeTempTree(other);
			expect(await reapRunWorktree(project, worktree, BRANCH)).toEqual({ kind: 'removed' });
			expect(git(project, 'worktree', 'list', '--porcelain')).toContain('prunable');
		} finally {
			await removeTempTree(root);
		}
	}, 30_000);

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
