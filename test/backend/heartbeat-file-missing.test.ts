import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { writeFileSync } from 'node:fs';
import { appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { HeartbeatWatcherContext } from '../../backend/src/services/run/heartbeatWatcherTypes.ts';
import type { QueriesContext } from '../../backend/src/services/run/queryContracts.ts';

import { runs } from '../../backend/src/db/schema.ts';
import { webLogger } from '../../backend/src/logger.ts';
import { sweepOrphanedRuns } from '../../backend/src/services/run/activeRunSweep.ts';
import { HeartbeatWatcher } from '../../backend/src/services/run/heartbeatWatcher.ts';
import { readProcessEntry } from '../../shared/src/lib/processTable.ts';
import {
	activeRunFilePath,
	CLI_ACTIVE_RUN_STALE_MS,
	type CliActiveRunRecord,
	writeCliActiveRunRecord,
} from '../../shared/src/metadata/active-runs.ts';
import { controlFixture } from './_helpers/control-fixture.ts';
import { spawnSleeper, writeRunRecord } from './_helpers/run-process-fixture.ts';

// On 2026-12-29 one listing of active-runs came back without the file of a run that was working,
// and the run was booked as failed at once. A missing file is now judged like an old heartbeat: the
// run is given up only when its process is gone.

const RUN = 'missing_file';
const REMOVED = {
	errorMessage: 'Heartbeat file removed while run still active; reconciled to failed.',
	status: 'failed',
	stopReason: 'heartbeat_removed',
};
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
	setSystemTime();
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function watchedRun(options: { pid?: null; pidStartId?: string } = {}) {
	const sleeper = spawnSleeper();
	const fixture = await controlFixture(RUN, Date.now());
	cleanups.push(fixture.cleanup, () => sleeper.kill());
	const written = await writeRunRecord(fixture.projectPath, {
		ageMs: 0,
		id: RUN,
		pid: sleeper.pid,
		pidStartId:
			options.pidStartId ?? (await readProcessEntry(sleeper.pid))?.startId ?? 'unreadable',
	});
	const record: CliActiveRunRecord = {
		...written,
		logPath: join(fixture.projectPath, 'run.log'),
		pid: options.pid === null ? null : written.pid,
		source: 'web',
	};
	await Bun.write(join(fixture.projectPath, 'run.log'), 'started\n');
	await writeCliActiveRunRecord(record);

	const frames: { payload: unknown; type: string }[] = [];
	const ctx = {
		...fixture.ctx,
		hub: { broadcast: (frame: { payload: unknown; type: string }) => frames.push(frame) },
	} as unknown as HeartbeatWatcherContext;
	const warn = spyOn(webLogger, 'warn');
	cleanups.push(() => warn.mockRestore());
	const watcher = await HeartbeatWatcher.start(fixture.projectPath, ctx);
	cleanups.push(async () => {
		await watcher.stop();
		await ctx.tailWatchers.get(RUN)?.stop();
	});

	const file = activeRunFilePath(fixture.projectPath, RUN);
	const row = async () => {
		const [found] = await ctx.db.select().from(runs).where(eq(runs.id, RUN));
		if (!found) throw new Error('The run row is gone.');
		return found;
	};
	return {
		ctx,
		endProcess: async () => {
			sleeper.kill();
			await sleeper.exited;
		},
		file,
		frames,
		missingLogs: () =>
			warn.mock.calls
				.map((call) => call as unknown as [Record<string, unknown>, string])
				.filter(([fields]) => fields.runId === RUN && 'missingMs' in fields),
		outcome: async () => {
			const { errorMessage, status, stopReason } = await row();
			return { errorMessage, status, stopReason };
		},
		projectPath: fixture.projectPath,
		record,
		removeFile: () => rm(file),
		row,
		sweep: () =>
			sweepOrphanedRuns(
				ctx as unknown as QueriesContext,
				new Map([[fixture.projectPath, watcher]]),
			),
		// The timers and the folder's change events call this same method.
		scan: () => (watcher as unknown as { scan: () => Promise<void> }).scan(),
	};
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		if (Date.now() > deadline) throw new Error('Condition not met in time.');
		await Bun.sleep(20);
	}
}

describe('a missing heartbeat file whose process lives', () => {
	test('keeps the run and its log, and the real end is booked', async () => {
		const run = await watchedRun();
		await run.removeFile();
		await run.scan();
		await run.scan();
		expect((await run.row()).status).toBe('running');
		expect(run.ctx.tailWatchers.has(RUN)).toBe(true);
		await appendFile(join(run.projectPath, 'run.log'), 'still working\n');
		await until(() => JSON.stringify(run.frames).includes('still working'));
		expect(run.frames.filter((frame) => frame.type === 'run_status')).toEqual([]);

		await writeCliActiveRunRecord({
			...run.record,
			completedAt: Date.now(),
			exitCode: 0,
			state: 'completed',
			stopReason: 'done',
		});
		await run.endProcess();
		await run.scan();
		await until(async () => (await run.row()).status !== 'running');
		expect(await run.outcome()).toEqual({
			errorMessage: null,
			status: 'completed',
			stopReason: 'done',
		});
	});

	test('is logged once, with the run and the time, when the file is back', async () => {
		const run = await watchedRun();
		await run.removeFile();
		await run.scan();
		await run.scan();
		await Bun.sleep(150);
		const heartbeatAt = Date.now() + 9_000;
		await writeCliActiveRunRecord({ ...run.record, heartbeatAt });
		await run.scan();
		await run.scan();
		await until(async () => (await run.row()).heartbeatAt === heartbeatAt);
		expect((await run.row()).status).toBe('running');
		expect(run.missingLogs()).toHaveLength(1);
		expect(Number(run.missingLogs()[0]?.[0].missingMs)).toBeGreaterThanOrEqual(150);
	});

	test('is logged once when the file never comes back and the process ends', async () => {
		const run = await watchedRun();
		await run.removeFile();
		await run.scan();
		expect(run.missingLogs()).toHaveLength(0);
		await run.endProcess();
		await run.scan();
		await until(async () => (await run.row()).status !== 'running');
		await run.scan();
		expect(await run.outcome()).toEqual(REMOVED);
		expect(run.missingLogs()).toHaveLength(1);
	});
});

