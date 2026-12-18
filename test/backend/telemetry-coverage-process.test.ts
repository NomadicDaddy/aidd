import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import type { DbCommands } from '../../backend/src/db/commands.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { TELEMETRY_SESSION_OPEN_KEY } from '../../backend/src/db/commands/telemetryCoverage.ts';
import { TelemetryCoverage } from '../../backend/src/services/telemetry/coverage.ts';
import { TelemetryService } from '../../backend/src/services/telemetryService.ts';
import {
	coveredSince,
	database,
	DAY,
	launch,
	retiresWhen,
	setting,
} from './_helpers/telemetry-coverage-fixture.ts';

/** A shutdown that knows no producer can still record. */
const quiet = {
	drainProducers: async (): Promise<boolean> => true,
	listenerStopped: true,
	timeoutMs: 1_000,
};

/** A promise and the function that settles it, for holding a command open mid-test. */
function gate(): { open: () => void; wait: Promise<void> } {
	let open: () => void = () => undefined;
	const wait = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, wait };
}

describe('telemetry coverage reads', () => {
	test('a failed recording moves the boundary past the lost row', async () => {
		const { commands, sqlite } = database();
		await commands.recoverTelemetryCoverage({ now: 1_000 });
		// An unmigrated database: every invocation insert fails.
		const broken = wrapWebDatabase(new Database(':memory:')).db;
		const service = new TelemetryService({ commands, db: broken });
		const startedAt = Date.now() + 60_000;
		expect(await service.recordStart({ ...launch, startedAt })).toBeUndefined();
		expect(coveredSince(sqlite)).toBe(startedAt + 1);
		const usage = await service.getResourceCoverage({ windowMs: 90 * DAY });
		expect(usage.coveredSince).toBe(startedAt + 1);
		expect(retiresWhen(usage)).toBe(false);
	});

	test('a gap persisted while a snapshot is in flight is still applied to its response', async () => {
		const { commands } = database();
		await commands.recoverTelemetryCoverage({ now: 1_000 });
		const held = gate();
		let reading: () => void = () => undefined;
		const read = new Promise<void>((resolve) => {
			reading = resolve;
		});
		const slowRead: DbCommands = {
			...commands,
			readResourceUsageSnapshot: async (args) => {
				const snapshot = await commands.readResourceUsageSnapshot(args);
				reading();
				await held.wait;
				return snapshot;
			},
		};
		const broken = wrapWebDatabase(new Database(':memory:')).db;
		const service = new TelemetryService({ commands: slowRead, db: broken });
		const response = service.getResourceCoverage({ windowMs: 90 * DAY });
		// The snapshot holds the old boundary; a recording then fails and its gap is persisted
		// and flushed before the response is assembled.
		await read;
		const startedAt = Date.now() + 60_000;
		expect(await service.recordStart({ ...launch, startedAt })).toBeUndefined();
		held.open();
		const usage = await response;
		expect(usage.coveredSince).toBeGreaterThanOrEqual(startedAt + 1);
		expect(retiresWhen(usage)).toBe(false);
	});

	test('a read that overlaps an unsettled recording reports coverage from the read time', async () => {
		const { commands } = database();
		const coverage = new TelemetryCoverage(commands, () => 1_000);
		await coverage.recoverAtBoot();
		expect(coverage.coveredSince(1_000, coverage.beginRead(), 9_000)).toBe(1_000);
		const settles = gate();
		const recording = coverage.track(settles.wait);
		expect(coverage.coveredSince(1_000, coverage.beginRead(), 9_000)).toBe(9_000);
		// Begun while it was settling: still overlapped after it settles.
		const during = coverage.beginRead();
		settles.open();
		await recording;
		expect(coverage.coveredSince(1_000, during, 9_000)).toBe(9_000);
		expect(coverage.coveredSince(1_000, coverage.beginRead(), 9_000)).toBe(1_000);
		// Begun idle, but a recording started before the response was assembled.
		const late = coverage.beginRead();
		await coverage.track(Promise.resolve());
		expect(coverage.coveredSince(1_000, late, 9_000)).toBe(9_000);
	});

	test('a failed boot recovery leaves coverage unknown', async () => {
		const { commands } = database();
		const coverage = new TelemetryCoverage({
			...commands,
			recoverTelemetryCoverage: async () => {
				throw new Error('locked');
			},
		});
		await coverage.recoverAtBoot();
		expect(coverage.coveredSince(1_000, coverage.beginRead(), 1_000)).toBeNull();
	});
});

