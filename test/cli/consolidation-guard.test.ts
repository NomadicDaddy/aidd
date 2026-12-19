import { afterAll, describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { RunAccumulator } from '../../cli/src/orchestrator/run/types.ts';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { settleConsolidationOutcome } from '../../cli/src/orchestrator/run/consolidation-guard-outcome.ts';
import { orchestratorExitCodes } from '../../shared/src/orchestrator/result.ts';
import { assessFoldSource } from '../../skills/consolidate-features/scripts/check-fold-eligibility.ts';
import {
	bundleDir,
	CAPABILITY,
	consolidationPlan,
	DONE,
	editRecord,
	featurePath,
	lastLedgerLine,
	OPEN,
	readBundle,
	removeRecord,
	ScriptedAgent,
	seedFindings,
	WORKING,
} from './_helpers/consolidation-guard-fixture.ts';
import {
	createOrchestratorTestContext,
	gitText,
	initializeGitProject,
	rootDir,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';

// remediation-consolidation-runtime-preserves-open-findings: a consolidate-features run folded an
// open finding away although its own eligibility helper said no. These runs go through the real
// orchestrator in a tracked, in-place project, with an agent that edits records on disk.

const { cleanup, makeStore } = createOrchestratorTestContext('consolidation-guard');
afterAll(cleanup);

async function project(name: string) {
	const store = await makeStore(name);
	await seedFindings(store);
	await initializeGitProject(store.projectDir);
	return store.projectDir;
}

async function gitState(projectDir: string) {
	return {
		head: await gitText(projectDir, ['rev-parse', 'HEAD']),
		staged: await gitText(projectDir, ['diff', '--cached', '--name-only']),
	};
}

async function run(
	projectDir: string,
	act: (projectDir: string) => Promise<void>,
	options: { timeoutSeconds?: number } = {},
) {
	const timedOut = options.timeoutSeconds !== undefined;
	const backend = new ScriptedAgent(() => act(projectDir), timedOut);
	const resolved = consolidationPlan(projectDir, options.timeoutSeconds);
	// A timed-out agent goes quiet after its result. The fixture's one-second idle kill would
	// end that silence first, so only the wall-clock budget may end it here.
	const plan = timedOut
		? {
				...resolved,
				outputPolicy: {
					...resolved.outputPolicy,
					idleNudgeTimeoutSeconds: 60,
					idleTimeoutSeconds: 60,
				},
			}
		: resolved;
	const store = new FileAiddStore(projectDir);
	const exit = await runOrchestrator(plan, { backend, rootDir, store });
	return { exit, ledger: await lastLedgerLine(projectDir) };
}

describe('a consolidate-features run that folds only eligible findings', () => {
	test(
		'succeeds, preserves nothing, and leaves a concurrent edit to another record as written',
		async () => {
			const projectDir = await project('eligible');
			const operatorBytes =
				'{"id":"feature-core","status":"backlog","title":"Edited by hand"}\n';
			const { exit, ledger } = await run(projectDir, async (dir) => {
				await removeRecord(dir, DONE);
				await writeFile(featurePath(dir, 'feature-core'), operatorBytes);
			});
			expect(exit).toBe(orchestratorExitCodes.success);
			expect(ledger.summary).not.toContain('consolidation_guard');
			expect(existsSync(bundleDir(projectDir, ledger.runId))).toBe(false);
			expect(await readFile(featurePath(projectDir, 'feature-core'), 'utf8')).toBe(
				operatorBytes,
			);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'ignores a capability record named audit-, which is not a finding',
		async () => {
			const projectDir = await project('capability');
			const { exit, ledger } = await run(projectDir, (dir) => removeRecord(dir, CAPABILITY));
			expect(exit).toBe(orchestratorExitCodes.success);
			expect(existsSync(bundleDir(projectDir, ledger.runId))).toBe(false);
		},
		slowOrchestratorTestTimeoutMs,
	);
});

describe('a consolidate-features run that removes an open finding', () => {
	test(
		'fails with exit 79, keeps the start bytes, and leaves HEAD and the index alone',
		async () => {
			const projectDir = await project('ignored-helper');
			const startBytes = await readFile(featurePath(projectDir, OPEN));
			const before = await gitState(projectDir);
			const { exit, ledger } = await run(projectDir, async (dir) => {
				// The skill's own helper says no, and the agent folds the record anyway.
				expect(assessFoldSource(await readFile(featurePath(dir, OPEN))).reason).toBe(
					'not-completed',
				);
				await removeRecord(dir, OPEN);
			});

			expect(exit).toBe(orchestratorExitCodes.consolidationGuard);
			expect([ledger.exitCode, ledger.stopReason]).toEqual([79, 'exit_error']);
			expect(ledger.summary).toContain(`consolidation_guard`);
			expect(ledger.summary).toContain(`${OPEN} (removed)`);
			expect(ledger.completedFeatures).toEqual([]);
			// aidd committed nothing and staged nothing: the deletion is still the agent's, unstaged.
			expect(await gitState(projectDir)).toEqual(before);
			const status = await gitText(projectDir, [
				'status',
				'--porcelain',
				'--',
				'.aidd/features',
			]);
			expect(status.trimEnd()).toBe(` D .aidd/features/${OPEN}/feature.json`);
			const dir = bundleDir(projectDir, ledger.runId);
			expect(await readFile(join(dir, `${OPEN}.feature.json`))).toEqual(startBytes);
			const { summary } = await readBundle(dir);
			expect(summary.violations.map((v) => [v.directory, v.kind])).toEqual([
				[OPEN, 'removed'],
			]);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'that then runs out of time keeps exit 124 and its diagnosis, with the finding beside it',
		async () => {
			const projectDir = await project('timeout');
			let agentActed = false;
			// The budget starts with the run, and a backend whose budget is already spent is never
			// started (monitor.ts), so a one-second budget failed whenever a loaded machine spent it
			// on setup. Five seconds leaves setup room; the agent then waits on the abort, so the run
			// still ends on the wall clock. Don't tighten it back.
			const { exit, ledger } = await run(
				projectDir,
				async (dir) => {
					await removeRecord(dir, OPEN);
					agentActed = true;
				},
				{ timeoutSeconds: 5 },
			);
			expect(agentActed).toBe(true);
			expect(exit).toBe(orchestratorExitCodes.aborted);
			expect([ledger.exitCode, ledger.stopReason]).toEqual([124, 'exit_error']);
			expect(ledger.summary).toContain('wall-clock budget');
			expect(ledger.summary).toContain(`${OPEN} (removed)`);
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'still fails, and says so plainly, when the start bytes cannot be written',
		async () => {
			const projectDir = await project('evidence-blocked');
			// A file where the bundle's parent directory belongs makes every write fail.
			await mkdir(join(projectDir, '.aidd', 'reports'), { recursive: true });
			await writeFile(
				join(projectDir, '.aidd', 'reports', 'consolidation-guard'),
				'blocked\n',
			);
			const { exit, ledger } = await run(projectDir, (dir) => removeRecord(dir, OPEN));
			expect(exit).toBe(orchestratorExitCodes.consolidationGuard);
			expect([ledger.exitCode, ledger.stopReason]).toEqual([79, 'exit_error']);
			expect(ledger.summary).toContain(`${OPEN} (removed)`);
			expect(ledger.summary).toContain('start bytes could NOT be preserved');
			expect(ledger.summary).not.toContain('start bytes preserved at');
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		'fails the same way when the agent never asked the helper',
		async () => {
			const projectDir = await project('no-helper');
			const { exit } = await run(projectDir, (dir) => removeRecord(dir, OPEN));
			expect(exit).toBe(orchestratorExitCodes.consolidationGuard);
			expect(existsSync(featurePath(projectDir, OPEN))).toBe(false);
		},
		slowOrchestratorTestTimeoutMs,
	);
});

describe('a consolidate-features run that leaves an open finding unreadable', () => {
	test(
		'fails with exit 79 as unreadable-protected-record and commits nothing',
		async () => {
			const projectDir = await project('unreadable');
			const startBytes = await readFile(featurePath(projectDir, OPEN));
			const before = await gitState(projectDir);
			// The record still exists, so it is not "removed", but no listing can load it.
			const { exit, ledger } = await run(projectDir, (dir) =>
				writeFile(featurePath(dir, OPEN), '{"id": "half-written'),
			);
			expect(exit).toBe(orchestratorExitCodes.consolidationGuard);
			expect([ledger.exitCode, ledger.stopReason]).toEqual([79, 'exit_error']);
			expect(ledger.summary).toContain(`${OPEN} (unreadable-protected-record)`);
			expect(await gitState(projectDir)).toEqual(before);
			const status = await gitText(projectDir, [
				'status',
				'--porcelain',
				'--',
				'.aidd/features',
			]);
			expect(status.trimEnd()).toBe(` M .aidd/features/${OPEN}/feature.json`);
			const dir = bundleDir(projectDir, ledger.runId);
			expect(await readFile(join(dir, `${OPEN}.feature.json`))).toEqual(startBytes);
		},
		slowOrchestratorTestTimeoutMs,
	);
});

describe('a consolidate-features run that completes an open finding', () => {
	for (const [name, id, change, kind] of [
		['completed-without-passing', OPEN, { status: 'completed' }, 'completed-without-passing'],
		['passing-without-completion', WORKING, { passes: true }, 'passing-without-completion'],
		['completed', OPEN, { passes: true, status: 'completed' }, 'completed'],
	] as const) {
		test(
			`fails on ${name} and awards nothing`,
			async () => {
				const projectDir = await project(name);
				const { exit, ledger } = await run(projectDir, (dir) =>
					editRecord(dir, id, change),
				);
				expect(exit).toBe(orchestratorExitCodes.consolidationGuard);
				expect(ledger.completedFeatures).toEqual([]);
				// No award ran, so the persisted iteration credits nothing either (Roger #108248).
				const iteration = JSON.parse(
					await readFile(join(projectDir, '.aidd', 'iterations', '001.json'), 'utf8'),
				) as { completedFeatures: string[] };
				expect(iteration.completedFeatures).toEqual([]);
				expect(ledger.summary).toContain(`${id} (${kind})`);
				const record = JSON.parse(await readFile(featurePath(projectDir, id), 'utf8'));
				expect(record.completedAt).toBeUndefined();
			},
			slowOrchestratorTestTimeoutMs,
		);
	}
});

describe('the exit code a violation settles on', () => {
	const violated = {
		consolidationGuard: { findings: new Map(), violations: [{ directory: OPEN }] },
	} as unknown as RunAccumulator;
	const clean = {} as RunAccumulator;

	test('success and flailing, which keep work, become 79 and exit_error', () => {
		for (const code of [orchestratorExitCodes.success, orchestratorExitCodes.flailing]) {
			expect(settleConsolidationOutcome(violated, code, 'completed')).toEqual({
				exitCode: orchestratorExitCodes.consolidationGuard,
				stopReason: 'exit_error',
			});
		}
	});

	test('a timeout, an interruption or a rate limit keeps its own code and reason', () => {
		for (const code of [124, 71, 72, 74]) {
			expect(settleConsolidationOutcome(violated, code, 'wall_clock_budget')).toEqual({
				exitCode: code,
				stopReason: 'wall_clock_budget',
			});
		}
	});

	test('a run with no violation is untouched', () => {
		expect(settleConsolidationOutcome(clean, 0, 'completed')).toEqual({
			exitCode: 0,
			stopReason: 'completed',
		});
	});
});
