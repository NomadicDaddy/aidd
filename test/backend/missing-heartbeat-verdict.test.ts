import { afterEach, describe, expect, test } from 'bun:test';

import { CLI_ACTIVE_RUN_STALE_MS } from '../../shared/src/metadata/active-runs/record.ts';
import { missingHeartbeatVerdict } from '../../backend/src/services/run/activeRunSweep.ts';

// The one verdict boot reconcile and the orphan sweep share for a run row with no heartbeat file.
// Only `dead` lets either fail the row and reap its worktree and leases (lease design revisions 6
// and 7). A null pid is unknown, not dead, and EPERM is alive.

const realKill = process.kill.bind(process);
afterEach(() => {
	process.kill = realKill;
});

function exitedPid(): number {
	const child = Bun.spawnSync([process.execPath, '-e', 'console.log(process.pid)'], {
		stdout: 'pipe',
		windowsHide: true,
	});
	return Number(new TextDecoder().decode(child.stdout).trim());
}

const NOW = 1_800_000_000_000;
const inGrace = NOW - 5_000;
const pastGrace = NOW - CLI_ACTIVE_RUN_STALE_MS - 60_000;

describe('missingHeartbeatVerdict', () => {
	test('inside the startup window a null or live pid is starting', () => {
		expect(missingHeartbeatVerdict({ pid: null, startedAt: inGrace }, NOW)).toBe('starting');
		expect(missingHeartbeatVerdict({ pid: process.pid, startedAt: inGrace }, NOW)).toBe(
			'starting',
		);
	});

	test('a recorded pid that is gone is dead at any age', () => {
		const pid = exitedPid();
		expect(missingHeartbeatVerdict({ pid, startedAt: inGrace }, NOW)).toBe('dead');
		expect(missingHeartbeatVerdict({ pid, startedAt: pastGrace }, NOW)).toBe('dead');
	});

	test('past the window a live pid is alive and a null pid is unknown, and neither is dead', () => {
		expect(missingHeartbeatVerdict({ pid: process.pid, startedAt: pastGrace }, NOW)).toBe(
			'alive',
		);
		expect(missingHeartbeatVerdict({ pid: null, startedAt: pastGrace }, NOW)).toBe('unknown');
	});

	test('EPERM is alive, not dead (test 6)', () => {
		const pid = exitedPid();
		process.kill = ((target: number, signal?: number | string) => {
			if (target === pid) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
			return realKill(target, signal);
		}) as typeof process.kill;
		expect(missingHeartbeatVerdict({ pid, startedAt: pastGrace }, NOW)).toBe('alive');
	});
});
