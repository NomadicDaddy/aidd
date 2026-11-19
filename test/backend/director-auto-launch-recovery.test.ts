import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import type { WebDatabase } from '../../backend/src/db/client.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { directorCycles } from '../../backend/src/db/schema.ts';
import { AUTO_LAUNCH_CLAIM_STALE_MS } from '../../backend/src/services/director/autoLaunchDecision.ts';
import {
	AutoLaunchRecovery,
	RETRY_FLOOR_MS,
} from '../../backend/src/services/director/autoLaunchRecovery.ts';

// A restart moments after an auto-launch decision was claimed found nothing eligible (the claim was
// still fresh), and nothing looked again until another restart came late enough
// (director-suggestion-auto-launch clause 14 and criterion 16). Recovery now wakes when the claim
// goes stale.

const T0 = 1_800_000_000_000;

function harness() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { db } = wrapWebDatabase(sqlite);
	let now = T0;
	const timers: { callback: () => void; cleared: boolean; delayMs: number }[] = [];
	const dispatched: string[] = [];
	const recovery = new AutoLaunchRecovery({
		clearTimer: (handle) => {
			(handle as { cleared: boolean }).cleared = true;
		},
		db,
		dispatch: (cycleId) => {
			dispatched.push(cycleId);
			return Promise.resolve();
		},
		now: () => now,
		setTimer: (callback, delayMs) => {
			const timer = { callback, cleared: false, delayMs };
			timers.push(timer);
			return timer;
		},
	});
	return {
		advance: (ms: number) => {
			now += ms;
		},
		dispatched,
		insert: (id: string, values: Partial<typeof directorCycles.$inferInsert>) =>
			insertCycle(db, id, values),
		recovery,
		sqlite,
		timers,
	};
}

async function insertCycle(
	db: WebDatabase,
	id: string,
	values: Partial<typeof directorCycles.$inferInsert>,
): Promise<void> {
	await db.insert(directorCycles).values({
		completedAt: T0 - 500,
		id,
		initiator: 'automatic',
		startedAt: T0 - 1000,
		status: 'completed',
		...values,
	});
}

describe('auto-launch decisions left open are finished without another restart', () => {
	test('a claim taken just before the restart is dispatched once it goes stale', async () => {
		const h = harness();
		try {
			await h.insert('claimed', { autoLaunchClaimedAt: T0, autoLaunchState: 'processing' });
			// Startup: the claim is fresh, so nothing is eligible yet, but a pass is scheduled.
			expect(await h.recovery.run()).toBe(0);
			expect(h.dispatched).toEqual([]);
			expect(h.timers).toHaveLength(1);
			expect(h.timers[0]?.delayMs).toBe(AUTO_LAUNCH_CLAIM_STALE_MS + 1);
			// No restart: the clock moves past the claim's expiry and the timer fires.
			h.advance(AUTO_LAUNCH_CLAIM_STALE_MS + 1);
			h.timers[0]?.callback();
			await Bun.sleep(20);
			expect(h.dispatched).toEqual(['claimed']);
		} finally {
			h.recovery.dispose();
			h.sqlite.close();
		}
	});

	test('a pending decision is dispatched at once; nothing live leaves no timer', async () => {
		const h = harness();
		try {
			await h.insert('pending', { autoLaunchState: 'pending' });
			await h.insert('done', { autoLaunchState: 'finalized' });
			expect(await h.recovery.run()).toBe(1);
			expect(h.dispatched).toEqual(['pending']);
			expect(h.timers).toHaveLength(0);
		} finally {
			h.recovery.dispose();
			h.sqlite.close();
		}
	});

	test('a stale claim the dispatch cannot take waits the retry floor, not zero', async () => {
		const h = harness();
		try {
			// The dispatch in this harness never claims, as when the claim write itself fails, so
			// the stale row survives the pass (Morticia #46874).
			await h.insert('stuck', {
				autoLaunchClaimedAt: T0 - AUTO_LAUNCH_CLAIM_STALE_MS - 5000,
				autoLaunchState: 'processing',
			});
			expect(await h.recovery.run()).toBe(1);
			expect(h.dispatched).toEqual(['stuck']);
			expect(h.timers).toHaveLength(1);
			expect(h.timers[0]?.delayMs).toBe(RETRY_FLOOR_MS);
		} finally {
			h.recovery.dispose();
			h.sqlite.close();
		}
	});

	test('disposal clears the timer, and a pass after disposal dispatches nothing', async () => {
		const h = harness();
		try {
			await h.insert('claimed', { autoLaunchClaimedAt: T0, autoLaunchState: 'processing' });
			await h.recovery.run();
			h.recovery.dispose();
			expect(h.timers[0]?.cleared).toBe(true);
			h.advance(AUTO_LAUNCH_CLAIM_STALE_MS + 1);
			expect(await h.recovery.run()).toBe(0);
			expect(h.dispatched).toEqual([]);
		} finally {
			h.sqlite.close();
		}
	});
});
