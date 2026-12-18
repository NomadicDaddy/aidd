import { describe, expect, test } from 'bun:test';

import { TELEMETRY_SESSION_OPEN_KEY } from '../../backend/src/db/commands/telemetryCoverage.ts';
import {
	coveredSince,
	database,
	insertInvocation,
	setting,
	YEAR,
} from './_helpers/telemetry-coverage-fixture.ts';

describe('telemetry coverage boundary', () => {
	test('boot seeds the boundary, a clean seal keeps it, and an open session moves it', async () => {
		const { commands, sqlite } = database();
		expect(await commands.recoverTelemetryCoverage({ now: 1_000 })).toBe(1_000);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
		await commands.closeTelemetrySession({});
		expect(await commands.recoverTelemetryCoverage({ now: 5_000 })).toBe(1_000);
		// No seal this time: the next boot can't trust the boundary.
		expect(await commands.recoverTelemetryCoverage({ now: 9_000 })).toBe(9_000);
	});

	test('a purge moves the boundary strictly past what it removed; removing nothing does not', async () => {
		const { commands, sqlite } = database();
		await commands.recoverTelemetryCoverage({ now: 1_000 });
		await commands.purgeProjectRuns({ projectPath: 'D:/applications/none' });
		expect(coveredSince(sqlite)).toBe(1_000);
		const future = Date.now() + 60_000;
		insertInvocation(sqlite, { completedAt: null, id: 'a', startedAt: future });
		await commands.purgeProjectRuns({ projectPath: 'D:/applications/p' });
		expect(coveredSince(sqlite)).toBe(future + 1);
	});

	test('the age prune fences the newest removed startedAt, even one later than its completedAt', async () => {
		const { commands, sqlite } = database();
		const now = 10 * YEAR;
		await commands.recoverTelemetryCoverage({ now: 1_000 });
		const cutoff = now - YEAR;
		expect(await commands.pruneInvocationHistory({ cutoff, now })).toBe(0);
		expect(coveredSince(sqlite)).toBe(1_000);
		// A skewed row: it started after it completed, and after the cutoff.
		insertInvocation(sqlite, {
			completedAt: cutoff - 10,
			id: 'skewed',
			startedAt: cutoff + 500,
		});
		insertInvocation(sqlite, { completedAt: cutoff + 10, id: 'kept', startedAt: cutoff });
		expect(await commands.pruneInvocationHistory({ cutoff, now })).toBe(1);
		expect(coveredSince(sqlite)).toBe(cutoff + 501);
	});

	test('the snapshot returns the server window start with the boundary and rows', async () => {
		const { commands, sqlite } = database();
		await commands.recoverTelemetryCoverage({ now: 1_000 });
		insertInvocation(sqlite, { completedAt: 2_100, id: 'in', startedAt: 2_000 });
		insertInvocation(sqlite, { completedAt: 600, id: 'out', startedAt: 500 });
		const snapshot = await commands.readResourceUsageSnapshot({ now: 3_000, windowMs: 1_500 });
		expect(snapshot).toMatchObject({ coveredSince: 1_000, windowStart: 1_500 });
		expect(snapshot.rows.map((row) => row.startedAt)).toEqual([2_000]);
	});
});
