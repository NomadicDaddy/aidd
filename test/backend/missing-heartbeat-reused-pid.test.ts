import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import type { QueriesContext } from '../../backend/src/services/run/queryContracts.ts';

import { runs } from '../../backend/src/db/schema.ts';
import { reconcileStaleRuns } from '../../backend/src/services/run/activeRunReconcile.ts';
import { sweepOrphanedRuns } from '../../backend/src/services/run/activeRunSweep.ts';
import * as processTable from '../../shared/src/lib/processTable.ts';
import {
	CLI_ACTIVE_RUN_STALE_MS,
	writeCliActiveRunRecord,
} from '../../shared/src/metadata/active-runs.ts';
import { controlFixture } from './_helpers/control-fixture.ts';
import { refuseSignals, spawnSleeper, writeRunRecord } from './_helpers/run-process-fixture.ts';

// A run that ends without a word and whose heartbeat file is gone was taken for running as long as
// any program had its process number. The run's row holds the start time that tells them apart.

const RUN = 'missing_file_reused_pid';
const PAST_WINDOW = CLI_ACTIVE_RUN_STALE_MS + 60_000;
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const EXAMINERS = [
	['the sweep', (ctx: QueriesContext) => sweepOrphanedRuns(ctx, new Map())],
	['the panel start', (ctx: QueriesContext) => reconcileStaleRuns(ctx)],
] as const;

/** A row without a heartbeat file whose process number belongs to a live program. */
async function runRow(pidStartId: 'another' | 'its own' | null, hadHeartbeat = true) {
	const program = spawnSleeper();
	cleanups.push(async () => {
		program.kill();
		await program.exited;
	});
	const own = (await processTable.readProcessEntry(program.pid))?.startId ?? null;
	expect(own).toBeString();
	const startId = pidStartId === 'its own' ? own : pidStartId;
	const startedAt = Date.now() - PAST_WINDOW;
	const fixture = await controlFixture(RUN, startedAt, program.pid, startId);
	cleanups.push(fixture.cleanup);
	if (hadHeartbeat) {
		await fixture.ctx.db.update(runs).set({ heartbeatAt: startedAt }).where(eq(runs.id, RUN));
	}
	return {
		program,
		projectPath: fixture.projectPath,
		queries: fixture.ctx as unknown as QueriesContext,
		row: async () => (await fixture.ctx.db.select().from(runs).where(eq(runs.id, RUN)))[0],
	};
}

describe.each(EXAMINERS)('a run without a heartbeat file, looked at by %s', (name, examine) => {
	test.each([true, false])(
		'ends when its process number belongs to another program (had heartbeats: %p)',
		async (hadHeartbeat) => {
			const run = await runRow('another', hadHeartbeat);
			const guard = refuseSignals(run.program.pid);
			cleanups.push(guard.restore);
			await examine(run.queries);
			const row = await run.row();
			expect(row?.status).toBe('failed');
			expect(row?.errorMessage).toEndWith(
				'Its process number now belongs to another program.',
			);
			expect(guard.signals).toEqual([]);
			expect(run.program.exitCode).toBeNull();
		},
	);

	test('goes on when the process is its own', async () => {
		const run = await runRow('its own');
		await examine(run.queries);
		expect((await run.row())?.status).toBe('running');
	});

	test('is not ended when its process ends at that moment, since its end may have arrived', async () => {
		const run = await runRow('its own');
		const lookup = spyOn(processTable, 'readProcessEntry').mockImplementation(async () => {
			run.program.kill();
			await run.program.exited;
			return null;
		});
		cleanups.push(() => lookup.mockRestore());
		await examine(run.queries);
		expect((await run.row())?.status).toBe('running');
	});

	test('keeps the end a run wrote while the process table was read', async () => {
		const run = await runRow('another');
		const entry = await processTable.readProcessEntry(run.program.pid);
		const lookup = spyOn(processTable, 'readProcessEntry').mockImplementation(async () => {
			const record = await writeRunRecord(run.projectPath, {
				ageMs: 0,
				id: RUN,
				pid: run.program.pid,
				pidStartId: 'another',
			});
			await writeCliActiveRunRecord({
				...record,
				completedAt: Date.now(),
				exitCode: 0,
				state: 'completed',
				stopReason: 'completed',
			});
			return entry;
		});
		cleanups.push(() => lookup.mockRestore());
		await examine(run.queries);
		expect(lookup).toHaveBeenCalledTimes(1);
		// The sweep leaves it to the project's watcher, and the panel start takes the end over.
		expect((await run.row())?.status).toBe(name === 'the sweep' ? 'running' : 'completed');
	});

	test('reads no process table for a run that has its file', async () => {
		const run = await runRow('another');
		await writeRunRecord(run.projectPath, {
			ageMs: 0,
			id: RUN,
			pid: run.program.pid,
			pidStartId: null,
		});
		const lookup = spyOn(processTable, 'readProcessEntry');
		cleanups.push(() => lookup.mockRestore());
		await examine(run.queries);
		expect(lookup).not.toHaveBeenCalled();
		expect((await run.row())?.status).toBe('running');
	});

	test('goes on when its start time was never recorded', async () => {
		const run = await runRow(null);
		await examine(run.queries);
		expect((await run.row())?.status).toBe('running');
	});

	test('goes on when the process cannot be looked up', async () => {
		const run = await runRow('another');
		const lookup = spyOn(processTable, 'readProcessEntry').mockResolvedValue(null);
		cleanups.push(() => lookup.mockRestore());
		await examine(run.queries);
		expect(lookup).toHaveBeenCalled();
		expect((await run.row())?.status).toBe('running');
	});
});
