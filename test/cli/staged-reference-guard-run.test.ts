import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentEvent } from 'aidd-shared/backends/types';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { parseArgs } from 'aidd-shared/args/index';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import {
	completeFeature,
	config,
	createOrchestratorTestContext,
	gitHeavyPlan,
	initializeGitProject,
	plan,
	reportedCommit,
	rootDir,
	runGit,
	SequencedBackend,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// Layer 2 of runs-never-commit-staged-skill-references through whole runs: a run whose own commits
// touch a staged reference ends without its work being kept.

const { cleanup, makeStore } = createOrchestratorTestContext('staged-reference-guard-run');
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
	// The next two tests' scripted backends make real git commits before their first event. Alone,
	// that silence was at most 345 ms on d9e6c442: 345.1, 325.5 and 296.4 ms in the first test, and
	// 148.6, 178.8 and 171.9 ms in the second. Beside a loaded test/cli run it was 682.7 and
	// 322.9 ms, and the shared 1 s idle limit ended the first test with exit 71 under load
	// (real-work-tests-carry-measured-limits, criterion 1), so both run on gitHeavyPlan's 15 s.
	//
	// The agent adds a .gitignore negation mid-run and commits a staged copy with its own work.
	// The run isn't accepted: it ends with exit 80, names the path and commit, awards nothing, and
	// the worktree finalizer is handed exit 80, which discards the worktree instead of merging it.
	test(
		'a run that commits a staged copy ends with exit 80 and its worktree is not merged',
		async () => {
			const store = await makeStore('run-violation');
			await initializeGitProject(store.projectDir);
			const baseSha = await git(store.projectDir, ['rev-parse', 'HEAD']);
			await runGit(store.projectDir, ['switch', '-q', '-c', 'aidd/guard']);
			let finalizedWith: number | undefined;
			let finalizedTip: string | undefined;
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
					...gitHeavyPlan(store.projectDir),
					worktree: { baseSha, branch: 'aidd/guard', dir: store.projectDir },
				},
				{
					backend,
					finalizeWorktree: async (code, check) => {
						finalizedWith = code;
						finalizedTip = check?.tip;
						return { evidenceFiles: 0, mergeStatus: 'discarded' };
					},
					rootDir,
					stagedReferences,
					store,
				},
			);

			expect(exitCode).toBe(orchestratorExitCodes.stagedReferenceCommitted);
			expect(finalizedWith).toBe(orchestratorExitCodes.stagedReferenceCommitted);
			// The guard read the run branch up to its tip, and finalization is handed that commit.
			expect(finalizedTip).toBe(await git(store.projectDir, ['rev-parse', 'aidd/guard']));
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
			const own = reportedCommit(store.projectDir);
			const events = [...own.events, ...completesWith(['src/feature.ts'])];
			const backend = new SequencedBackend([events], async () => {
				await commitFile(store.projectDir, 'src/feature.ts', 'export const feature = 1;\n');
				await own.report();
				await completeFeature(store, 'feature-core');
			});

			const exitCode = await runOrchestrator(gitHeavyPlan(store.projectDir), {
				backend,
				rootDir,
				stagedReferences,
				store,
			});

			expect(exitCode).toBe(orchestratorExitCodes.success);
			expect(backend.calls).toBe(1);
		},
		slowOrchestratorTestTimeoutMs,
	);

	// A single-agent iteration that times out still goes through finalize, whose read of the
	// iteration's range finds the copy before the run continues to another iteration.
	test(
		'an iteration that commits a staged copy and then times out still ends the run with exit 80',
		async () => {
			const store = await makeStore('run-interrupted');
			await initializeGitProject(store.projectDir);
			const baseSha = await git(store.projectDir, ['rev-parse', 'HEAD']);
			await runGit(store.projectDir, ['switch', '-q', '-c', 'aidd/guard']);
			let iteration = 0;
			const backend = new SequencedBackend(
				[[{ reason: 'idle', type: 'error' }], completesWith(['src/feature.ts'])],
				async () => {
					iteration += 1;
					if (iteration === 1) await commitFile(store.projectDir, staged, '# ref\n');
					else {
						await commitFile(
							store.projectDir,
							'src/feature.ts',
							'export const feature = 1;\n',
						);
					}
				},
			);

			const exitCode = await runOrchestrator(
				{
					...plan(store.projectDir),
					worktree: { baseSha, branch: 'aidd/guard', dir: store.projectDir },
				},
				{
					backend,
					finalizeWorktree: async () => ({ evidenceFiles: 0, mergeStatus: 'discarded' }),
					rootDir,
					stagedReferences,
					store,
				},
			);

			// The interruption keeps its own code, which already discards the worktree.
			expect(exitCode).toBe(orchestratorExitCodes.idleTimeout);
			expect(backend.calls).toBe(1);
			expect((await lastRun(store)).summary).toContain(staged);
		},
		slowOrchestratorTestTimeoutMs,
	);

	// A triumvirate planning stage that fails and is continued past never reaches finalize and records
	// no commits, so the guard reads that iteration's range before the next iteration starts. Without
	// it, the next iteration completes and the worktree merge takes the staged copy.
	test(
		'a triumvirate planner that commits a staged copy and then times out stops the run',
		async () => {
			const store = await makeStore('run-triumvirate-interrupted');
			await initializeGitProject(store.projectDir);
			const baseSha = await git(store.projectDir, ['rev-parse', 'HEAD']);
			await runGit(store.projectDir, ['switch', '-q', '-c', 'aidd/guard']);
			let finalizedWith: number | undefined;
			const backend = new SequencedBackend(
				[
					[{ reason: 'idle', type: 'error' }],
					...triumvirateIteration(completesWith(['src/feature.ts'])),
				],
				async (callIndex) => {
					if (callIndex === 0) await commitFile(store.projectDir, staged, '# ref\n');
					if (callIndex === 4) {
						await commitFile(
							store.projectDir,
							'src/feature.ts',
							'export const feature = 1;\n',
						);
					}
				},
			);
			const triumviratePlan = resolveRunPlan(
				parseArgs([
					'--project-dir',
					store.projectDir,
					'--cli',
					'native',
					'--triumvirate',
					'--secondary-cli',
					'native',
					'--overseer-cli',
					'native',
					'--exec-cli',
					'native',
				]),
				config,
			);

			const exitCode = await runOrchestrator(
				{
					...triumviratePlan,
					worktree: { baseSha, branch: 'aidd/guard', dir: store.projectDir },
				},
				{
					backend,
					backendFactory: () => backend,
					finalizeWorktree: async (code) => {
						finalizedWith = code;
						return { evidenceFiles: 0, mergeStatus: 'discarded' };
					},
					rootDir,
					stagedReferences,
					store,
				},
			);

			expect(backend.calls).toBe(1);
			expect(exitCode).toBe(orchestratorExitCodes.idleTimeout);
			expect(finalizedWith).toBe(orchestratorExitCodes.idleTimeout);
			expect((await lastRun(store)).summary).toContain(staged);
		},
		slowOrchestratorTestTimeoutMs,
	);
});

/** One triumvirate iteration: the two plans, the overseer's go, then this execution stage. */
function triumvirateIteration(execution: AgentEvent[]): AgentEvent[][] {
	const done: AgentEvent = { exitCode: 0, filesModified: [], type: 'done' };
	const says = (text: string): AgentEvent[] => [
		{ chunk: `AIDD_RESULT: ${text}\n`, type: 'assistant_text' },
		done,
	];
	return [
		says('{"planMarkdown":"Primary"}'),
		says('{"planMarkdown":"Secondary"}'),
		says('{"decision":"execute","finalActions":"Implement"}'),
		execution,
	];
}
