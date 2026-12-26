import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreePlan } from 'aidd-shared/plan/types';

import { defaultWebConfig } from 'aidd-shared/config';
import { type CliActiveRunRecord, readCliActiveRunRecords } from 'aidd-shared/metadata/active-runs';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { classifyWebRun } from 'aidd-shared/runs/outcome';
import { eq } from 'drizzle-orm';

import type { MergeConflictResolver } from '../../cli/src/orchestrator/run/merge-resolver.ts';

import { createWorkerWebDatabase } from '../../backend/src/db/client.ts';
import { runs } from '../../backend/src/db/schema.ts';
import { CliActiveRunHeartbeat } from '../../cli/src/orchestrator/active-run-heartbeat.ts';
import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { finalizeRunWorktree } from '../../cli/src/orchestrator/run/worktree-evidence.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { seedWorktreeMetadata } from '../../cli/src/orchestrator/run/worktree-metadata-session.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	completeFeature,
	createOrchestratorTestContext,
	FakeBackend,
	plan,
	rootDir,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// remediation-20261222-merge-back-hook-refusal-is-reported: a merge-back a git hook refuses has no
// file in conflict. The run says the hook refused it and what the hook printed, starts no conflict
// resolver, and never advises resolving a conflict.

// Assembled here, so that this file holds nothing a leak guard would take for a key.
const planted = ['gh', 'p_', 'a1B2'.repeat(9)].join('');

const { cleanup, makeStore } = createOrchestratorTestContext('merge-hook-refusal');
afterAll(cleanup);

/** A project whose main moved on while its run committed `runFile` in a worktree. */
async function divergedRun(
	root: string,
	runFile: string,
): Promise<{ live: string; projectDir: string; tip: string; worktree: WorktreePlan }> {
	const projectDir = join(root, 'project');
	await mkdir(projectDir, { recursive: true });
	await git(projectDir, ['init', '-q', '-b', 'main']);
	await appendFile(
		join(projectDir, '.git', 'config'),
		'[user]\n\temail = test@aidd.local\n\tname = aidd test\n',
	);
	await writeFile(join(projectDir, '.gitignore'), '/.aidd/\n');
	await commit(projectDir, 'file.txt', 'base\n');
	const worktree = await createRunWorktree(projectDir, 'run1', { baseDir: join(root, 'wt') });
	if (worktree === null) throw new Error('no run worktree');
	await commit(worktree.dir, runFile, 'from the run\n');
	await commit(projectDir, 'file.txt', 'moved on\n');
	return {
		live: await git(projectDir, ['rev-parse', 'HEAD']),
		projectDir,
		tip: await git(worktree.dir, ['rev-parse', 'HEAD']),
		worktree,
	};
}

async function commit(dir: string, name: string, contents: string): Promise<void> {
	await writeFile(join(dir, name), contents);
	await git(dir, ['add', '.']);
	await git(dir, ['commit', '-q', '-m', `change ${name}`]);
}

async function refuseWith(projectDir: string, hook: string): Promise<void> {
	const path = join(projectDir, '.git', 'hooks', hook);
	await mkdir(join(projectDir, '.git', 'hooks'), { recursive: true });
	await writeFile(path, `#!/bin/sh\necho "leak guard: ${hook} found ${planted}"\nexit 1\n`);
	await chmod(path, 0o755);
}

/** Finalizes the run and reads its outcome back from the ledger line and the heartbeat a run writes. */
async function mergeBack(run: { projectDir: string; worktree: WorktreePlan }, scope: string) {
	let resolverCalls = 0;
	const resolveConflict: MergeConflictResolver = async () => {
		resolverCalls++;
		return false;
	};
	const finalization = await finalizeRunWorktree({
		exitCode: orchestratorExitCodes.success,
		projectDir: run.projectDir,
		resolveConflict,
		session: await seedWorktreeMetadata(run.projectDir, run.worktree.dir),
		worktree: run.worktree,
	});
	const store = await makeStore(scope);
	const backend = new FakeBackend(
		[
			{
				chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
				type: 'assistant_text',
			},
			{ exitCode: 0, filesModified: ['x.ts'], type: 'done' },
		],
		() => completeFeature(store, 'feature-core'),
	);
	const heartbeat = await CliActiveRunHeartbeat.start(plan(store.projectDir), {});
	if (heartbeat === undefined) throw new Error('no heartbeat');
	const exitCode = await runOrchestrator(plan(store.projectDir), {
		backend,
		finalizeWorktree: async () => finalization,
		observer: heartbeat.observer,
		rootDir,
		runId: heartbeat.id,
		store,
	});
	await heartbeat.dispose();
	const [record] = await readCliActiveRunRecords(store.projectDir, { includeCompleted: true });
	if (record === undefined) throw new Error('no heartbeat record');
	const lines = (await readFile(metadataPath(store.projectDir, 'runs.jsonl'), 'utf8'))
		.split('\n')
		.filter((line) => line.trim() !== '');
	const ledger = JSON.parse(lines.at(-1) ?? '{}') as { stopReason: string; summary: string };
	return { exitCode, finalization, ledger, record, resolverCalls };
}

