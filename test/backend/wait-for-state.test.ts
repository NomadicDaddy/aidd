import { describe, expect, test } from 'bun:test';

import { STATE_WAIT_BACKSTOP_MS, waitForState } from './_helpers/wait-for-state.ts';

describe('waitForState', () => {
	test('returns the first state that is done', async () => {
		let reads = 0;
		const state = await waitForState({
			awaiting: 'three reads',
			describe: String,
			done: (count) => count === 3,
			read: () => ++reads,
		});
		expect(state).toBe(3);
		expect(reads).toBe(3);
	});

	test('an exhausted backstop names what was awaited and the last state seen', async () => {
		let reads = 0;
		const waiting = waitForState({
			awaiting: '2 spawned children',
			backstopMs: 60,
			describe: (state) => `${state.count} after read ${state.reads}`,
			done: (state) => state.count >= 2,
			read: () => ({ count: 1, reads: ++reads }),
		});
		const error = await waiting.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/^Waited \d+ ms for 2 spawned children; /);
		expect((error as Error).message).toEndWith(`last seen: 1 after read ${reads}`);
	});

	test('a read that throws fails the wait at once', async () => {
		const waiting = waitForState({
			awaiting: 'a readable state',
			describe: String,
			done: () => false,
			read: (): number => {
				throw new Error('closed database');
			},
		});
		await expect(waiting).rejects.toThrow('closed database');
	});

	test('the default backstop ends before the stall watchdog would', () => {
		expect(STATE_WAIT_BACKSTOP_MS).toBeLessThan(180_000);
	});
});
