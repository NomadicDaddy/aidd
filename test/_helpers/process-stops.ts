import { afterAll, afterEach, beforeAll } from 'bun:test';

import { guardProcessStops, identifySince } from '../../shared/src/lib/processHold.ts';
import { identityKey, type ProcessIdentity } from '../../shared/src/lib/processOwnership.ts';
import { startTimeMs } from '../../shared/src/lib/processStart.ts';
import { stopOwned } from '../../shared/src/lib/processStop.ts';
import { listProcessTable } from '../../shared/src/lib/processTable.ts';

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
	const slackMs = process.platform === 'win32' ? 0 : 1000; // POSIX start times are rounded.
	if (started !== undefined && started >= performance.timeOrigin - slackMs) return true;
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
 * The console windows Windows puts under a hidden program: every `conhost.exe` that names it as
 * parent and started no earlier. Read from the list here, not through the rule being tested.
 */
async function consolesOf(own: readonly ProcessIdentity[]): Promise<ProcessIdentity[]> {
	if (process.platform !== 'win32') return [];
	const consoles: ProcessIdentity[] = [];
	for (const { name, pid, ppid, startId } of (await listProcessTable()) ?? []) {
		if (name?.toLowerCase() !== 'conhost.exe' || startId === undefined) continue;
		const parent = own.find((entry) => entry.pid === ppid);
		if (parent === undefined || BigInt(startId) < BigInt(parent.startId)) continue;
		consoles.push({ name, pid, ppid, startId });
	}
	return consoles;
}

/**
 * Lets one file's tests stop only the processes they name first, and those processes' consoles.
 * The check is a plain list, so it holds even if the rule being tested is wrong: anything else is
 * refused and fails the test.
 * @returns Names processes the test started, by number and start time.
 */
export function allowStopsOfNamed(): (...own: ProcessIdentity[]) => Promise<void> {
	const named = new Set<string>();
	beforeAll(() =>
		guardProcessStops((identity) => {
			if (named.has(identityKey(identity))) return refuseOlderThanThisRun(identity);
			return fail(
				`a test tried to stop process ${String(identity.pid)} (${identity.name ?? 'no name'}, ` +
					`parent ${String(identity.ppid)}), which it never named`,
			);
		}),
	);
	afterEach(() => named.clear());
	afterAll(refuseProcessStops);
	return async (...own) => {
		for (const identity of [...own, ...(await consolesOf(own))]) {
			named.add(identityKey(identity));
		}
	};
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
