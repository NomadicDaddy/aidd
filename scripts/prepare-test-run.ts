/**
 * The gate's `prepare:test-run` step, just before its `test` step: `bun run prepare:test-run`.
 *
 * It fails when another test run of this checkout is active, and otherwise clears the fixture
 * trees killed runs left behind, holding the run lock while it does. It is uncacheable on purpose:
 * the `test` step replays from the runner's cache when its inputs are unchanged, and a replay runs
 * nothing, so without this step a gate beside a live suite would report a pass, and litter would
 * stay until the next cold run. aidd's own runner did both jobs itself before the smokestack
 * runner, which runs each step as a plain argument list.
 */
import { cwd, exit } from 'node:process';

import { removeTempTree } from '../shared/src/lib/remove-temp-tree.ts';
import { takeTestRunLockForGate } from './lib/test-run-lock.ts';
import { sweepOrphanTestTempTrees, testTempRootFor } from './lib/test-temp-root.ts';

export async function prepareTestRun(projectRoot = cwd()): Promise<number> {
	const lock = await takeTestRunLockForGate(projectRoot);
	if (lock === undefined) return 1;
	try {
		await removeTempTree(testTempRootFor(projectRoot));
		await sweepOrphanTestTempTrees(projectRoot);
	} finally {
		await lock.release();
	}
	console.log('[OK] prepare:test-run -- no other test run is active; fixture litter cleared.');
	return 0;
}

if (import.meta.main) exit(await prepareTestRun());
