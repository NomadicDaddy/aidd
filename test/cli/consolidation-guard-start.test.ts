import { afterAll, describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { writeFile } from 'node:fs/promises';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { orchestratorExitCodes } from '../../shared/src/orchestrator/result.ts';
import {
	consolidationPlan,
	featurePath,
	lastLedgerLine,
	OPEN,
	removeRecord,
	ScriptedAgent,
	seedFindings,
} from './_helpers/consolidation-guard-fixture.ts';
import {
	createOrchestratorTestContext,
	gitText,
	initializeGitProject,
	rootDir,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';

// Consolidation-guard cases about what the run started from and what the agent did to history:
// a finding that was already unreadable when the run began, and a commit the agent made itself.

const { cleanup, makeStore } = createOrchestratorTestContext('consolidation-guard-start');
afterAll(cleanup);

const broken = '{"id": "half-written';

async function project(name: string, brokenAtStart: boolean) {
	const store = await makeStore(name);
	await seedFindings(store);
	if (brokenAtStart) await writeFile(featurePath(store.projectDir, OPEN), broken);
	await initializeGitProject(store.projectDir);
	return store.projectDir;
}

async function run(projectDir: string, act: (projectDir: string) => Promise<void>) {
	const backend = new ScriptedAgent(() => act(projectDir), false);
	const plan = consolidationPlan(projectDir);
	const exit = await runOrchestrator(plan, {
		backend,
		rootDir,
		store: new FileAiddStore(projectDir),
	});
	return { exit, ledger: await lastLedgerLine(projectDir) };
}

describe('a finding that was already unreadable when the run started', () => {
	test(
		'is still protected: removing it fails the run as removed',
		async () => {
			const projectDir = await project('broken-removed', true);
			const head = await gitText(projectDir, ['rev-parse', 'HEAD']);
			const { exit, ledger } = await run(projectDir, (dir) => removeRecord(dir, OPEN));
			expect(exit).toBe(orchestratorExitCodes.consolidationGuard);
			expect(ledger.summary).toContain(`${OPEN} (removed)`);
			expect(ledger.consolidationGuardViolations).toEqual([
				{ directory: OPEN, kind: 'removed' },
			]);
			expect(await gitText(projectDir, ['rev-parse', 'HEAD'])).toBe(head);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'is not blamed on a run that left it alone',
		async () => {
			const projectDir = await project('broken-left', true);
			const { ledger } = await run(projectDir, async () => {});
			expect(ledger.summary).not.toContain('consolidation_guard:');
			expect(ledger.consolidationGuardViolations).toBeUndefined();
		},
		slowOrchestratorTestTimeoutMs,
	);
});

describe('a commit the agent made itself', () => {
	test(
		'stays as made, and the summary names it',
		async () => {
			const projectDir = await project('agent-commit', false);
			const { exit, ledger } = await run(projectDir, async (dir) => {
				await removeRecord(dir, OPEN);
				await gitText(dir, ['add', '-A', '--', '.aidd/features']);
				await gitText(dir, ['commit', '-m', 'fold the open finding']);
			});
			const head = (await gitText(projectDir, ['rev-parse', 'HEAD'])).trim();
			expect(exit).toBe(orchestratorExitCodes.consolidationGuard);
			expect(await gitText(projectDir, ['log', '-1', '--format=%s'])).toContain(
				'fold the open finding',
			);
			expect(ledger.summary).toContain('aidd did not auto-commit');
			expect(ledger.summary).toContain(head.slice(0, 12));
		},
		slowOrchestratorTestTimeoutMs,
	);
});
