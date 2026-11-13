import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	completeFeature,
	createOrchestratorTestContext,
	FakeBackend,
	plan,
	rootDir,
} from './_helpers/orchestrator-fixture.ts';

// A worktree run that could not take the project's checkout lease back withholds its merge, but the
// rest of writeRunSummary still ran: its log cleaning rewrites every file in the project's
// .aidd/iterations, which another writer then owned (Roger #46152). The ledger line is still
// written: it is one appended line, and every run must leave one.

const { cleanup, makeStore } = createOrchestratorTestContext('checkout-unheld');

afterAll(cleanup);

async function runParked(checkoutUnheld: boolean) {
	const store = await makeStore(checkoutUnheld ? 'unheld' : 'conflict');
	const iterations = join(store.projectDir, '.aidd', 'iterations');
	await mkdir(iterations, { recursive: true });
	// Another run's active log, holding something the cleaner would redact.
	const otherLog = join(iterations, '900.log');
	await writeFile(otherLog, 'authToken=AUDIT_FAKE_VALUE_123456789\n');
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
	const exitCode = await runOrchestrator(plan(store.projectDir), {
		backend,
		finalizeWorktree: async () => ({
			...(checkoutUnheld ? { checkoutUnheld: true as const } : {}),
			evidenceFiles: 0,
			mergeStatus: 'withheld' as const,
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
		}),
		rootDir,
		store,
	});
	return {
		cleaned: existsSync(join(iterations, '.cleaned')),
		exitCode,
		ledger: await readFile(join(store.projectDir, '.aidd', 'runs.jsonl'), 'utf8'),
		otherLog: await readFile(otherLog, 'utf8'),
	};
}

describe('a run without the checkout lease leaves the project alone after a withheld merge', () => {
	test('log cleaning is skipped, the ledger line is still written', async () => {
		const unheld = await runParked(true);
		expect(unheld.exitCode).toBe(orchestratorExitCodes.mergeConflictParked);
		expect(unheld.otherLog).toContain('AUDIT_FAKE_VALUE_123456789');
		expect(unheld.cleaned).toBe(false);
		expect(unheld.ledger.trim().split('\n')).toHaveLength(1);
	});

	test('a park that still holds the lease cleans as before (control)', async () => {
		const held = await runParked(false);
		expect(held.otherLog).not.toContain('AUDIT_FAKE_VALUE_123456789');
		expect(held.cleaned).toBe(true);
	});
});
