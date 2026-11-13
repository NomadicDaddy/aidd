import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../backend/src/db/client.ts';
import type { WebSocketHub } from '../../backend/src/webSocketHub.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { directorCycles } from '../../backend/src/db/schema.ts';
import { failCycle } from '../../backend/src/services/director/cycleFailure.ts';

// A single SQLITE_BUSY on the failure write left a cycle 'running' for good, and the idle gate
// then refused every later cycle with that id as runningCycleId
// (audit-orchestrator-concurrency-1793600781).

function busy(): Error {
	return Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
}

/** The real database, except that its first `failures` updates fail as busy. */
function flakyUpdates(db: WebDatabase, failures: number): WebDatabase {
	let remaining = failures;
	return new Proxy(db, {
		get(target, prop, receiver) {
			if (prop !== 'update') return Reflect.get(target, prop, receiver) as unknown;
			return (...args: Parameters<WebDatabase['update']>) => {
				if (remaining <= 0) return target.update(...args);
				remaining -= 1;
				const fail = { returning: () => Promise.reject(busy()) };
				return { set: () => ({ where: () => fail }) };
			};
		},
	});
}

async function setup() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { commands, db } = wrapWebDatabase(sqlite);
	await db.insert(directorCycles).values({
		id: 'wedged',
		initiator: 'automatic',
		startedAt: Date.now() - 1000,
		status: 'running',
	});
	const broadcasts: unknown[] = [];
	const hub = {
		broadcast: (message: unknown) => broadcasts.push(message),
	} as unknown as WebSocketHub;
	const status = async () =>
		(await db.select().from(directorCycles).where(eq(directorCycles.id, 'wedged')))[0]?.status;
	const startNext = () =>
		commands.startDirectorCycleIfIdle({
			values: {
				id: 'next',
				initiator: 'automatic',
				startedAt: Date.now(),
				status: 'running',
			},
		});
	return { broadcasts, db, hub, sqlite, startNext, status };
}

describe('a failed Director cycle is recorded even when the database is briefly busy', () => {
	test('one busy write is retried, the cycle fails, and the next cycle is admitted', async () => {
		const { broadcasts, db, hub, sqlite, startNext, status } = await setup();
		try {
			await failCycle(flakyUpdates(db, 1), hub, 'wedged', new Error('boom'));
			expect(await status()).toBe('failed');
			expect(broadcasts).toHaveLength(1);
			expect(await startNext()).toEqual({ kind: 'started' });
		} finally {
			sqlite.close();
		}
	});

	test('when every attempt is busy, the failure is thrown with the cycle id, not reported', async () => {
		const { broadcasts, db, hub, sqlite, status } = await setup();
		try {
			const original = new Error('boom');
			const thrown = await failCycle(flakyUpdates(db, 99), hub, 'wedged', original).then(
				() => undefined,
				(err: unknown) => err,
			);
			expect(thrown).toBeInstanceOf(AggregateError);
			expect((thrown as AggregateError).message).toBe(
				'Director cycle wedged could not be recorded as failed: boom',
			);
			// The cycle's own failure survives the throw, beside why it couldn't be stored
			// (Morticia #46803).
			const [first, second] = (thrown as AggregateError).errors;
			expect(first).toBe(original);
			expect((second as { code?: string }).code).toBe('SQLITE_BUSY');
			expect(await status()).toBe('running');
			expect(broadcasts).toHaveLength(0);
		} finally {
			sqlite.close();
		}
	});
});
