import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { readFileSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { mkdir, rm } from 'node:fs/promises';

import type { HeartbeatWatcherContext } from '../../backend/src/services/run/heartbeatWatcherTypes.ts';
import type { QueriesContext } from '../../backend/src/services/run/queryContracts.ts';

import { runs } from '../../backend/src/db/schema.ts';
import { reconcileStaleRuns } from '../../backend/src/services/run/activeRunReconcile.ts';
import { sweepOrphanedRuns } from '../../backend/src/services/run/activeRunSweep.ts';
import { HeartbeatWatcher } from '../../backend/src/services/run/heartbeatWatcher.ts';
import {
	activeRunFilePath,
	CLI_ACTIVE_RUN_STALE_MS,
	writeCliActiveRunRecord,
} from '../../shared/src/metadata/active-runs.ts';
import { controlFixture } from './_helpers/control-fixture.ts';
import { spawnSleeper, writeRunRecord } from './_helpers/run-process-fixture.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// The paths around a missing heartbeat file: a database write that fails, a file that is there but
// can't be read, and a panel that starts while the file is missing.

const RUN = 'missing_file_recovery';
const PAST_WINDOW = CLI_ACTIVE_RUN_STALE_MS + 60_000;
const REMOVED = { status: 'failed', stopReason: 'heartbeat_removed' };
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
	setSystemTime();
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function endedPid(): Promise<number> {
	const sleeper = spawnSleeper();
	sleeper.kill();
	await sleeper.exited;
	return sleeper.pid;
}

async function runRow(options: { hadHeartbeat: boolean; pid: null | number; startedAt?: number }) {
	const startedAt = options.startedAt ?? Date.now() - PAST_WINDOW;
	const fixture = await controlFixture(RUN, startedAt, options.pid);
	cleanups.push(fixture.cleanup);
	if (options.hadHeartbeat) {
		await fixture.ctx.db.update(runs).set({ heartbeatAt: Date.now() }).where(eq(runs.id, RUN));
	}
	const file = activeRunFilePath(fixture.projectPath, RUN);
	return {
		ctx: fixture.ctx,
		file,
		// A folder in the file's place: it is there, and every read of it fails.
		makeUnreadable: () => mkdir(file, { recursive: true }),
		outcome: async () => {
			const [row] = await fixture.ctx.db.select().from(runs).where(eq(runs.id, RUN));
			return { status: row?.status, stopReason: row?.stopReason };
		},
		projectPath: fixture.projectPath,
		queries: fixture.ctx as unknown as QueriesContext,
		resumed: [{ projectPath: fixture.projectPath, runId: RUN }],
	};
}

async function writeEnd(projectPath: string, pid: number): Promise<void> {
	const record = await writeRunRecord(projectPath, { ageMs: 0, id: RUN, pid, pidStartId: null });
	await writeCliActiveRunRecord({
		...record,
		completedAt: Date.now(),
		exitCode: 0,
		state: 'completed',
		stopReason: 'done',
	});
}

test('a run without a pid is booked by a later scan when the first write fails', async () => {
	const run = await runRow({ hadHeartbeat: false, pid: null });
	const record = await writeRunRecord(run.projectPath, {
		ageMs: 0,
		id: RUN,
		pid: process.pid,
		pidStartId: null,
	});
	await writeCliActiveRunRecord({ ...record, pid: null });
	let ended = 0;
	const ctx = { ...run.ctx, onRunTerminal: () => ended++ } as unknown as HeartbeatWatcherContext;
	const watcher = await HeartbeatWatcher.start(run.projectPath, ctx);
	cleanups.push(async () => {
		await watcher.stop();
		await ctx.tailWatchers.get(RUN)?.stop();
	});
	const scan = () => (watcher as unknown as { scan: () => Promise<void> }).scan();
	await rm(run.file);
	await scan();

	const write = spyOn(ctx.commands, 'reconcileDeadRun').mockRejectedValue(
		new Error('disk I/O error'),
	);
	cleanups.push(() => write.mockRestore());
	setSystemTime(new Date(Date.now() + PAST_WINDOW));
	await scan();
	expect(write).toHaveBeenCalled();
	expect((await run.outcome()).status).toBe('running');

	write.mockRestore();
	await scan();
	await scan();
	expect(await run.outcome()).toEqual(REMOVED);
	expect(ended).toBe(1);
});

describe('a heartbeat file that is there but cannot be read', () => {
	test('keeps the orphan sweep from booking the run, until the file is gone', async () => {
		const run = await runRow({ hadHeartbeat: true, pid: await endedPid() });
		await run.makeUnreadable();
		expect(await sweepOrphanedRuns(run.queries, new Map())).toEqual([]);
		expect((await run.outcome()).status).toBe('running');
		await removeTempTree(run.file);
		await sweepOrphanedRuns(run.queries, new Map());
		expect(await run.outcome()).toEqual(REMOVED);
	});

	test('keeps startup from booking the run, and its real end is booked once readable', async () => {
		const pid = await endedPid();
		const run = await runRow({ hadHeartbeat: true, pid });
		await run.makeUnreadable();
		expect(await reconcileStaleRuns(run.queries)).toEqual(run.resumed);
		expect((await run.outcome()).status).toBe('running');
		await removeTempTree(run.file);
		await writeEnd(run.projectPath, pid);
		await reconcileStaleRuns(run.queries);
		expect(await run.outcome()).toEqual({ status: 'completed', stopReason: 'done' });
	});

	test('does not count content that is no record, which would keep a dead run for good', async () => {
		const run = await runRow({ hadHeartbeat: true, pid: await endedPid() });
		await Bun.write(run.file, '{"id":');
		await sweepOrphanedRuns(run.queries, new Map());
		expect(await run.outcome()).toEqual(REMOVED);
	});
});

describe('a heartbeat file that one look misses', () => {
	async function endedRunMissedOnce() {
		const pid = await endedPid();
		const run = await runRow({ hadHeartbeat: true, pid });
		await writeEnd(run.projectPath, pid);
		const missed = spyOn(fsPromises, 'readFile').mockRejectedValueOnce(
			Object.assign(new Error('no such file'), { code: 'ENOENT' }),
		);
		cleanups.push(() => missed.mockRestore());
		return { missed, run };
	}

	test('does not let the orphan sweep book the run', async () => {
		const { missed, run } = await endedRunMissedOnce();
		expect(await sweepOrphanedRuns(run.queries, new Map())).toEqual([]);
		expect(missed).toHaveBeenCalledTimes(2);
		expect((await run.outcome()).status).toBe('running');
	});

	test('does not hide the real end from startup', async () => {
		const { run } = await endedRunMissedOnce();
		await reconcileStaleRuns(run.queries);
		expect(await run.outcome()).toEqual({ status: 'completed', stopReason: 'done' });
	});
});

describe('a panel that starts while the heartbeat file is missing', () => {
	test('gives a dead run that had heartbeats the reason that keeps it in the history', async () => {
		const run = await runRow({ hadHeartbeat: true, pid: await endedPid() });
		expect(await reconcileStaleRuns(run.queries)).toEqual([]);
		expect(await run.outcome()).toEqual(REMOVED);
	});

	test('still books a dead run that never had one as never seen', async () => {
		const run = await runRow({ hadHeartbeat: false, pid: await endedPid() });
		await reconcileStaleRuns(run.queries);
		expect(await run.outcome()).toEqual({ status: 'failed', stopReason: 'heartbeat_missing' });
	});

	test('finds an end that was written while the process was being judged', async () => {
		const pid = await endedPid();
		const run = await runRow({ hadHeartbeat: true, pid });
		await writeEnd(run.projectPath, pid);
		const end = readFileSync(run.file);
		await rm(run.file);
		const kill = process.kill.bind(process);
		const probe = spyOn(process, 'kill').mockImplementation((target, signal) => {
			if (target === pid) writeFileSync(run.file, end);
			return kill(target, signal);
		});
		cleanups.push(() => probe.mockRestore());
		await reconcileStaleRuns(run.queries);
		expect((await run.outcome()).status).toBe('completed');
	});

	test.each([
		['past its startup window', PAST_WINDOW],
		['just after its launch', 5_000],
	])('watches the project of a living run %s', async (_when, age) => {
		const run = await runRow({
			hadHeartbeat: true,
			pid: process.pid,
			startedAt: Date.now() - age,
		});
		expect(await reconcileStaleRuns(run.queries)).toEqual(run.resumed);
		expect((await run.outcome()).status).toBe('running');
	});
});
