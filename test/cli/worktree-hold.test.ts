import type { WorktreePlan } from '../../shared/src/plan/types.ts';
import type { HoldInput } from '../../cli/src/orchestrator/run/hold-finalize.ts';

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, spyOn, test } from 'bun:test';

import { finalizeHeldWorktree } from '../../cli/src/orchestrator/run/worktree-hold.ts';
import * as manager from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { seedWorktreeMetadata } from '../../cli/src/orchestrator/run/worktree-metadata-session.ts';
import { worktreeOrchestratorDeps } from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { FileAiddStore } from '../../shared/src/metadata/store.ts';
import { orchestratorExitCodes } from '../../shared/src/orchestrator/result.ts';
import { readHeldPinFile } from '../../shared/src/runs/held-pin-file.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	agentCompleted,
	commitFiles,
	featureId,
	git,
	inPlacePlan,
	makeProject,
} from './_helpers/run-close-fixture.ts';

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

const { flailing, mergeConflictParked, success } = orchestratorExitCodes;

/** A canonical record in progress, and the run's worktree in which the agent completed it. */
async function heldRun(name: string, exitCode: number = success) {
	const root = await testTempDir(`worktree-hold-${name}`);
	roots.push(root);
	const canonical = await makeProject(root);
	await canonical.store.writeFeature(
		agentCompleted({ completedAt: undefined, passes: false, status: 'in_progress' }),
	);
	const worktree = (await manager.createRunWorktree(canonical.projectDir, 'run1', {
		baseDir: join(root, 'wt'),
	})) as WorktreePlan;
	const session = await seedWorktreeMetadata(canonical.projectDir, worktree.dir);
	await new FileAiddStore(worktree.dir).writeFeature(agentCompleted());
	const input: HoldInput = {
		exitCode,
		guarded: [],
		mergeCheck: undefined,
		projectDir: canonical.projectDir,
		session,
		worktree,
	};
	return { canonical, input, worktree };
}

