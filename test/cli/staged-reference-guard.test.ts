import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentEvent } from 'aidd-shared/backends/types';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import {
	checkStagedReferences,
	settleStagedReferenceOutcome,
	stagedReferenceFindings,
} from '../../cli/src/orchestrator/run/staged-reference-guard.ts';
import {
	createOrchestratorTestContext,
	initializeGitProject,
	plan,
	rootDir,
	runGit,
	SequencedBackend,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// Layer 2 of runs-never-commit-staged-skill-references: a run whose own commits add, change or
// delete a staged reference is never accepted, whatever let the copy into the commit.

const { cleanup, makeStore } = createOrchestratorTestContext('staged-reference-guard');
afterAll(cleanup);

const staged = '.aidd/docs/reference/ref.md';
const stagedReferences = { guarded: [staged], staged: [staged] };

async function commitFile(projectDir: string, path: string, body: string): Promise<string> {
	await mkdir(join(projectDir, path, '..'), { recursive: true });
	await writeFile(join(projectDir, path), body);
	await runGit(projectDir, ['add', '-f', path]);
	await runGit(projectDir, ['commit', '-q', '-m', `add ${path}`]);
	return await git(projectDir, ['rev-parse', 'HEAD']);
}

describe('checkStagedReferences', () => {
	test("records a commit that adds a staged copy, and settles the run's success to exit 80", async () => {
		const store = await makeStore('unit-violation');
		await initializeGitProject(store.projectDir);
		const hash = await commitFile(store.projectDir, staged, '# ref\n');
		const acc = createRunAccumulator('guard_test', Date.now());
		acc.commitsCreated.push({ hash, subject: 'refresh' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([
			{ commit: hash, path: staged, status: 'A' },
		]);
		expect(
			settleStagedReferenceOutcome(acc, orchestratorExitCodes.success, 'completed'),
		).toEqual({
			exitCode: orchestratorExitCodes.stagedReferenceCommitted,
			stopReason: 'exit_error',
		});
		expect(stagedReferenceFindings(acc)[0]).toContain(`${staged} (A in ${hash.slice(0, 8)})`);
	});

	test('passes a commit that leaves every staged path alone', async () => {
		const store = await makeStore('unit-clean');
		await initializeGitProject(store.projectDir);
		const hash = await commitFile(store.projectDir, 'src/work.ts', 'export {};\n');
		const acc = createRunAccumulator('guard_test', Date.now());
		acc.commitsCreated.push({ hash, subject: 'work' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([]);
	});

	test('fails closed on a commit whose changes cannot be read', async () => {
		const store = await makeStore('unit-unreadable');
		await initializeGitProject(store.projectDir);
		const acc = createRunAccumulator('guard_test', Date.now());
		const missing = 'f'.repeat(40);
		acc.commitsCreated.push({ hash: missing, subject: 'gone' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([{ commit: missing }]);
		expect(stagedReferenceFindings(acc)[0]).toContain('its changes could not be read');
	});
});

function completesWith(paths: string[]): AgentEvent[] {
	return [
		...paths.map(
			(path) =>
				({ args: { file_path: path }, tool: 'edit', type: 'tool_call' }) as AgentEvent,
		),
		{
			chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
			type: 'assistant_text',
		},
		{ exitCode: 0, filesModified: [], type: 'done' },
	];
}

async function lastRun(store: FileAiddStore): Promise<{ exitCode: number; summary: string }> {
	const lines = (await readFile(join(store.metadataDir, 'runs.jsonl'), 'utf8'))
		.trim()
		.split('\n');
	return JSON.parse(lines.at(-1) ?? '{}') as { exitCode: number; summary: string };
}

describe('the staged-reference guard through a real run', () => {
	// The agent adds a .gitignore negation mid-run and commits a staged copy with its own work.
	// The run isn't accepted: it ends with exit 80, names the path and commit, awards nothing, and
	// the worktree finalizer is handed exit 80, which discards the worktree instead of merging it.
	test(
		'a run that commits a staged copy ends with exit 80 and its worktree is not merged',
		async () => {
			const store = await makeStore('run-violation');
			await initializeGitProject(store.projectDir);
			let finalizedWith: number | undefined;
			const backend = new SequencedBackend(
				[completesWith(['src/feature.ts', staged])],
				async () => {
					await writeFile(join(store.projectDir, '.gitignore'), '!*.md\n');
					await commitFile(
						store.projectDir,
						'src/feature.ts',
						'export const feature = 1;\n',
					);
					await commitFile(store.projectDir, staged, '# ref\n');
				},
			);

			const exitCode = await runOrchestrator(
				{
					...plan(store.projectDir),
					worktree: { baseSha: 'base', branch: 'aidd/guard', dir: store.projectDir },
				},
				{
					backend,
					finalizeWorktree: async (code) => {
						finalizedWith = code;
						return { evidenceFiles: 0, mergeStatus: 'discarded' };
					},
					rootDir,
					stagedReferences,
					store,
				},
			);

			expect(exitCode).toBe(orchestratorExitCodes.stagedReferenceCommitted);
			expect(finalizedWith).toBe(orchestratorExitCodes.stagedReferenceCommitted);
			const run = await lastRun(store);
			expect(run.summary).toContain('staged_reference_committed');
			expect(run.summary).toContain(staged);
			expect((await store.readFeature('feature-core')).status).not.toBe('completed');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'the same run without the staged copy completes',
		async () => {
			const store = await makeStore('run-clean');
			await initializeGitProject(store.projectDir);
			let iteration = 0;
			const backend = new SequencedBackend([completesWith(['src/feature.ts'])], async () => {
				iteration += 1;
				await commitFile(
					store.projectDir,
					'src/feature.ts',
					`export const feature = ${iteration};\n`,
				);
			});

			const exitCode = await runOrchestrator(plan(store.projectDir), {
				backend,
				rootDir,
				stagedReferences,
				store,
			});

			expect(exitCode).toBe(orchestratorExitCodes.success);
		},
		slowOrchestratorTestTimeoutMs,
	);
});
