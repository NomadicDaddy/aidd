import type { AgentEvent, CLIBackend } from 'aidd-shared/backends/types';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { afterAll, describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { guardCommits } from '../../cli/src/orchestrator/run/staged-reference-range.ts';
import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import {
	completeFeature,
	createOrchestratorTestContext,
	gitHeavyPlan,
	gitText,
	initializeGitProject,
	rootDir,
	runGit,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';

// Whole runs during which somebody else commits to the same branch: the run is credited only with
// its own commit, and theirs can't stand in for one it didn't make.

const { cleanup, makeStore } = createOrchestratorTestContext('own-commits');

afterAll(cleanup);

const marker: AgentEvent = {
	chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
	type: 'assistant_text',
};

/** A backend whose turn is played by a script that can act on the project between events. */
class ScriptedBackend implements CLIBackend {
	readonly idleDefaults = { killMs: 20, nudgeMs: 10 };
	readonly name = 'native' as const;
	private readonly script: () => AsyncIterable<AgentEvent>;

	constructor(script: () => AsyncIterable<AgentEvent>) {
		this.script = script;
	}

	runPrompt(): AsyncIterable<AgentEvent> {
		return this.script();
	}
}

async function commitFile(projectDir: string, name: string, subject: string): Promise<string> {
	await writeFile(join(projectDir, name), `${name}\n`);
	await runGit(projectDir, ['add', name]);
	return await gitText(projectDir, ['commit', '-m', subject]);
}

interface Commit {
	credit?: string;
	subject: string;
}

async function onlyRun(metadataDir: string): Promise<{
	commitsCreated: Commit[];
	concurrentCommits?: Commit[];
	summary: string;
}> {
	return JSON.parse((await readFile(join(metadataDir, 'runs.jsonl'), 'utf8')).trim()) as {
		commitsCreated: Commit[];
		summary: string;
	};
}

const subjects = (commits: readonly Commit[] = []): string[] =>
	commits.map(({ credit, subject }) =>
		credit === undefined ? subject : `${credit}: ${subject}`,
	);

describe('a run beside a concurrent writer', () => {
	test(
		"is credited with its own commit and reports the other writer's apart",
		async () => {
			const store = await makeStore('own-and-concurrent');
			const { projectDir } = store;
			await initializeGitProject(projectDir);
			async function* script(): AsyncIterable<AgentEvent> {
				yield {
					args: { command: 'git commit -m "feat: own"' },
					callId: '1',
					tool: 'Bash',
					type: 'tool_call',
				};
				await completeFeature(store, 'feature-core');
				await runGit(projectDir, ['add', '.aidd/features/feature-core/feature.json']);
				const result = await commitFile(projectDir, 'own.txt', 'feat: own');
				yield { callId: '1', result, tool: 'Bash', type: 'tool_result' };
				// Git keeps whole seconds: a second later, this can't fall inside the run's call.
				await Bun.sleep(1100);
				await commitFile(projectDir, 'theirs.txt', 'fix: theirs');
				yield marker;
				yield { exitCode: 0, filesModified: [], type: 'done' };
			}
			const exitCode = await runOrchestrator(gitHeavyPlan(projectDir), {
				backend: new ScriptedBackend(script),
				rootDir,
				store,
			});

			const run = await onlyRun(store.metadataDir);
			expect(subjects(run.commitsCreated)).toEqual(['proven: feat: own']);
			expect(subjects(run.concurrentCommits)).toEqual(['fix: theirs']);
			expect(run.summary).toContain('concurrent_commits: 1 commit(s) landed during this run');
			expect(run.summary).toContain('"fix: theirs"');
			expect(exitCode).toBe(orchestratorExitCodes.success);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		"does not complete a feature on another writer's commit",
		async () => {
			const store = await makeStore('completion-without-own-commit');
			const { projectDir } = store;
			await initializeGitProject(projectDir);
			async function* script(): AsyncIterable<AgentEvent> {
				yield { args: { command: 'ls' }, callId: '1', tool: 'Bash', type: 'tool_call' };
				yield { callId: '1', result: 'init.txt', tool: 'Bash', type: 'tool_result' };
				await completeFeature(store, 'feature-core');
				await commitFile(projectDir, 'theirs.txt', 'fix: theirs');
				yield marker;
				yield { exitCode: 0, filesModified: [], type: 'done' };
			}
			await runOrchestrator(gitHeavyPlan(projectDir, ['--max-iterations', '1']), {
				backend: new ScriptedBackend(script),
				completionMarkerGraceMs: 200,
				rootDir,
				store,
			});

			const run = await onlyRun(store.metadataDir);
			expect(run.commitsCreated).toEqual([]);
			expect(subjects(run.concurrentCommits)).toEqual(['fix: theirs']);
			expect(run.summary).toContain('"fix: theirs"');
			expect((await store.readFeature('feature-core')).status).toBe('blocked');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		"credits the commit aidd's own recovery made, and not another writer's",
		async () => {
			const store = await makeStore('recovery-commit');
			const { projectDir } = store;
			await writeFile(
				join(projectDir, 'package.json'),
				JSON.stringify({ name: 'fixture', scripts: { 'smoke:qc': 'bun -e 0' } }),
			);
			await initializeGitProject(projectDir);
			async function* script(): AsyncIterable<AgentEvent> {
				const path = join(projectDir, 'own.txt');
				yield { args: { file_path: path }, callId: '1', tool: 'Write', type: 'tool_call' };
				await writeFile(path, 'own\n');
				yield { callId: '1', result: 'ok', tool: 'Write', type: 'tool_result' };
				yield { args: { command: 'ls' }, callId: '2', tool: 'Bash', type: 'tool_call' };
				yield { callId: '2', result: 'own.txt', tool: 'Bash', type: 'tool_result' };
				await commitFile(projectDir, 'theirs.txt', 'fix: theirs');
				await completeFeature(store, 'feature-core');
				yield { exitCode: 0, filesModified: [], type: 'done' };
			}
			await runOrchestrator(gitHeavyPlan(projectDir, ['--max-iterations', '1']), {
				backend: new ScriptedBackend(script),
				rootDir,
				store,
			});

			const run = await onlyRun(store.metadataDir);
			expect(run.summary).toContain('completion_marker_recovered');
			expect(run.commitsCreated).toHaveLength(1);
			expect(run.commitsCreated[0]?.credit).toBe('proven');
			expect(subjects(run.concurrentCommits)).toEqual(['fix: theirs']);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test('leaves the staged-reference guard every commit at run end', async () => {
		const acc = createRunAccumulator('run_guard', Date.now());
		const own = { credit: 'proven' as const, hash: 'a'.repeat(40), subject: 'feat: own' };
		const theirs = { hash: 'b'.repeat(40), subject: 'fix: theirs' };
		acc.commitsCreated.push(own);
		acc.concurrentCommits = [theirs];
		const read = await guardCommits(acc, gitHeavyPlan(rootDir), rootDir, undefined);
		expect(read).toEqual({ commits: [own, theirs] });
	});
});
