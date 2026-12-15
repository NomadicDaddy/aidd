import { afterAll, describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreePlan } from 'aidd-shared/plan/types';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { readGitHead } from 'aidd-shared/lib/gitHead';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { stampRunClose } from '../../cli/src/orchestrator/run/run-close-stamp.ts';
import { finalizeRunWorktree } from '../../cli/src/orchestrator/run/worktree-evidence.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { seedWorktreeMetadata } from '../../cli/src/orchestrator/run/worktree-metadata-session.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	acceptedRun,
	agentCompleted,
	agentFutureStamp,
	commitFiles,
	featureId,
	inPlacePlan,
	makeProject,
} from './_helpers/run-close-fixture.ts';

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

const success = orchestratorExitCodes.success;

/** A canonical project, the run's real worktree, and the worktree's seeded store: the same three
 * pieces a `--worktree` run has (app.ts builds deps.store on the worktree directory). */
async function worktreeRun(name: string) {
	const root = await testTempDir(`run-close-worktree-${name}`);
	roots.push(root);
	const canonical = await makeProject(root);
	// Canonical holds the record before the run: open, undated.
	await canonical.store.writeFeature(
		agentCompleted({ completedAt: undefined, passes: false, status: 'in_progress' }),
	);
	const worktree = (await createRunWorktree(canonical.projectDir, 'run1', {
		baseDir: join(root, 'wt'),
	})) as WorktreePlan;
	const session = await seedWorktreeMetadata(canonical.projectDir, worktree.dir);
	const runStore = new FileAiddStore(worktree.dir);
	// The agent flips the record in the run's store, future-dated and with no list.
	await runStore.writeFeature(agentCompleted());
	const plan = { ...inPlacePlan(canonical.projectDir), worktree };
	return { canonical, plan, runStore, session, worktree };
}

async function canonicalRecord(projectDir: string): Promise<Record<string, unknown>> {
	const path = join(projectDir, '.aidd', 'features', featureId, 'feature.json');
	return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

describe('stampRunClose in a run worktree', () => {
	// The stamp reads git's paths as project-relative because aidd attributes a commit only to a
	// project at its repository's root. A nested project has no HEAD of its own: it gets no run
	// worktree, and the iteration's HEAD reads give no commit range, so no path is ever attributed.
	test('a nested project gets no run worktree and no HEAD to attribute commits from', async () => {
		const root = await testTempDir('run-close-worktree-nested');
		roots.push(root);
		const { projectDir, repoDir } = await makeProject(root, 'apps/keep');

		expect(await readGitHead(repoDir)).toBeString();
		expect(await readGitHead(projectDir)).toBeUndefined();
		expect(
			await createRunWorktree(projectDir, 'run1', { baseDir: join(root, 'wt') }),
		).toBeNull();
	});

	// The checkout is private, so every path its attributed commits changed is the run's: a shell-only
	// backend's, and a build step's output beside a path the backend did report.
	test('files every path of an attributed commit, reported or not', async () => {
		const run = await worktreeRun('mixed');
		const shellOnly = await commitFiles(run.worktree.dir, { 'src/shell.ts': 'x\n' }, 'shell');
		const mixed = await commitFiles(
			run.worktree.dir,
			{ 'dist/built.js': 'y\n', 'src/edited.ts': 'z\n' },
			'edit plus build output',
		);
		const acc = acceptedRun({ hashes: [shellOnly, mixed], reportedPaths: ['src/edited.ts'] });

		await stampRunClose({ store: run.runStore }, run.plan, acc, 'completed', success);

		expect((await run.runStore.readFeature(featureId)).affectedFiles).toEqual([
			'dist/built.js',
			'src/edited.ts',
			'src/shell.ts',
		]);
	});

	test('a successful merge publishes the stamp to the canonical record', async () => {
		const run = await worktreeRun('merged');
		const hash = await commitFiles(run.worktree.dir, { 'src/a.ts': 'x\n' }, 'feature work');
		const acc = acceptedRun({ hashes: [hash], reportedPaths: ['src/a.ts'] });
		await stampRunClose({ store: run.runStore }, run.plan, acc, 'completed', success);
		const stamped = await run.runStore.readFeature(featureId);

		const finalization = await finalizeRunWorktree({
			exitCode: success,
			projectDir: run.canonical.projectDir,
			session: run.session,
			worktree: run.worktree,
		});

		expect(finalization.mergeStatus).toBe('merged');
		expect(await canonicalRecord(run.canonical.projectDir)).toMatchObject({
			affectedFiles: ['src/a.ts'],
			completedAt: stamped.completedAt,
			status: 'completed',
			updatedAt: stamped.completedAt,
		});
		expect(stamped.completedAt).not.toBe(agentFutureStamp);
	});

	test('a refused merge leaves the canonical record exactly as it was', async () => {
		const run = await worktreeRun('refused');
		const hash = await commitFiles(run.worktree.dir, { 'src/a.ts': 'x\n' }, 'feature work');
		const acc = acceptedRun({ hashes: [hash], reportedPaths: ['src/a.ts'] });
		const before = await canonicalRecord(run.canonical.projectDir);
		await stampRunClose({ store: run.runStore }, run.plan, acc, 'completed', success);
		// A dirty canonical tree blocks the merge, so the run parks.
		await writeFile(join(run.canonical.projectDir, 'base.ts'), 'operator edit\n');

		const finalization = await finalizeRunWorktree({
			exitCode: success,
			projectDir: run.canonical.projectDir,
			session: run.session,
			worktree: run.worktree,
		});

		expect(finalization.overrideExitCode).toBe(orchestratorExitCodes.mergeConflictParked);
		expect(await canonicalRecord(run.canonical.projectDir)).toEqual(before);
	});
});
