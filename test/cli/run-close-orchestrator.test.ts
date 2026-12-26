import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentEvent } from 'aidd-shared/backends/types';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import {
	validateFeatureCollection,
	validateFeatureContract,
} from 'aidd-shared/metadata/features/validation';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	addFeature,
	createOrchestratorTestContext,
	initializeGitProject,
	plan,
	reportedCommit,
	rootDir,
	runGit,
	SequencedBackend,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';
import { agentFutureStamp } from './_helpers/run-close-fixture.ts';

const { cleanup, makeStore } = createOrchestratorTestContext('run-close');
afterAll(cleanup);

/** The agent's completion as tonight's runs left it: flipped on disk, future-dated, no list. */
async function flipOnDisk(store: FileAiddStore, id: string): Promise<void> {
	const path = join(store.metadataDir, 'features', id, 'feature.json');
	const feature = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
	await writeFile(
		path,
		`${JSON.stringify({ ...feature, completedAt: agentFutureStamp, passes: true, status: 'completed', updatedAt: agentFutureStamp }, null, '\t')}\n`,
	);
}

async function commit(projectDir: string, path: string, message: string): Promise<void> {
	await mkdir(join(projectDir, 'src'), { recursive: true });
	await writeFile(join(projectDir, path), `// ${message}\n`);
	await runGit(projectDir, ['add', path]);
	await runGit(projectDir, ['commit', '-q', '-m', message]);
}

function completes(id: string): AgentEvent[] {
	return [
		{ args: { file_path: 'src/feature.ts' }, tool: 'edit', type: 'tool_call' },
		{
			chunk: `AIDD_RESULT: {"featureId":"${id}","status":"completed","passes":true}\n`,
			type: 'assistant_text',
		},
		{ exitCode: 0, filesModified: [], type: 'done' },
	];
}

async function lastRun(store: FileAiddStore): Promise<{ stopReason: string; summary: string }> {
	const lines = (await readFile(join(store.metadataDir, 'runs.jsonl'), 'utf8'))
		.trim()
		.split('\n');
	return JSON.parse(lines.at(-1) ?? '{}') as { stopReason: string; summary: string };
}

describe('the run-close stamp through a real run', () => {
	test(
		'a completed run dates the record from aidd and files only the run’s own paths',
		async () => {
			const store = await makeStore('in-place-success');
			await initializeGitProject(store.projectDir);
			const own = reportedCommit(store.projectDir);
			const events = [...own.events, ...completes('feature-core')];
			const backend = new SequencedBackend([events], async () => {
				await commit(store.projectDir, 'src/feature.ts', 'feature work');
				await own.report();
				// A concurrent session's commit inside the iteration's range, to a path the run
				// never recorded or named.
				await commit(store.projectDir, 'src/theirs.ts', 'concurrent session');
				await flipOnDisk(store, 'feature-core');
			});
			const startedAt = Date.now();

			const exitCode = await runOrchestrator(plan(store.projectDir), {
				backend,
				rootDir,
				store,
			});

			expect(exitCode).toBe(orchestratorExitCodes.success);
			const record = await store.readFeature('feature-core');
			expect(record.affectedFiles).toEqual(['src/feature.ts']);
			expect(record.updatedAt).toBe(record.completedAt);
			expect(Date.parse(record.completedAt as string)).toBeGreaterThanOrEqual(startedAt);
			expect(Date.parse(record.completedAt as string)).toBeLessThanOrEqual(Date.now());
			// check-features passes the record: no future stamp, no missing-affectedFiles warning.
			expect(validateFeatureContract(record, Date.now())).toEqual([]);
			expect(validateFeatureCollection([record]).warnings).toEqual([]);
			expect((await lastRun(store)).summary).toContain(
				'run close: aidd set completedAt and updatedAt',
			);
		},
		slowOrchestratorTestTimeoutMs,
	);

	// The stamp lands in the run's store; a parked merge publishes nothing, so the terminal summary
	// must say staged, never that aidd set the canonical record's fields.
	test('a worktree run whose merge parks reports the stamp as staged, not set', async () => {
		const store = await makeStore('worktree-parked-summary');
		const backend = new SequencedBackend(
			[
				[
					{
						chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
						type: 'assistant_text',
					},
					{ exitCode: 0, filesModified: [], type: 'done' },
				],
			],
			() => flipOnDisk(store, 'feature-core'),
		);
		const worktree = { baseSha: 'base', branch: 'aidd/run-parked', dir: store.projectDir };
		let summary = '';

		const exitCode = await runOrchestrator(
			{ ...plan(store.projectDir), worktree },
			{
				backend,
				finalizeWorktree: async () => ({
					evidenceFiles: 0,
					mergeStatus: 'blocked' as const,
					overrideExitCode: orchestratorExitCodes.mergeConflictParked,
				}),
				observer: {
					onFinalSummary: (final) => {
						summary = final.summary;
					},
				},
				rootDir,
				store,
			},
		);

		expect(exitCode).toBe(orchestratorExitCodes.mergeConflictParked);
		expect(summary).toContain('run close: aidd staged completedAt and updatedAt');
		expect(summary).toContain('in the run worktree, published to the canonical record only');
		expect(summary).toContain('worktree merge parked');
		expect(summary).not.toContain('aidd set completedAt');
	});

	// A backend that reports its writes only in its closing `done.filesModified` still gives the
	// run evidence for the path in a shared checkout.
	test(
		'a done-only backend report files the path in place',
		async () => {
			const store = await makeStore('done-only-report');
			await initializeGitProject(store.projectDir);
			const backend = new SequencedBackend(
				[
					[
						{
							chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
							type: 'assistant_text',
						},
						{ exitCode: 0, filesModified: ['src/feature.ts'], type: 'done' },
					],
				],
				async () => {
					await commit(store.projectDir, 'src/feature.ts', 'feature work');
					await flipOnDisk(store, 'feature-core');
				},
			);

			const exitCode = await runOrchestrator(plan(store.projectDir), {
				backend,
				rootDir,
				store,
			});

			expect(exitCode).toBe(orchestratorExitCodes.success);
			expect((await store.readFeature('feature-core')).affectedFiles).toEqual([
				'src/feature.ts',
			]);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'a run that accepts a completion and then stops leaves the agent’s fields alone',
		async () => {
			const store = await makeStore('accepted-then-stopped');
			await addFeature(store, 'feature-two', 2);
			await initializeGitProject(store.projectDir);
			const own = reportedCommit(store.projectDir);
			const backend = new SequencedBackend(
				[
					[...own.events, ...completes('feature-core')],
					[{ exitCode: 0, filesModified: [], type: 'done' }],
				],
				async (callIndex) => {
					if (callIndex === 0) {
						await commit(store.projectDir, 'src/feature.ts', 'feature work');
						await own.report();
						await flipOnDisk(store, 'feature-core');
						return;
					}
					await writeFile(join(store.metadataDir, '.stop'), '');
				},
			);

			const exitCode = await runOrchestrator(plan(store.projectDir), {
				backend,
				rootDir,
				store,
			});

			expect(exitCode).toBe(orchestratorExitCodes.success);
			expect((await lastRun(store)).stopReason).toBe('stop_requested');
			expect(backend.calls).toBe(2);
			const record = await store.readFeature('feature-core');
			expect(record).toMatchObject({
				completedAt: agentFutureStamp,
				status: 'completed',
				updatedAt: agentFutureStamp,
			});
			expect(record).not.toHaveProperty('affectedFiles');
		},
		slowOrchestratorTestTimeoutMs,
	);
});