async function canonicalRecord(projectDir: string): Promise<Record<string, unknown>> {
	const path = join(projectDir, '.aidd', 'features', featureId, 'feature.json');
	return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

async function locked(projectDir: string, dir: string): Promise<boolean> {
	const list = await git(projectDir, ['worktree', 'list', '--porcelain']);
	const block = list
		.split(/\r?\n\r?\n/)
		.find((entry) => entry.includes(dir.replaceAll('\\', '/')));
	return block?.includes('\nlocked') ?? false;
}

describe('finalizeHeldWorktree', () => {
	test('holds a success with commits: locked, pinned, main unchanged, record waiting for review', async () => {
		const { canonical, input, worktree } = await heldRun('held');
		const base = await git(canonical.projectDir, ['rev-parse', 'HEAD']);
		const head = await commitFiles(worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
		const result = await finalizeHeldWorktree(input);
		expect(result.mergeStatus).toBe('held');
		expect(result.overrideExitCode).toBe(mergeConflictParked);
		expect(result.held).toEqual({
			base: worktree.baseSha,
			branch: worktree.branch,
			dir: worktree.dir,
			guarded: [],
			head,
			iterations: [],
			publication: expect.any(String),
			runId: 'run1',
			target: await git(canonical.projectDir, ['symbolic-ref', 'HEAD']),
		});
		expect(await git(canonical.projectDir, ['rev-parse', 'HEAD'])).toBe(base);
		expect(existsSync(join(canonical.projectDir, 'src', 'a.ts'))).toBe(false);
		expect(await locked(canonical.projectDir, worktree.dir)).toBe(true);
		// The durable pin, written before the record was published as held.
		expect(await readHeldPinFile(canonical.projectDir, 'run1')).toEqual(result.held);
		const record = await canonicalRecord(canonical.projectDir);
		expect(record).toMatchObject({ passes: false, status: 'blocked' });
		expect(record['completedAt']).toBeUndefined();
		expect(record['shippedVersion']).toBeUndefined();
		expect(record['blockingContext']).toMatchObject({
			held: { branch: worktree.branch, head, runId: 'run1', worktree: worktree.dir },
			kind: 'held-for-review',
		});
	});

	test('a held flailing run keeps its own exit code', async () => {
		const { input, worktree } = await heldRun('flailing', flailing);
		await commitFiles(worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
		const result = await finalizeHeldWorktree(input);
		expect(result.mergeStatus).toBe('held');
		expect(result.overrideExitCode).toBeUndefined();
	});

	test('no commits beyond base: nothing to hold, metadata written back, worktree removed', async () => {
		const { canonical, input, worktree } = await heldRun('noop');
		const result = await finalizeHeldWorktree(input);
		expect(result.mergeStatus).toBe('noop');
		expect(result.overrideExitCode).toBeUndefined();
		expect(existsSync(worktree.dir)).toBe(false);
		expect((await canonicalRecord(canonical.projectDir))['status']).toBe('completed');
	});

	test('no commits but uncommitted source changes: withheld and kept, no override', async () => {
		const { input, worktree } = await heldRun('dirty');
		await writeFile(join(worktree.dir, 'loose.ts'), 'never committed\n');
		const result = await finalizeHeldWorktree(input);
		expect(result).toMatchObject({ mergeStatus: 'withheld' });
		expect(result.withheldReason).toContain('uncommitted source changes');
		expect(result.overrideExitCode).toBeUndefined();
		expect(existsSync(worktree.dir)).toBe(true);
	});

	test('guarded paths with no guard evidence, or a tip past the checked one: withheld, parked', async () => {
		const missing = await heldRun('no-evidence');
		await commitFiles(missing.worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
		const noEvidence = await finalizeHeldWorktree({ ...missing.input, guarded: ['ref.md'] });
		expect(noEvidence.withheldReason).toContain('guard evidence is missing');
		expect(noEvidence.overrideExitCode).toBe(mergeConflictParked);
		expect(await locked(missing.canonical.projectDir, missing.worktree.dir)).toBe(false);

		const moved = await heldRun('moved');
		await commitFiles(moved.worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
		const mergeCheck = { guarded: ['ref.md'], tip: moved.worktree.baseSha };
		const past = await finalizeHeldWorktree({
			...moved.input,
			guarded: ['ref.md'],
			mergeCheck,
		});
		expect(past.withheldReason).toContain('moved past the commit');
		expect(past.mergeStatus).toBe('withheld');
	});

	test('a commit touching a guarded path takes the refused-landing park', async () => {
		const { input, worktree } = await heldRun('refused');
		const head = await commitFiles(worktree.dir, { 'ref.md': 'changed\n' }, 'touch ref');
		const mergeCheck = { guarded: ['ref.md'], tip: head };
		const result = await finalizeHeldWorktree({ ...input, guarded: ['ref.md'], mergeCheck });
		expect(result.mergeStatus).toBe('refused');
		expect(result.landingRefusal?.refused).toEqual([
			expect.objectContaining({ commit: head, origin: 'run-branch', path: 'ref.md' }),
		]);
		expect(result.overrideExitCode).toBe(mergeConflictParked);
	});

	test('a failed lock, or a metadata conflict, withholds the hold', async () => {
		const pre = await heldRun('lock');
		await commitFiles(pre.worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
		await git(pre.canonical.projectDir, ['worktree', 'lock', pre.worktree.dir]);
		const lockFailed = await finalizeHeldWorktree(pre.input);
		expect(lockFailed.withheldReason).toBe('git worktree lock failed');

		const conflict = await heldRun('conflict');
		await commitFiles(conflict.worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
		await conflict.canonical.store.writeFeature(agentCompleted({ status: 'deferred' }));
		const result = await finalizeHeldWorktree(conflict.input);
		expect(result.withheldReason).toBe('a metadata conflict');
		expect(result.metadataConflict).toEqual([`features/${featureId}/feature.json`]);
		expect(existsSync(conflict.worktree.dir)).toBe(true);
		// A hold that published nothing is released: unlocked, and no pin file left behind.
		expect(await locked(conflict.canonical.projectDir, conflict.worktree.dir)).toBe(false);
		expect(await readHeldPinFile(conflict.canonical.projectDir, 'run1')).toBeUndefined();
	});
});

describe('a hold whose publication stops partway', () => {
	test('is withheld but stays locked, and says how to finish it', async () => {
		const { canonical, input, worktree } = await heldRun('pending');
		await commitFiles(worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
		const seam = (): never => {
			throw new Error('the disk went away');
		};
		const result = await finalizeHeldWorktree({ ...input, seam });
		expect(result.mergeStatus).toBe('withheld');
		expect(result.withheldReason).toContain('the disk went away');
		expect(result.withheldReason).toContain('--run run1');
		expect(result.held).toBeUndefined();
		expect(result.overrideExitCode).toBe(mergeConflictParked);
		expect(await locked(canonical.projectDir, worktree.dir)).toBe(true);
	});
});

describe('a --hold coding run never reaches merge-back', () => {
	test('routes to the hold, while a run without --hold still merges', async () => {
		const spy = spyOn(manager, 'mergeRunBack').mockImplementation(() => {
			throw new Error('mergeRunBack must not run');
		});
		try {
			const held = await heldRun('route-held');
			await commitFiles(held.worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
			const plan = {
				...inPlacePlan(held.canonical.projectDir),
				worktree: { ...held.worktree, hold: true as const },
			};
			const deps = worktreeOrchestratorDeps(
				plan,
				{ session: held.input.session },
				held.canonical.store,
				async () => false,
				async () => undefined,
			);
			expect((await deps.finalizeWorktree?.(success, undefined, []))?.mergeStatus).toBe(
				'held',
			);

			const plain = await heldRun('route-plain');
			await commitFiles(plain.worktree.dir, { 'src/a.ts': 'x\n' }, 'work');
			const plainPlan = {
				...inPlacePlan(plain.canonical.projectDir),
				worktree: plain.worktree,
			};
			const plainDeps = worktreeOrchestratorDeps(
				plainPlan,
				{ session: plain.input.session },
				plain.canonical.store,
				async () => false,
				async () => undefined,
			);
			await expect(
				plainDeps.finalizeWorktree?.(success, undefined, []) ?? Promise.resolve(),
			).rejects.toThrow('mergeRunBack must not run');
		} finally {
			spy.mockRestore();
		}
	});
});