/** The panel's row for the run, written from its last heartbeat. */
async function panelRow(root: string, record: CliActiveRunRecord) {
	const web = { ...defaultWebConfig, allowedRoots: [root], dataDir: join(root, 'data') };
	const database = await createWorkerWebDatabase(web, root);
	try {
		await database.commands.terminalizeRun({
			completedAt: Date.now(),
			continuationValue: 'none',
			durationMs: 1000,
			finalStatus: 'waiting_approval',
			record,
		});
		const [row] = await database.db.select().from(runs).where(eq(runs.id, record.id));
		return row;
	} finally {
		await database.close();
	}
}

async function expectUntouched(run: Awaited<ReturnType<typeof divergedRun>>): Promise<void> {
	expect(await git(run.projectDir, ['rev-parse', 'HEAD'])).toBe(run.live);
	expect(await git(run.projectDir, ['rev-parse', run.worktree.branch])).toBe(run.tip);
	expect(existsSync(run.worktree.dir)).toBe(true);
}

describe('a merge-back a git hook refuses', () => {
	for (const hook of ['pre-merge-commit', 'commit-msg']) {
		test(
			`by ${hook} is reported as the hook's refusal, with its message and no secret`,
			async () => {
				const root = await testTempDir('merge-hook-refusal');
				try {
					const run = await divergedRun(root, 'added.txt');
					await refuseWith(run.projectDir, hook);

					const result = await mergeBack(run, `refused-${hook}`);

					expect(result.finalization.mergeStatus).toBe('blocked');
					expect(result.resolverCalls).toBe(0);
					expect(result.exitCode).toBe(orchestratorExitCodes.mergeConflictParked);
					expect(result.ledger.stopReason).toBe('merge_hook_refused');
					expect(result.ledger.summary).toContain(
						'a git hook, or git itself, refused the merge commit',
					);
					expect(result.ledger.summary).toContain(`leak guard: ${hook} found [REDACTED]`);
					expect(result.ledger.summary).not.toContain(planted);
					expect(result.ledger.summary).not.toContain('resolve the run branch');
					// The panel must know the result, or it stores none and can't find the kept work.
					expect(await panelRow(root, result.record)).toMatchObject({
						stopReason: 'merge_hook_refused',
						worktreeMergeStatus: 'blocked',
					});
					await expectUntouched(run);
				} finally {
					await removeTempTree(root);
				}
			},
			slowOrchestratorTestTimeoutMs,
		);
	}

	test(
		"a merge commit git itself cannot make is reported the same way, with git's reason",
		async () => {
			const root = await testTempDir('merge-hook-signing');
			try {
				const run = await divergedRun(root, 'added.txt');
				await git(run.projectDir, ['config', 'commit.gpgsign', 'true']);
				await git(run.projectDir, ['config', 'gpg.program', 'no-such-signing-program']);

				const result = await mergeBack(run, 'refused-signing');

				expect(result.resolverCalls).toBe(0);
				expect(result.ledger.stopReason).toBe('merge_hook_refused');
				expect(result.ledger.summary).toContain('no-such-signing-program');
				await expectUntouched(run);
			} finally {
				await removeTempTree(root);
			}
		},
		slowOrchestratorTestTimeoutMs,
	);

	test('is shown as its own park, not as a merge to resolve', () => {
		const outcome = classifyWebRun({
			exitCode: 77,
			status: 'waiting_approval',
			stopReason: 'merge_hook_refused',
		});
		expect(outcome.label).toBe('Parked: git hook');
		expect(outcome.title).not.toContain('manual resolution');
	});
});

test(
	'a real conflict still goes to the resolver and is reported as a conflict, hook or not',
	async () => {
		const root = await testTempDir('merge-hook-conflict');
		try {
			const run = await divergedRun(root, 'file.txt');
			await refuseWith(run.projectDir, 'pre-merge-commit');

			const result = await mergeBack(run, 'conflict');

			expect(result.finalization.mergeStatus).toBe('conflict');
			expect(result.resolverCalls).toBe(1);
			expect(result.ledger.stopReason).toBe('merge_conflict_parked');
			expect(result.ledger.summary).toContain('resolve the run branch manually');
			await expectUntouched(run);
		} finally {
			await removeTempTree(root);
		}
	},
	slowOrchestratorTestTimeoutMs,
);
