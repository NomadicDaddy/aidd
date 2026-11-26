import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { isProcessAlive } from '../../shared/src/lib/processTree.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { noProjectHarness, settled } from './_helpers/no-project-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';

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
		// Hold until released, or for at most 30 s. Cleanup releases it first, then disposes, then
		// removes the gate, so a test that fails early never leaves the process holding the tree.
		const hold = `{
	const { existsSync: __exists } = await import('node:fs');
	const __until = Date.now() + 30_000;
	while (!__exists(${JSON.stringify(release)}) && Date.now() < __until) await Bun.sleep(50);
}`;
		cleanups.push(() => writeFile(release, 'go'));
		const h = await noProjectHarness('', hold);
		cleanups.push(h.dispose, () => removeTempTree(gate));
		const result = await h.dispatcher.dispatch({
			executionId: insertScheduledExecution(h.sqlite, 'none'),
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
		let disposed = false;
		const disposing = h.dispose().then(() => {
			disposed = true;
		});
		await Bun.sleep(HOLD_MS);
		// The run settled long ago, but its process is still alive, so dispose is still waiting
		// and the tree is still there.
		expect(disposed).toBe(false);
		expect(existsSync(h.temp)).toBe(true);
		await writeFile(release, 'go');
		await disposing;
		expect(pids.filter((pid) => isProcessAlive(pid))).toEqual([]);
		expect(existsSync(h.temp)).toBe(false);
	}, 30_000);
});
