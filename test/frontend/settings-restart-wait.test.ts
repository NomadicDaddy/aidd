import { describe, expect, test } from 'bun:test';

import {
	type RestartWaitDeps,
	waitForRestartTarget,
} from '../../frontend/src/pages/settings/settingsRuntime.ts';

const CURRENT = 'http://127.0.0.1:3210/settings';

/**
 * A clock and two panels: the current one answers until `currentStopsAt`, the new one from
 * `targetAnswersAt`. Each poll's sleep advances the clock, so the wait runs at once.
 */
function panels(currentStopsAt: number, targetAnswersAt: number) {
	let clock = 0;
	const asked: string[] = [];
	const deps: RestartWaitDeps = {
		answers: async (url) => {
			asked.push(`${clock} ${url}`);
			if (url.startsWith('http://127.0.0.1:3210/')) return clock < currentStopsAt;
			return clock >= targetAnswersAt;
		},
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
		},
	};
	return { asked, deps, elapsed: () => clock };
}

describe('waitForRestartTarget', () => {
	test('a restart that rebuilds for a minute is waited out, then the new port answers', async () => {
		const run = panels(60_000, 62_000);
		const target = 'http://127.0.0.1:4555/settings';
		expect(await waitForRestartTarget(target, CURRENT, run.deps)).toBe(true);
		expect(run.elapsed()).toBe(62_000);
		expect(run.asked.at(-1)).toBe('62000 http://127.0.0.1:4555/api/v1/health');
	});

	test('a restart on the same address does not take the old panel for the new one', async () => {
		let clock = 0;
		const deps: RestartWaitDeps = {
			// The old panel serves until 40 s; the new one, on the same address, from 43 s.
			answers: async () => clock < 40_000 || clock >= 43_000,
			now: () => clock,
			sleep: async (ms) => {
				clock += ms;
			},
		};
		expect(await waitForRestartTarget(CURRENT, CURRENT, deps)).toBe(true);
		expect(clock).toBe(43_000);
	});

	test('a panel that never stops, as after a refused build, is reported', async () => {
		const run = panels(Number.POSITIVE_INFINITY, 0);
		expect(await waitForRestartTarget('http://127.0.0.1:4555/', CURRENT, run.deps)).toBe(false);
		expect(run.asked.every((line) => line.includes(':3210/'))).toBe(true);
	});
});