describe('telemetry coverage at shutdown', () => {
	test('with the marker write failing too, the gap stays pending, then survives a restart', async () => {
		const { commands, sqlite } = database();
		const failing: DbCommands = {
			...commands,
			advanceTelemetryCoverage: async () => {
				throw new Error('disk I/O error');
			},
		};
		const coverage = new TelemetryCoverage(failing, () => 50_000);
		await coverage.recoverAtBoot();
		expect(coveredSince(sqlite)).toBe(50_000);
		await coverage.noteGap(60_000);
		// Not persisted, but the running panel reports coverage only after the gap.
		expect(coveredSince(sqlite)).toBe(50_000);
		expect(coverage.coveredSince(50_000, coverage.beginRead(), 50_000)).toBe(60_001);
		await coverage.sealAtShutdown(quiet);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
		// Restart: the open session moves the boundary, so the window is still not covered.
		const restarted = await commands.recoverTelemetryCoverage({ now: 70_000 });
		expect(restarted).toBe(70_000);
		expect(retiresWhen({ coveredSince: restarted, windowStart: 55_000 })).toBe(false);
	});

	test('a flush clears only the gap it persisted, so an unpersisted newer gap blocks the seal', async () => {
		const { commands, sqlite } = database();
		const first = gate();
		let calls = 0;
		const flaky: DbCommands = {
			...commands,
			advanceTelemetryCoverage: async (args) => {
				calls += 1;
				if (calls > 1) throw new Error('disk I/O error');
				await first.wait;
				return commands.advanceTelemetryCoverage(args);
			},
		};
		const coverage = new TelemetryCoverage(flaky, () => 0);
		await coverage.recoverAtBoot();
		const older = coverage.noteGap(100);
		await coverage.noteGap(200);
		first.open();
		await older;
		await coverage.sealAtShutdown(quiet);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
	});

	test('a quiet shutdown drains recordings, then deletes the sentinel as its last write', async () => {
		const { commands, sqlite } = database();
		const coverage = new TelemetryCoverage(commands, () => 1_000);
		await coverage.recoverAtBoot();
		const settles = gate();
		const recording = coverage.track(settles.wait);
		const sealed = coverage.sealAtShutdown(quiet);
		await Bun.sleep(5);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
		settles.open();
		await Promise.all([recording, sealed]);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBeNull();
		// The next boot trusts the boundary.
		expect(await commands.recoverTelemetryCoverage({ now: 9_000 })).toBe(1_000);
	});

	test('a listener stop that timed out or failed leaves the session open', async () => {
		const { commands, sqlite } = database();
		const coverage = new TelemetryCoverage(commands, () => 1_000);
		await coverage.recoverAtBoot();
		await coverage.sealAtShutdown({ ...quiet, listenerStopped: false });
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
	});

	test('producers that do not drain in time keep the session open past a late lost row', async () => {
		const { commands, sqlite } = database();
		let advanceFails = false;
		const closing: DbCommands = {
			...commands,
			advanceTelemetryCoverage: async (args) => {
				if (advanceFails) throw new Error('database is closing');
				return commands.advanceTelemetryCoverage(args);
			},
		};
		const coverage = new TelemetryCoverage(closing, () => 1_000);
		await coverage.recoverAtBoot();
		await coverage.sealAtShutdown({ ...quiet, drainProducers: async () => false });
		// The still-running pipeline then records a step whose row and marker both fail.
		advanceFails = true;
		await coverage.track(coverage.noteGap(40_000));
		expect(coveredSince(sqlite)).toBe(1_000);
		// The durable state at the next boot: the open session moves the boundary past the loss.
		const next = await commands.recoverTelemetryCoverage({ now: 50_000 });
		expect(next).toBe(50_000);
		expect(retiresWhen({ coveredSince: next, windowStart: 30_000 })).toBe(false);
	});

	test('a recording still unsettled at the drain deadline keeps the session open', async () => {
		const { commands, sqlite } = database();
		const coverage = new TelemetryCoverage(commands, () => 1_000);
		await coverage.recoverAtBoot();
		const never = gate();
		void coverage.track(never.wait);
		await coverage.sealAtShutdown({ ...quiet, timeoutMs: 20 });
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
		never.open();
	});

	test('a recording that starts after the drain keeps the session open', async () => {
		const { commands, sqlite } = database();
		const flushing = gate();
		let flushStarted: () => void = () => undefined;
		const started = new Promise<void>((resolve) => {
			flushStarted = resolve;
		});
		let calls = 0;
		const slowFlush: DbCommands = {
			...commands,
			advanceTelemetryCoverage: async (args) => {
				calls += 1;
				// The gap's own write fails, so the seal's flush has a write to wait on.
				if (calls === 1) throw new Error('busy');
				flushStarted();
				await flushing.wait;
				return commands.advanceTelemetryCoverage(args);
			},
		};
		const coverage = new TelemetryCoverage(slowFlush, () => 1_000);
		await coverage.recoverAtBoot();
		await coverage.noteGap(500);
		const sealed = coverage.sealAtShutdown(quiet);
		await started;
		await coverage.track(Promise.resolve());
		flushing.open();
		await sealed;
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
	});

	test('a failed final close write leaves the session open for the next boot', async () => {
		const { commands, sqlite } = database();
		const coverage = new TelemetryCoverage(
			{
				...commands,
				closeTelemetrySession: async () => {
					throw new Error('disk I/O error');
				},
			},
			() => 1_000,
		);
		await coverage.recoverAtBoot();
		await coverage.sealAtShutdown(quiet);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
		expect(await commands.recoverTelemetryCoverage({ now: 9_000 })).toBe(9_000);
	});
});
