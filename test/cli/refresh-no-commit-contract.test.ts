import type { AgentEvent, CLIBackend } from 'aidd-shared/backends/types';

import { classifyWebRun, uncommittedSourceMarker } from 'aidd-shared/runs/outcome';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	createOrchestratorTestContext,
	gitHeavyPlan,
	gitText,
	initializeGitProject,
	rootDir,
	runGit,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';

// refresh-project-artifacts commits nothing. A run of it that did is reported, never undone.

const { cleanup, makeStore } = createOrchestratorTestContext('refresh-no-commit');

afterAll(cleanup);

const changelog = 'docs/CHANGELOG.md';

interface Actions {
	/** What the agent does while its own `git commit` is going. */
	agent?: (projectDir: string) => Promise<string>;
	/** Files the agent writes itself, through its edit tool. */
	edits?: string[];
	/** What somebody else does after that. */
	other?: (projectDir: string) => Promise<unknown>;
	skillId?: string;
}

interface RefreshRun {
	aiSummary: null | string;
	projectDir: string;
	residualDirtySourceFiles?: string[];
	stopReason: null | string;
	summary: string;
}

async function commitFile(projectDir: string, path: string, subject: string): Promise<string> {
	await writeFile(join(projectDir, path), `${subject}\n`);
	await runGit(projectDir, ['add', path]);
	return await gitText(projectDir, ['commit', '-m', subject]);
}

async function refresh(name: string, actions: Actions): Promise<RefreshRun> {
	const { agent, edits = [], other, skillId = 'refresh-project-artifacts' } = actions;
	const store = await makeStore(name);
	const { projectDir } = store;
	await mkdir(join(projectDir, 'docs'), { recursive: true });
	await writeFile(join(projectDir, changelog), '# Changelog\n');
	await initializeGitProject(projectDir);
	async function* script(): AsyncIterable<AgentEvent> {
		const command = agent === undefined ? 'ls' : 'git commit -m x';
		yield { args: { command }, callId: '1', tool: 'Bash', type: 'tool_call' };
		const result = (await agent?.(projectDir)) ?? '';
		yield { callId: '1', result, tool: 'Bash', type: 'tool_result' };
		for (const path of edits) {
			const file_path = join(projectDir, path);
			yield { args: { file_path }, callId: path, tool: 'Write', type: 'tool_call' };
			await mkdir(join(file_path, '..'), { recursive: true });
			await writeFile(file_path, 'edited by the run\n');
			yield { callId: path, result: 'ok', tool: 'Write', type: 'tool_result' };
		}
		if (other !== undefined) {
			// Git keeps whole seconds: a second later, this can't fall inside the agent's call.
			await Bun.sleep(1100);
			await other(projectDir);
		}
		yield { chunk: 'AIDD_RESULT: {"directiveCompleted":true}\n', type: 'assistant_text' };
		yield { exitCode: 0, filesModified: [], type: 'done' };
	}
	const backend: CLIBackend = {
		idleDefaults: { killMs: 20, nudgeMs: 10 },
		name: 'native',
		runPrompt: script,
	};
	const plan = gitHeavyPlan(projectDir, ['--directive', '--prompt=refresh']);
	plan.prompt.skillId = skillId;
	await runOrchestrator(plan, {
		aiSummarizer: () => Promise.resolve('Refreshed the notes.'),
		backend,
		rootDir,
		store,
	});
	const line = (await readFile(join(store.metadataDir, 'runs.jsonl'), 'utf8')).trim();
	return { ...(JSON.parse(line) as Omit<RefreshRun, 'projectDir'>), projectDir };
}

describe('a refresh-project-artifacts run', () => {
	test(
		'that commits a tracked changelog gets the finding, and the commit stays',
		async () => {
			const run = await refresh('agent-commits', {
				agent: (dir) => commitFile(dir, changelog, 'docs: record read-only episodes'),
			});
			const hash = (await gitText(run.projectDir, ['rev-parse', 'HEAD'])).trim();
			expect(run.summary).toContain(
				'no_commit_contract: this refresh-project-artifacts run made',
			);
			expect(run.summary).toContain(`${hash.slice(0, 10)} "docs: record read-only episodes"`);
			expect(run.aiSummary).toStartWith('Refreshed the notes. no_commit_contract:');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'that only edits documents ends clean, names them and leaves them in the working tree',
		async () => {
			const run = await refresh('agent-edits', { edits: [changelog, 'README.md'] });
			const left =
				"left 2 document(s) uncommitted for the project's lead: docs/CHANGELOG.md, README.md";
			expect(run.summary).toContain(left);
			expect(run.aiSummary).toBe(`Refreshed the notes. ${left}`);
			expect(run.summary).not.toContain('no_commit_contract');
			expect(run.summary).not.toContain(uncommittedSourceMarker);
			expect(run.residualDirtySourceFiles).toBeUndefined();
			const { stopReason, summary } = run;
			expect(classifyWebRun({ status: 'completed', stopReason, summary }).tone).toBe(
				'emerald',
			);
			const status = await gitText(run.projectDir, ['status', '--porcelain', changelog]);
			expect(status.trim()).toBe(`M ${changelog}`);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'that leaves any other source file is still less than clean',
		async () => {
			const run = await refresh('leaves-source', { edits: [changelog, 'src/left.ts'] });
			expect(run.summary).toContain('left 1 document(s) uncommitted');
			expect(run.summary).toContain(
				`${uncommittedSourceMarker} this run left 1 source file(s)`,
			);
			expect(run.residualDirtySourceFiles).toEqual(['src/left.ts']);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		"is not charged with another writer's commit",
		async () => {
			const run = await refresh('concurrent-commit', {
				other: (dir) => commitFile(dir, changelog, 'docs: theirs'),
			});
			expect(run.summary).not.toContain('no_commit_contract');
			expect(run.summary).toContain('concurrent_commits: 1');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		"gets the finding for a commit under aidd's own subject",
		async () => {
			const run = await refresh('borrowed-subject', {
				agent: (dir) => commitFile(dir, changelog, 'chore(aidd): record run metadata'),
			});
			expect(run.summary).toContain('"chore(aidd): record run metadata"');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'names a commit whose output was hidden as probably its own',
		async () => {
			const run = await refresh('hidden-output', {
				agent: async (dir) => {
					await commitFile(dir, changelog, 'docs: quiet');
					return '';
				},
			});
			expect(run.summary).toContain('run probably made 1 commit(s):');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'is the only skill held to this',
		async () => {
			const run = await refresh('other-skill', {
				agent: (dir) => commitFile(dir, changelog, 'docs: allowed'),
				skillId: 'document-changes',
			});
			expect(run.summary).not.toContain('no_commit_contract');
		},
		slowOrchestratorTestTimeoutMs,
	);
});
