import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { isProcessAlive } from '../../shared/src/lib/processTree.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { noProjectHarness, runProcessesExited, settled } from './_helpers/no-project-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// Roger #66204, Morticia #66208: the harness's dispose must outwait a run process that still holds
// the temp tree after the run reads as settled. The fixture reports itself finished, then stays
// alive until the test releases it, for longer than removeTempTree's own retries (40 × 100 ms), so
// without the wait dispose would fail on Windows while the process still held the tree.

const HOLD_MS = 5_000;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('the no-project harness', () => {
	test('dispose waits for a run process that outlives its settled run, then removes the tree', async () => {
		const gate = await testTempDir('aidd-no-project-gate-');
		const release = join(gate, 'release');
		// Hold until released, or for at most 30 s.
		const hold = `{
	const { existsSync: __exists } = await import('node:fs');
	const __until = Date.now() + 30_000;
	while (!__exists(${JSON.stringify(release)}) && Date.now() < __until) await Bun.sleep(50);
}`;
		const h = await noProjectHarness('', hold);
		// One cleanup, in order, so a test that fails part-way never strands the fixture: release
		// it and wait for its processes, even where dispose already failed without waiting (the
		// no-wait control); await the same disposal the test may have started (the test already
		// reported its failure); only then remove the gate the fixture polls (Roger #66214).
		cleanups.push(async () => {
			await writeFile(release, 'go');
			await runProcessesExited(await h.runPids());
			await h.dispose().catch(() => undefined);
			await removeTempTree(gate);
		});
		const result = await h.dispatcher.dispatch({
			executionId: insertScheduledExecution(h.sqlite, 'none'),
			launcher: TEST_LAUNCHER,
			projectPaths: [],
			scope: 'none',
			target: { executionIntent: 'review-only', prompt: 'Summarize.', type: 'directive' },
			trigger: 'manual',
		});
		expect(result.errors).toEqual([]);
		await settled(
			() => h.runService.getRun(result.children[0]?.id ?? ''),
			(row) => row.status !== 'queued' && row.status !== 'running',
		);
		const pids = await h.runPids();
		expect(pids.some((pid) => isProcessAlive(pid))).toBe(true);
		// Its outcome is observed at once, so a rejection (as in the no-wait control) is never left
		// unhandled while the test sleeps.
		let outcome: 'failed' | 'pending' | 'resolved' = 'pending';
		const disposing = h.dispose();
		disposing.then(
			() => (outcome = 'resolved'),
			() => (outcome = 'failed'),
		);
		await Bun.sleep(HOLD_MS);
		// The run settled long ago, but its process is still alive, so dispose is still waiting
		// and the tree is still there.
		expect(outcome).toBe('pending');
		expect(existsSync(h.temp)).toBe(true);
		await writeFile(release, 'go');
		await disposing;
		// Windows can hold the tree a little longer; dispose then leaves and logs it (#69697), and
		// no-project-harness-cleanup.test.ts covers the removal. So only the processes count here.
		expect(pids.filter((pid) => isProcessAlive(pid))).toEqual([]);
	}, 30_000);
});
