import { afterAll, describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentEvent, CLIBackend } from 'aidd-shared/backends/types';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	addFeature,
	captureStdout,
	completeFeature,
	createOrchestratorTestContext,
	FakeBackend,
	gitText,
	initializeGitProject,
	plan,
	rootDir,
	runGit,
	SequencedBackend,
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
	return runWith(store, backend);
}

/** Two iterations, each completing and committing one feature record, so the run reaches the
 * second. A completion left uncommitted in a git project ends the run as pending commit. */
async function runTwoIterations(
	store: FileAiddStore,
	first: AgentEvent[],
	second: AgentEvent[],
	before: (iteration: number) => Promise<void>,
): Promise<RunOutcome> {
	const completedSecond: AgentEvent = {
		chunk: 'AIDD_RESULT: {"featureId":"feature-second","status":"completed","passes":true}\n',
		type: 'assistant_text',
	};
	const commitCall: AgentEvent = {
		args: { command: 'git commit -m done' },
		tool: 'bash',
		type: 'tool_call',
	};
	const committed = [0, 1].map(() => ({
		result: '',
		tool: 'bash',
		type: 'tool_result' as const,
	}));
	const backend = new SequencedBackend(
		[
			[commitCall, ...committed.slice(0, 1), completed, ...first],
			[commitCall, ...committed.slice(1), completedSecond, ...second],
		],
		async (call) => {
			await before(call);
			await completeFeature(store, call === 0 ? 'feature-core' : 'feature-second');
			await runGit(store.projectDir, ['add', '.aidd']);
			const result = await gitText(store.projectDir, ['commit', '-m', 'agent completes']);
			Object.assign(committed[call] ?? {}, { result });
		},
	);
	return runWith(store, backend);
}

async function runWith(store: FileAiddStore, backend: CLIBackend): Promise<RunOutcome> {
	let exitCode = -1;
	const args = ['--write-allowlist', '.aidd', '--max-iterations', '3'];
	await captureStdout(async () => {
		exitCode = await runOrchestrator(plan(store.projectDir, args), {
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

async function gitProject(name: string, secondFeature = false): Promise<FileAiddStore> {
	const store = await makeStore(name);
	await writeFile(join(store.projectDir, 'package.json'), '{"name":"fixture"}\n');
	if (secondFeature) await addFeature(store, 'feature-second', 2);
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

// The guard's baseline is recaptured for every iteration, so only that iteration's events can
// explain a change made since it began (Roger #44583).
describe('across iterations', () => {
	const done: AgentEvent = { exitCode: 0, filesModified: [], type: 'done' };

	test(
		'a command from an earlier iteration does not charge a later concurrent edit to the run',
		async () => {
			const store = await gitProject('earlier-iteration-command', true);
			const manifest = join(store.projectDir, 'package.json');
			const outcome = await runTwoIterations(
				store,
				[{ args: { command: 'cat package.json' }, tool: 'bash', type: 'tool_call' }, done],
				[done],
				async (iteration) => {
					if (iteration === 1) await writeFile(manifest, '{"name":"fixture","v":2}\n');
				},
			);
			expect(outcome.exitCode).not.toBe(orchestratorExitCodes.writeAllowlistViolation);
			expect(await readFile(manifest, 'utf8')).toContain('"v":2');
			expect(outcome.summary.unattributedDirtySourceFiles).toContain('package.json');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'a concurrent path the run edits in a later iteration is not reported as unattributed',
		async () => {
			const store = await gitProject('later-iteration-edit', true);
			const manifest = join(store.projectDir, 'package.json');
			const outcome = await runTwoIterations(
				store,
				[done],
				[
					{
						args: { content: 'x', path: 'package.json' },
						tool: 'write_file',
						type: 'tool_call',
					},
					done,
				],
				async (iteration) => {
					await writeFile(manifest, `{"name":"fixture","v":${String(iteration + 2)}}\n`);
				},
			);
			expect(outcome.summary.unattributedDirtySourceFiles ?? []).not.toContain(
				'package.json',
			);
		},
		slowOrchestratorTestTimeoutMs,
	);
});
