import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import type { DbCommands } from '../../backend/src/db/commands.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import {
	TELEMETRY_COVERED_SINCE_KEY,
	TELEMETRY_SESSION_OPEN_KEY,
} from '../../backend/src/db/commands/telemetryCoverage.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { TelemetryCoverage } from '../../backend/src/services/telemetry/coverage.ts';
import { TelemetryService } from '../../backend/src/services/telemetryService.ts';
import { classifyItem, windowCoverage } from '../../skills/catalog-usage/scripts/classify.ts';

const YEAR = 365 * 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

function database(): { commands: DbCommands; sqlite: Database } {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	return { commands: wrapWebDatabase(sqlite).commands, sqlite };
}

function setting(sqlite: Database, key: string): null | string {
	const row = sqlite.query('SELECT value FROM settings WHERE key = ?').get(key) as null | {
		value: string;
	};
	return row?.value ?? null;
}

function coveredSince(sqlite: Database): null | number {
	const value = setting(sqlite, TELEMETRY_COVERED_SINCE_KEY);
	return value === null ? null : Number(value);
}

function insertInvocation(
	sqlite: Database,
	row: { completedAt: null | number; id: string; project?: string; startedAt: number },
): void {
	sqlite
		.query(
			"INSERT INTO invocation_events (id, project_name, project_path, resource_id, resource_name, resource_type, source, status, started_at, completed_at) VALUES (?, 'p', ?, 'feature-review', 'Feature review', 'skill', 'web', ?, ?, ?)",
		)
		.run(
			row.id,
			row.project ?? 'D:/applications/p',
			row.completedAt === null ? 'running' : 'completed',
			row.startedAt,
			row.completedAt,
		);
}

const launch = {
	projectName: 'p',
	projectPath: 'D:/applications/p',
	resourceId: 'feature-review',
	resourceName: 'Feature review',
	resourceType: 'skill' as const,
	source: 'web' as const,
};

/** An unretired, unreferenced item with zero launches: the case a false zero would retire. */
function retiresWhen(server: { coveredSince: null | number; windowStart: null | number }): boolean {
	const row = classifyItem(
		{ id: 'idle', kind: 'skill' },
		[],
		undefined,
		windowCoverage(90, server),
	);
	return row.disposition === 'candidate-for-retirement';
}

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

describe('telemetry coverage in process', () => {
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
		expect(coverage.coveredSince(50_000)).toBe(60_001);
		expect(retiresWhen({ coveredSince: 60_001, windowStart: 55_000 })).toBe(false);
		await coverage.sealAtShutdown();
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
		// Restart: the open session moves the boundary, so the window is still not covered.
		const restarted = await commands.recoverTelemetryCoverage({ now: 70_000 });
		expect(restarted).toBe(70_000);
		expect(retiresWhen({ coveredSince: restarted, windowStart: 55_000 })).toBe(false);
	});

	test('a flush clears only the gap it persisted', async () => {
		const { commands } = database();
		const releases: (() => void)[] = [];
		const slow: DbCommands = {
			...commands,
			advanceTelemetryCoverage: async (args) => {
				await new Promise<void>((resolve) => releases.push(resolve));
				return commands.advanceTelemetryCoverage(args);
			},
		};
		const coverage = new TelemetryCoverage(slow, () => 0);
		const first = coverage.noteGap(100);
		const second = coverage.noteGap(200);
		releases[0]?.();
		await first;
		expect(coverage.coveredSince(0)).toBe(201);
		releases[1]?.();
		await second;
		expect(coverage.coveredSince(0)).toBe(0);
	});

	test('shutdown drains recordings before closing the session, and a clean one closes it', async () => {
		const { commands, sqlite } = database();
		const coverage = new TelemetryCoverage(commands, () => 1_000);
		await coverage.recoverAtBoot();
		let finish: () => void = () => undefined;
		const recording = coverage.track(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		const sealed = coverage.sealAtShutdown();
		await Bun.sleep(5);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBe('true');
		finish();
		await Promise.all([recording, sealed]);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBeNull();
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
		expect(coverage.coveredSince(1_000)).toBeNull();
	});
});
