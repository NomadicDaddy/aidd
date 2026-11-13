import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { occupiedQueuedCheckouts } from '../../backend/src/services/run/checkoutOccupancy.ts';
import { acquireCheckoutLease } from '../../shared/src/metadata/checkout-leases.ts';
import { testTempDir } from '../_helpers/temp.ts';

// Admission counted only managed rows, and a standalone CLI run has no row until it ends, so a
// panel writer was admitted into a checkout a CLI run was writing to
// (audit-orchestrator-concurrency-1793600780). Admission now reads the checkout lease first.

describe('admission reads the checkout lease a CLI run holds', () => {
	test('a queued writer waits while a standalone run holds its checkout', async () => {
		const projectDir = await testTempDir('aidd-occupancy-');
		const sqlite = new Database(':memory:');
		try {
			migrateWebDatabase(sqlite);
			const { commands, db } = wrapWebDatabase(sqlite);
			await commands.insertQueuedRun({
				values: {
					backend: 'native',
					id: 'panel_1',
					mode: 'coding',
					projectName: 'proj',
					projectPath: projectDir,
					source: 'web',
					startedAt: Date.now(),
				},
			});
			const promote = async () =>
				(
					await commands.promoteOldestQueuedRun({
						admittedAt: Date.now(),
						dataDir: '/data',
						maxConcurrentRuns: 10,
						maxConcurrentRunsPerProject: 10,
						occupiedCheckouts: await occupiedQueuedCheckouts(db),
					})
				).kind;

			const cli = await acquireCheckoutLease({
				executionDir: projectDir,
				pid: process.pid,
				runId: 'cli-standalone',
			});
			if (!cli.acquired) throw new Error('the standalone run should hold the checkout');
			expect(await occupiedQueuedCheckouts(db)).toEqual([projectDir]);
			expect(await promote()).toBe('none');

			await cli.release();
			expect(await occupiedQueuedCheckouts(db)).toEqual([]);
			expect(await promote()).toBe('promoted');
		} finally {
			sqlite.close();
		}
	});
});
