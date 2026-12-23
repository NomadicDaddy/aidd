import { afterAll, beforeAll } from 'bun:test';

import { guardProcessStops, identifySince } from '../../shared/src/lib/processHold.ts';
import type { ProcessIdentity } from '../../shared/src/lib/processOwnership.ts';
import { startTimeMs } from '../../shared/src/lib/processStart.ts';
import { stopOwned } from '../../shared/src/lib/processStop.ts';

/** Printed as well as thrown: some callers swallow a failed stop. */
function fail(message: string): never {
	console.error(`REFUSED STOP: ${message}`);
	throw new Error(message);
}

/** Refuses every real stop: a test that forgot its fakes fails instead of ending a program. */
export function refuseProcessStops(): void {
	guardProcessStops(({ pid }) =>
		fail(
			`a test tried to stop the real process ${String(pid)}: use a fake, or call ` +
				'allowProcessStops() in a file whose tests start their own processes',
		),
	);
}

function refuseOlderThanThisRun({ pid, startId }: ProcessIdentity): boolean {
	const started = startTimeMs(startId);
	// A second's slack: POSIX start times are rounded.
	if (started !== undefined && started >= performance.timeOrigin - 1000) return true;
	return fail(`a test tried to stop process ${String(pid)}, which is older than the test run`);
}

/**
 * Lets one file's tests stop real processes, for tests that start their own. Even then, nothing
 * that was running before this test process can be stopped.
 */
export function allowProcessStops(): void {
	beforeAll(() => guardProcessStops(refuseOlderThanThisRun));
	afterAll(refuseProcessStops);
}

/**
 * Stops a process a fixture started and reported by number, with everything under it.
 * @param pid The reported number; anything that isn't one is ignored.
 * @param reportedAt When it was reported. A process that got the number later is left alone.
 */
export async function stopReported(pid: number, reportedAt: number): Promise<void> {
	const reported = await identifySince(pid, reportedAt);
	if (reported !== null) await stopOwned([reported]);
}
