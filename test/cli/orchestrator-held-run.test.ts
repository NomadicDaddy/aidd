import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { afterAll, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreeFinalization } from '../../cli/src/orchestrator/run/worktree-evidence.ts';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	completeFeature,
	createOrchestratorTestContext,
	FakeBackend,
	plan,
	rootDir,
} from './_helpers/orchestrator-fixture.ts';

// A --hold run's ledger line carries the pin `aidd land` and the reaper read, and its outcome says
// it is held for review; a hold that was withheld says why and keeps no pin.

const { cleanup, makeStore } = createOrchestratorTestContext('held-run');
afterAll(cleanup);

const worktree = {
	baseSha: 'b'.repeat(40),
	branch: 'aidd/run-r1',
	dir: 'D:/wt/r1',
	hold: true as const,
};
const pin = {
	base: worktree.baseSha,
	branch: worktree.branch,
	dir: worktree.dir,
	guarded: ['ref.md'],
	head: 'h'.repeat(40),
	runId: 'r1',
};

async function runFinalizing(name: string, finalization: WorktreeFinalization) {
	const store = await makeStore(name);
	const backend = new FakeBackend(
		[
			{
				type: 'assistant_text',
				chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
			},
			{ type: 'done', exitCode: 0, filesModified: ['x.ts'] },
		],
		() => completeFeature(store, 'feature-core'),
	);
	const guardedSeen: (readonly string[] | undefined)[] = [];
	const exitCode = await runOrchestrator(
		{ ...plan(store.projectDir), worktree },
		{
			backend,
			finalizeWorktree: async (_exit, _check, guarded) => {
				guardedSeen.push(guarded);
				return finalization;
			},
			rootDir,
			store,
		},
	);
	const ledger = await readFile(join(store.projectDir, '.aidd', 'runs.jsonl'), 'utf8');
	const line = JSON.parse(ledger.trim().split('\n').at(-1) ?? '{}') as Record<string, unknown>;
	return { exitCode, guardedSeen, line };
}

describe('a held run in the ledger', () => {
	test('records the pin, stops held_for_review and says how to land it', async () => {
		const { exitCode, guardedSeen, line } = await runFinalizing('held', {
			evidenceFiles: 0,
			held: pin,
			mergeStatus: 'held',
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
		});
		expect(exitCode).toBe(orchestratorExitCodes.mergeConflictParked);
		expect(guardedSeen).toEqual([[]]);
		expect(line['stopReason']).toBe('held_for_review');
		expect(line['worktree']).toEqual({ ...pin, mergeStatus: 'held' });
		expect(String(line['summary'])).toMatch(
			/Land it with aidd land --project-dir \S+ --run r1/u,
		);
	});

	test("a session's held step names no land: the session report gives it once the session ends", async () => {
		const { line } = await runFinalizing('held-session', {
			evidenceFiles: 0,
			held: { ...pin, session: 'pipe_1' },
			mergeStatus: 'held',
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
		});
		expect(line['stopReason']).toBe('held_for_review');
		const summary = String(line['summary']);
		expect(summary).not.toContain('aidd land');
		expect(summary).toMatch(
			/held on branch aidd\/run-r1 at h+ .*; main unchanged \(exit 77\)\.$/u,
		);
	});

	test('a directive that needs a person is finalized as one that asks', async () => {
		const store = await makeStore('asks');
		const said = { directiveCompleted: false, needsPerson: true, reason: 'Which color?' };
		const seen: unknown[] = [];
		const exitCode = await runOrchestrator(
			{ ...plan(store.projectDir), mode: 'directive', worktree },
			{
				backend: new FakeBackend([
					{ type: 'assistant_text', chunk: `AIDD_RESULT: ${JSON.stringify(said)}\n` },
					{ type: 'done', exitCode: 0, filesModified: [] },
				]),
				finalizeWorktree: async (code, _check, _guarded, _records, asks) => {
					seen.push([code, asks]);
					return { evidenceFiles: 0, held: pin, mergeStatus: 'held' };
				},
				rootDir,
				store,
			},
		);
		expect(exitCode).toBe(1);
		expect(seen).toEqual([[1, true]]);
	});

	test('a withheld hold records its reason and parks without a pin', async () => {
		const { line } = await runFinalizing('withheld', {
			evidenceFiles: 0,
			mergeStatus: 'withheld',
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
			withheldReason: 'git worktree lock failed',
		});
		expect(line['stopReason']).toBe('merge_conflict_parked');
		expect(line['worktree']).toEqual({
			branch: worktree.branch,
			dir: worktree.dir,
			mergeStatus: 'withheld',
			withheldReason: 'git worktree lock failed',
		});
		expect(String(line['summary'])).toContain('hold withheld: git worktree lock failed');
	});
});
