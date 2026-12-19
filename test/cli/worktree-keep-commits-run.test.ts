import type { AgentEvent } from 'aidd-shared/backends/types';

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { holdCheckout } from '../../cli/src/checkout-lease.ts';
import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	prepareWorktreeRun,
	worktreeOrchestratorDeps,
} from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import {
	addFeature,
	createOrchestratorTestContext,
	FakeBackend,
	gitHeavyPlan,
	gitText,
	initializeGitProject,
	rootDir,
	runGit,
	saturatedSuiteTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';

// keep.md run_1797691685879_63422699, as a real run: the agent commits its work on the run branch,
// then the provider stops it at its turn limit before any completion marker, on a clean checkout.
// The run ends without success, teardown deletes the run branch, and the commit must still be
// reachable from the kept ref the run's ledger line names.

const { cleanup, makeStore } = createOrchestratorTestContext('keep-commits-run');
afterAll(cleanup);

const turnLimit: AgentEvent[] = [
	{ backend: 'native', type: 'started' },
	{ meta: 'max turns reached: 500', reason: 'provider', type: 'error' },
];

describe('a run that commits and then stops on its turn limit', () => {
	test(
		'keeps its commit on refs/aidd/kept/<runId> and names it in runs.jsonl',
		async () => {
			const store = await makeStore('turn-limit');
			const projectDir = store.projectDir;
			await writeFile(join(projectDir, '.gitignore'), '.aidd/\ndata/\n');
			await initializeGitProject(projectDir);
			await addFeature(store, 'rec-1', 1);
			const plan = gitHeavyPlan(projectDir, ['--feature', 'rec-1', '--max-iterations', '1']);
			const context = await prepareWorktreeRun({
				launcherManaged: false,
				plan,
				requested: true,
				runId: 'turnlimit',
				webDataDir: join(projectDir, 'data'),
			});
			const worktree = plan.worktree;
			if (context === undefined || context === null || worktree === undefined)
				throw new Error('worktree setup failed');
			let committed = '';
			const backend = new FakeBackend(turnLimit, async () => {
				await mkdir(join(worktree.dir, 'src'), { recursive: true });
				await writeFile(
					join(worktree.dir, 'src', 'people.ts'),
					'export const people = [];\n',
				);
				await runGit(worktree.dir, ['add', '--', 'src/people.ts']);
				await runGit(worktree.dir, ['commit', '-q', '-m', 'feat: people']);
				committed = (await gitText(worktree.dir, ['rev-parse', 'HEAD'])).trim();
			});

			const code = await runOrchestrator(plan, {
				backend,
				rootDir,
				store,
				...worktreeOrchestratorDeps(
					plan,
					context,
					store,
					async () => false,
					async () =>
						holdCheckout({
							directiveReadonly: false,
							mode: 'coding',
							projectDir,
							runId: 'turnlimit',
							waitMs: 0,
						}),
				),
			});

			expect(code).not.toBe(0);
			expect(committed).not.toBe('');
			const lines = (await readFile(join(projectDir, '.aidd', 'runs.jsonl'), 'utf8'))
				.trim()
				.split('\n');
			const ledger = JSON.parse(lines.at(-1) ?? '{}') as {
				worktree?: { kept?: { parent?: string; ref?: string }; mergeStatus?: string };
			};
			expect(ledger.worktree?.mergeStatus).toBe('discarded');
			expect(ledger.worktree?.kept).toMatchObject({
				parent: committed,
				ref: 'refs/aidd/kept/turnlimit',
			});
			const keptTip = await gitText(projectDir, ['rev-parse', 'refs/aidd/kept/turnlimit^1']);
			expect(keptTip.trim()).toBe(committed);
			const branches = await gitText(projectDir, ['branch', '--list', worktree.branch]);
			expect(branches.trim()).toBe('');
		},
		saturatedSuiteTestTimeoutMs,
	);
});