describe('a missing heartbeat file whose process is gone', () => {
	test('books the run as failed, as before', async () => {
		const run = await watchedRun();
		await run.endProcess();
		await run.removeFile();
		await run.scan();
		await until(async () => (await run.row()).status !== 'running');
		expect(await run.outcome()).toEqual(REMOVED);
		await until(() => !run.ctx.tailWatchers.has(RUN));
		expect(run.missingLogs()).toHaveLength(0);
	});

	test('counts a pid that now belongs to another process as gone', async () => {
		const run = await watchedRun({ pidStartId: 'some-other-process' });
		await run.removeFile();
		await run.scan();
		await until(async () => (await run.row()).status !== 'running');
		expect(await run.outcome()).toEqual(REMOVED);
	});

	test('finds an end that was written after the listing', async () => {
		const run = await watchedRun();
		await run.removeFile();
		await run.scan();
		await run.endProcess();
		// The end lands while the process is being judged: after the listing, before the second look.
		const end = JSON.stringify({
			...run.record,
			completedAt: Date.now(),
			exitCode: 0,
			state: 'completed',
			stopReason: 'done',
		});
		const kill = process.kill.bind(process);
		const probe = spyOn(process, 'kill').mockImplementation((pid, signal) => {
			if (pid === run.record.pid) writeFileSync(run.file, end);
			return kill(pid, signal);
		});
		cleanups.push(() => probe.mockRestore());
		await run.scan();
		await until(async () => (await run.row()).status !== 'running');
		expect((await run.outcome()).status).toBe('completed');
	});

	test('leaves a run alone whose end was booked and tidied up', async () => {
		const run = await watchedRun();
		await run.ctx.db.update(runs).set({ status: 'completed' }).where(eq(runs.id, RUN));
		await run.endProcess();
		await run.removeFile();
		await run.scan();
		await until(() => !run.ctx.tailWatchers.has(RUN));
		expect((await run.row()).status).toBe('completed');
	});

	test('books an end that was read but could not be written before the file went', async () => {
		const run = await watchedRun();
		const terminalizeRun = spyOn(run.ctx.commands, 'terminalizeRun').mockRejectedValue(
			new Error('disk I/O error'),
		);
		await run.endProcess();
		await writeCliActiveRunRecord({
			...run.record,
			completedAt: Date.now(),
			exitCode: 0,
			state: 'completed',
			stopReason: 'done',
		});
		await run.scan();
		expect((await run.row()).status).toBe('running');
		await run.removeFile();
		terminalizeRun.mockRestore();
		await run.scan();
		await until(async () => (await run.row()).status !== 'running');
		expect((await run.outcome()).status).toBe('completed');
	});

	test('the orphan sweep leaves an end that was read but not yet written to the watcher', async () => {
		const run = await watchedRun();
		const terminalizeRun = spyOn(run.ctx.commands, 'terminalizeRun').mockRejectedValue(
			new Error('disk I/O error'),
		);
		await run.endProcess();
		await writeCliActiveRunRecord({
			...run.record,
			completedAt: Date.now(),
			exitCode: 0,
			state: 'completed',
			stopReason: 'done',
		});
		await run.scan();
		await run.removeFile();
		// The database works again, and the sweep comes before the watcher's next scan.
		terminalizeRun.mockRestore();
		expect(await run.sweep()).toEqual([]);
		expect((await run.row()).status).toBe('running');
		await run.scan();
		await until(async () => (await run.row()).status !== 'running');
		expect(await run.outcome()).toEqual({
			errorMessage: null,
			status: 'completed',
			stopReason: 'done',
		});
	});

	test('the orphan sweep gives the same reason when it is first', async () => {
		const run = await watchedRun();
		await run.removeFile();
		await run.scan();
		await run.endProcess();
		await run.sweep();
		expect(await run.outcome()).toEqual(REMOVED);
	});
});

describe('a missing heartbeat file without a recorded pid', () => {
	test('is given the stale time to come back, then the run is booked as failed', async () => {
		const run = await watchedRun({ pid: null });
		await run.removeFile();
		await run.scan();
		expect((await run.row()).status).toBe('running');
		const now = Date.now();
		setSystemTime(new Date(now + CLI_ACTIVE_RUN_STALE_MS - 10_000));
		await run.scan();
		expect((await run.row()).status).toBe('running');
		setSystemTime(new Date(now + CLI_ACTIVE_RUN_STALE_MS + 10_000));
		await run.scan();
		setSystemTime();
		await until(async () => (await run.row()).status !== 'running');
		expect(await run.outcome()).toEqual(REMOVED);
	});

	test('is an ordinary run again when the file is back in time', async () => {
		const run = await watchedRun({ pid: null });
		await run.removeFile();
		await run.scan();
		const now = Date.now() + CLI_ACTIVE_RUN_STALE_MS + 10_000;
		await writeCliActiveRunRecord({ ...run.record, heartbeatAt: now });
		await run.scan();
		setSystemTime(new Date(now));
		await run.scan();
		expect((await run.row()).status).toBe('running');
		// A second gap starts its own wait.
		await run.removeFile();
		await run.scan();
		expect((await run.row()).status).toBe('running');
	});
});
