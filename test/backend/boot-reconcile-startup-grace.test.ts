import { expect, test } from 'bun:test';

import type { QueriesContext } from '../../backend/src/services/run/queryContracts.ts';

import { reconcileStaleRuns } from '../../backend/src/services/run/activeRunReconcile.ts';
import { controlFixture } from './_helpers/control-fixture.ts';

// A web restart while a detached run is between spawn and its first heartbeat used to fail the
// row at once (no startup grace on the boot path), reap its worktree, and free its ceiling slot,
// while the child went on running. The in-session sweep already spared such a run; boot now does
// the same and leaves it to that sweep.

test('boot leaves a run that is still inside its startup window running', async () => {
	const fixture = await controlFixture('just_launched', Date.now() - 5_000);
	try {
		await reconcileStaleRuns(fixture.ctx as unknown as QueriesContext);
		expect(fixture.status()).toEqual({ status: 'running' });
	} finally {
		await fixture.cleanup();
	}
});

// Past the window, boot fails the row only when its recorded pid is gone (ESRCH). A null pid isn't
// proof of death (a detached child records its pid only with its first heartbeat), and a live pid is
// a slow child, so both are left running and shown as "No heartbeat since start" (lease design
// revisions 6 and 7, tests 10 and 11).

/** A pid that is certainly not running: a child that has already exited. */
function exitedPid(): number {
	const child = Bun.spawnSync([process.execPath, '-e', 'console.log(process.pid)'], {
		stdout: 'pipe',
		windowsHide: true,
	});
	return Number(new TextDecoder().decode(child.stdout).trim());
}

const PAST_WINDOW = 10 * 60_000;

test('boot leaves a heartbeat-less run with a null pid running past its startup window', async () => {
	const fixture = await controlFixture('pidless', Date.now() - PAST_WINDOW);
	try {
		await reconcileStaleRuns(fixture.ctx as unknown as QueriesContext);
		expect(fixture.status()).toEqual({ status: 'running' });
	} finally {
		await fixture.cleanup();
	}
});

test('boot leaves a heartbeat-less run whose pid is alive running past its startup window', async () => {
	const fixture = await controlFixture('slow_child', Date.now() - PAST_WINDOW, process.pid);
	try {
		await reconcileStaleRuns(fixture.ctx as unknown as QueriesContext);
		expect(fixture.status()).toEqual({ status: 'running' });
	} finally {
		await fixture.cleanup();
	}
});

test('boot still fails a heartbeat-less run whose recorded pid is gone', async () => {
	const fixture = await controlFixture('long_gone', Date.now() - PAST_WINDOW, exitedPid());
	try {
		await reconcileStaleRuns(fixture.ctx as unknown as QueriesContext);
		expect(fixture.status()).toEqual({ status: 'failed' });
	} finally {
		await fixture.cleanup();
	}
});
