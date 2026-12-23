import type { QueriesContext } from '../../backend/src/services/run/queryContracts.ts';

import { afterEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';

import { eq } from 'drizzle-orm';

import { runs } from '../../backend/src/db/schema.ts';
import { reconcileStaleRuns } from '../../backend/src/services/run/activeRunReconcile.ts';
import { killRun, stopRun } from '../../backend/src/services/run/control.ts';
import { readProcessEntry } from '../../shared/src/lib/processTable.ts';
import { isProcessAlive } from '../../shared/src/lib/processTree.ts';
import {
	createCliActiveRunRecord,
	writeCliActiveRunRecord,
} from '../../shared/src/metadata/active-runs.ts';
import { runStopFilePath } from '../../shared/src/metadata/paths.ts';
import { controlFixture } from './_helpers/control-fixture.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';

allowProcessStops();

// A run whose CLI keeps working but cannot write its heartbeat (antivirus EBUSY, a full disk, a
// starved event loop) looks stale while its pid is live. Stop used to call that dead: it marked the
// row stopped and deleted the stop request, and the run kept editing the repository with nothing
// able to stop it. Kill skipped the kill the same way. The recorded start time now tells this run
// apart from a pid that merely got reused, which is the case the old rule was protecting against.

const RUN = 'stale_alive';
const sleepers: { kill: () => void }[] = [];

afterEach(() => {
	for (const sleeper of sleepers.splice(0)) sleeper.kill();
});

function spawnSleeper(): number {
	const proc = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(60_000)'], {
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
	sleepers.push(proc);
	return proc.pid;
}

async function staleHeartbeat(projectPath: string, pid: number, pidStartId: string): Promise<void> {
	const tenMinutesAgo = Date.now() - 10 * 60_000;
	await writeCliActiveRunRecord({
		...createCliActiveRunRecord({
			backend: 'codex',
			id: RUN,
			mode: 'coding',
			model: undefined,
			projectDir: projectPath,
			provider: undefined,
			reasoningEffort: 'low',
			source: 'web',
		}),
		heartbeatAt: tenMinutesAgo,
		pid,
		pidStartId,
		startedAt: tenMinutesAgo,
		state: 'running',
	});
}

test('stop on a live run with a stale heartbeat keeps the row running and the stop request', async () => {
	const pid = spawnSleeper();
	const startId = (await readProcessEntry(pid))?.startId;
	expect(startId).toBeDefined();
	const fixture = await controlFixture(RUN, Date.now() - 10 * 60_000);
	try {
		await staleHeartbeat(fixture.projectPath, pid, startId ?? '');
		await stopRun(fixture.ctx, RUN);

		expect(fixture.status()).toEqual({ status: 'running' });
		expect(existsSync(runStopFilePath(fixture.projectPath, RUN))).toBe(true);
	} finally {
		await fixture.cleanup();
	}
});

test('kill on a live run with a stale heartbeat really kills it', async () => {
	const pid = spawnSleeper();
	const startId = (await readProcessEntry(pid))?.startId;
	const fixture = await controlFixture(RUN, Date.now() - 10 * 60_000);
	try {
		await staleHeartbeat(fixture.projectPath, pid, startId ?? '');
		await killRun(fixture.ctx, RUN);

		for (let i = 0; i < 40 && isProcessAlive(pid); i++) await Bun.sleep(50);
		expect(isProcessAlive(pid)).toBe(false);
	} finally {
		await fixture.cleanup();
	}
});

// With no heartbeat at all, the row's pid was the whole story, and it may since belong to an
// unrelated process (managed-run-launcher and detached-web-runs, the row-pid sentence). It is
// signalled only when the row's recorded start identity matches.
const HOUR_AGO = (): number => Date.now() - 60 * 60_000;

test('no heartbeat: a row pid with no recorded identity is never signalled', async () => {
	const pid = spawnSleeper();
	const fixture = await controlFixture(RUN, HOUR_AGO(), pid);
	try {
		await killRun(fixture.ctx, RUN);
		expect(fixture.status()).toEqual({ status: 'killed' });
		expect(isProcessAlive(pid)).toBe(true);
		// Identity unknown, so the real run, if this were it, still finds a request to stop.
		expect(existsSync(runStopFilePath(fixture.projectPath, RUN))).toBe(true);
	} finally {
		await fixture.cleanup();
	}
});

// Stop on such a row keeps its request, which may never be answered, so the row says so and points
// at Kill instead of sitting there silently (Morticia #46491).
test('no heartbeat: Stop on an unconfirmed live pid leaves the row running and says why', async () => {
	const pid = spawnSleeper();
	const fixture = await controlFixture(RUN, HOUR_AGO(), pid);
	try {
		await stopRun(fixture.ctx, RUN);
		const [row] = await fixture.ctx.db.select().from(runs).where(eq(runs.id, RUN));
		expect(row?.status).toBe('running');
		expect(row?.errorMessage).toContain(`pid ${String(pid)} could not be confirmed`);
		expect(row?.errorMessage).toContain('Kill');
		expect(isProcessAlive(pid)).toBe(true);
		expect(existsSync(runStopFilePath(fixture.projectPath, RUN))).toBe(true);

		// Kill retires the row, and the note asking for a Kill goes with it (Roger #46522).
		await killRun(fixture.ctx, RUN);
		const [killed] = await fixture.ctx.db.select().from(runs).where(eq(runs.id, RUN));
		expect(killed?.status).toBe('killed');
		expect(killed?.errorMessage).toBeNull();
	} finally {
		await fixture.cleanup();
	}
});

test('no heartbeat: the run finishing on its own also clears the unconfirmed-pid note', async () => {
	const pid = spawnSleeper();
	const fixture = await controlFixture(RUN, HOUR_AGO(), pid);
	try {
		await stopRun(fixture.ctx, RUN);
		const record = {
			...createCliActiveRunRecord({
				backend: 'codex',
				id: RUN,
				mode: 'coding',
				model: undefined,
				projectDir: fixture.projectPath,
				provider: undefined,
				reasoningEffort: 'low',
				source: 'web',
			}),
			state: 'stopped' as const,
		};
		await fixture.commands.terminalizeRun({
			completedAt: Date.now(),
			continuationValue: 'none',
			durationMs: 1,
			finalStatus: 'stopped',
			record,
		});
		const [row] = await fixture.ctx.db.select().from(runs).where(eq(runs.id, RUN));
		expect(row?.status).toBe('stopped');
		expect(row?.errorMessage).toBeNull();
	} finally {
		await fixture.cleanup();
	}
});

test('no heartbeat: a row pid now held by another process is never signalled', async () => {
	const pid = spawnSleeper();
	const fixture = await controlFixture(RUN, HOUR_AGO(), pid, 'some-other-process');
	try {
		await killRun(fixture.ctx, RUN);
		expect(fixture.status()).toEqual({ status: 'killed' });
		expect(isProcessAlive(pid)).toBe(true);
	} finally {
		await fixture.cleanup();
	}
});

test('no heartbeat: a row pid whose recorded identity matches is still killed', async () => {
	const pid = spawnSleeper();
	const startId = (await readProcessEntry(pid))?.startId ?? null;
	expect(startId).not.toBeNull();
	const fixture = await controlFixture(RUN, HOUR_AGO(), pid, startId);
	try {
		await killRun(fixture.ctx, RUN);
		for (let i = 0; i < 40 && isProcessAlive(pid); i++) await Bun.sleep(50);
		expect(isProcessAlive(pid)).toBe(false);
	} finally {
		await fixture.cleanup();
	}
});

test('a reused pid (different start time) is never signalled, and the row ends', async () => {
	const pid = spawnSleeper();
	const fixture = await controlFixture(RUN, Date.now() - 10 * 60_000);
	try {
		await staleHeartbeat(fixture.projectPath, pid, 'some-other-process');
		await killRun(fixture.ctx, RUN);

		expect(fixture.status()).toEqual({ status: 'killed' });
		expect(isProcessAlive(pid)).toBe(true);
	} finally {
		await fixture.cleanup();
	}
});

// A run that ends while the web server is down is closed at startup from its terminal heartbeat;
// that path must drop the note too (Morticia #46542).
test('no heartbeat: a run closed at startup from its terminal heartbeat drops the note', async () => {
	const pid = spawnSleeper();
	const fixture = await controlFixture(RUN, HOUR_AGO(), pid);
	try {
		await stopRun(fixture.ctx, RUN);
		await writeCliActiveRunRecord({
			...createCliActiveRunRecord({
				backend: 'codex',
				id: RUN,
				mode: 'coding',
				model: undefined,
				projectDir: fixture.projectPath,
				provider: undefined,
				reasoningEffort: 'low',
				source: 'web',
			}),
			completedAt: Date.now(),
			exitCode: 0,
			state: 'stopped',
		});
		await reconcileStaleRuns(fixture.ctx as unknown as QueriesContext);
		const [row] = await fixture.ctx.db.select().from(runs).where(eq(runs.id, RUN));
		expect(row?.status).toBe('stopped');
		expect(row?.errorMessage).toBeNull();
	} finally {
		await fixture.cleanup();
	}
});
