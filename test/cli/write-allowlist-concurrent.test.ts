import { afterAll, describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentEvent } from 'aidd-shared/backends/types';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	captureStdout,
	completeFeature,
	createOrchestratorTestContext,
	FakeBackend,
	initializeGitProject,
	plan,
	rootDir,
	runGit,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';

// An allowlisted run in the live tree used to charge every change outside its allowlist to itself,
// so a person's hand edit or commit made during the run failed it with exit 76, and the intake
// agent that saw it then reverted Phillip's dependency update (#17683). Now a change no tool event
// of the run names is kept and reported, and only what the agent names still fails the run
// (Phillip, Relax, #44393 on #30296).

const { cleanup, makeStore } = createOrchestratorTestContext('write-allowlist-concurrent');
afterAll(cleanup);

const completed: AgentEvent = {
	chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
	type: 'assistant_text',
};

interface RunOutcome {
	exitCode: number;
	summary: { summary: string; unattributedDirtySourceFiles?: string[] };
}

async function runAllowlisted(
	store: FileAiddStore,
	events: AgentEvent[],
	duringRun: () => Promise<void>,
): Promise<RunOutcome> {
	const backend = new FakeBackend([completed, ...events], async () => {
		await duringRun();
		await completeFeature(store, 'feature-core');
	});
	let exitCode = -1;
	await captureStdout(async () => {
		exitCode = await runOrchestrator(plan(store.projectDir, ['--write-allowlist', '.aidd']), {
			backend,
			completionMarkerGraceMs: 5,
			rootDir,
			store,
		});
	});
	const [summary] = (await readFile(join(store.metadataDir, 'runs.jsonl'), 'utf8'))
		.trim()
		.split(/\r?\n/)
		.map((line) => JSON.parse(line) as RunOutcome['summary']);
	return { exitCode, summary: summary ?? { summary: '' } };
}

async function gitProject(name: string): Promise<FileAiddStore> {
	const store = await makeStore(name);
	await writeFile(join(store.projectDir, 'package.json'), '{"name":"fixture"}\n');
	await initializeGitProject(store.projectDir);
	return store;
}

describe('an allowlisted run in the live tree keeps changes it did not make', () => {
	test(
		'a concurrent tracked edit is kept, reported, and does not fail the run',
		async () => {
			const store = await gitProject('concurrent-edit');
			const manifest = join(store.projectDir, 'package.json');
			const outcome = await runAllowlisted(
				store,
				[{ exitCode: 0, filesModified: [], type: 'done' }],
				() => writeFile(manifest, '{"name":"fixture","version":"2.0.0"}\n'),
			);
			expect(outcome.exitCode).not.toBe(orchestratorExitCodes.writeAllowlistViolation);
			expect(await readFile(manifest, 'utf8')).toContain('2.0.0');
			expect(outcome.summary.unattributedDirtySourceFiles).toContain('package.json');
			expect(outcome.summary.summary).not.toContain('write allowlist violated');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'a concurrent commit is kept, reported, and does not fail the run',
		async () => {
			const store = await gitProject('concurrent-commit');
			const outcome = await runAllowlisted(
				store,
				[{ exitCode: 0, filesModified: [], type: 'done' }],
				async () => {
					await writeFile(join(store.projectDir, 'person.ts'), 'export const p = 1;\n');
					await runGit(store.projectDir, ['add', 'person.ts']);
					await runGit(store.projectDir, ['commit', '-m', 'a person commits', '--quiet']);
				},
			);
			expect(outcome.exitCode).not.toBe(orchestratorExitCodes.writeAllowlistViolation);
			expect(await Bun.file(join(store.projectDir, 'person.ts')).exists()).toBe(true);
			expect(outcome.summary.unattributedDirtySourceFiles).toContain('person.ts');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		"the agent's own write still fails the run, and the summary names both",
		async () => {
			const store = await gitProject('agent-and-person');
			const outcome = await runAllowlisted(
				store,
				[
					{
						args: { content: 'x', path: 'agent.ts' },
						tool: 'write_file',
						type: 'tool_call',
					},
					{ exitCode: 0, filesModified: [], type: 'done' },
				],
				async () => {
					await writeFile(join(store.projectDir, 'agent.ts'), 'export const a = 1;\n');
					await writeFile(join(store.projectDir, 'person.ts'), 'export const p = 1;\n');
				},
			);
			expect(outcome.exitCode).toBe(orchestratorExitCodes.writeAllowlistViolation);
			expect(outcome.summary.summary).toContain('agent.ts');
			expect(outcome.summary.summary).not.toMatch(/violated[^;]*person\.ts/);
			expect(outcome.summary.unattributedDirtySourceFiles).toContain('person.ts');
			expect(await Bun.file(join(store.projectDir, 'person.ts')).exists()).toBe(true);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'a path discarded while the agent ran a destructive git command stays charged to the run',
		async () => {
			const store = await gitProject('destructive-discard');
			const manifest = join(store.projectDir, 'package.json');
			await writeFile(manifest, '{"name":"fixture","dirty":true}\n');
			const outcome = await runAllowlisted(
				store,
				[
					{ args: { command: 'git checkout -- .' }, tool: 'bash', type: 'tool_call' },
					{ exitCode: 0, filesModified: [], type: 'done' },
				],
				() => runGit(store.projectDir, ['checkout', '--', 'package.json']),
			);
			expect(outcome.exitCode).toBe(orchestratorExitCodes.writeAllowlistViolation);
			expect(outcome.summary.summary).toContain('package.json');
		},
		slowOrchestratorTestTimeoutMs,
	);
});
