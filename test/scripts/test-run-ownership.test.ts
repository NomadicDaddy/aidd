import { describe, expect, test } from 'bun:test';

import { admitToRun, RUN_ENV } from '../../scripts/lib/test-run/admission.ts';
import { currentEndpointPlatform, listEndpoints } from '../../scripts/lib/test-run/endpoints.ts';
import {
	acquireRunLock,
	holderName,
	listenUnique,
	memberName,
	newRunToken,
} from '../../scripts/lib/test-run/run-lock.ts';
import { phaseMarksIn } from '../../scripts/lib/test-run/phase-marks.ts';
import { ownTestRun, realOwnershipDeps } from '../../scripts/lib/test-run/run-ownership.ts';
import { testTempDirSync } from '../_helpers/temp.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';

allowProcessStops();

// remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, criterion 4: a delegate
// whose holder dies resumes the run (no new-run cleanup) and keeps any rival out. The registration
// failure order (criterion 7) is pinned in test-run-stall-watchdog.test.ts.

const platform = currentEndpointPlatform();
const marks = phaseMarksIn(testTempDirSync('phase-marks-'));

async function names(): Promise<ReadonlySet<string>> {
	const listing = await listEndpoints(platform);
	if (listing.kind !== 'listed') throw new Error(listing.reason);
	return listing.names;
}

describe('run ownership', () => {
	test('a delegate takes over when its holder dies, and a rival never gets in', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const coverage = await acquireRunLock(key, { pid: process.ppid, token });
		if (coverage.kind !== 'held') throw new Error(coverage.reason);
		const owned = await ownTestRun(
			realOwnershipDeps(
				key,
				() =>
					admitToRun({
						env: { [RUN_ENV]: `${key}:${token}` },
						key,
						list: () => listEndpoints(platform),
						marks,
						pid: process.pid,
						platform,
						ppid: process.ppid,
						role: 'delegate',
						waitMs: 1_000,
					}),
				marks,
			),
		);
		if (owned.kind !== 'owned') throw new Error(owned.reason);
		await coverage.run.release();
		const deadline = performance.now() + 5_000;
		while (!(await names()).has(holderName(key, token, process.pid))) {
			if (performance.now() > deadline) throw new Error('no takeover');
			await Bun.sleep(100);
		}
		expect(owned.ownership.lostHolder()).toBeUndefined();
		expect((await acquireRunLock(key)).kind).toBe('refused');
		await owned.ownership.release();
		const after = await names();
		expect(after.has(holderName(key, token, process.pid))).toBe(false);
		expect(after.has(memberName(key, token, process.pid))).toBe(false);
	}, 20_000);

	test('a takeover refuses while a process of another run is alive', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const stranger = await listenUnique(memberName(key, newRunToken(), 6001), platform);
		const member = await listenUnique(memberName(key, token, 6002), platform);
		const resumed = await acquireRunLock(key, { member, pid: 6002, token });
		expect(resumed.kind).toBe('refused');
		await stranger.close();
		const retried = await acquireRunLock(key, { member, pid: 6002, token });
		expect(retried.kind).toBe('held');
		if (retried.kind === 'held') await retried.run.release();
		await member.close();
	});
});
