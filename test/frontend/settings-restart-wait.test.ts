import { describe, expect, test } from 'bun:test';

import {
	browserRestartWaitDeps,
	restartAndWait,
	type RestartOutcome,
	type RestartWaitDeps,
} from '../../frontend/src/pages/settings/settingsRuntime.ts';

const CURRENT = 'http://127.0.0.1:3210/settings';
const NEW_PORT = 'http://127.0.0.1:4555/settings';

interface Script {
	/** The instance this origin reports at a time, `401` for a refused token, null for nothing. */
	instanceAt: (ms: number) => null | string;
	/** Whether the new address answers at a time. */
	targetAt?: (ms: number) => boolean;
}

/** A scripted clock and panels. Each poll's sleep advances the clock, so a wait runs at once. */
function scripted(script: Script) {
	let clock = 0;
	const asked: string[] = [];
	let restarts = 0;
	const deps: RestartWaitDeps = {
		answers: async (url) => {
			asked.push(url);
			return script.targetAt?.(clock) ?? false;
		},
		instance: async () => {
			const answer = script.instanceAt(clock);
			if (answer === null) return 'none';
			if (answer === '401') return 'unauthorized';
			return { instanceId: answer };
		},
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
		},
	};
	const requestRestart = async () => {
		restarts += 1;
	};
	return { asked, deps, elapsed: () => clock, requestRestart, restarts: () => restarts };
}

const ARRIVED: RestartOutcome = { kind: 'arrived' };

/** The message of a non-arrived outcome of the given kind. */
function messageOf(outcome: RestartOutcome, kind: 'failed' | 'unverified'): string {
	expect(outcome.kind).toBe(kind);
	return outcome.kind === 'arrived' ? '' : outcome.message;
}

describe('restartAndWait on the same address', () => {
	test('a restart that falls between two polls is seen by its new instance', async () => {
		// The old panel answers until 40 s and the new one from the very next poll: no poll ever
		// sees the outage, and both answer the same health body apart from the instance id.
		const run = scripted({ instanceAt: (ms) => (ms < 40_000 ? 'old' : 'new') });
		expect(await restartAndWait(CURRENT, CURRENT, run.requestRestart, run.deps)).toEqual(
			ARRIVED,
		);
		expect(run.elapsed()).toBe(40_000);
		expect(run.restarts()).toBe(1);
	});

	test('a new panel that refuses the old token is the restart arriving', async () => {
		// The save changed the token: the old panel accepted this page's token, the new one
		// answers 401, and the reload asks for the new token.
		const run = scripted({ instanceAt: (ms) => (ms < 40_000 ? 'old' : '401') });
		expect(await restartAndWait(CURRENT, CURRENT, run.requestRestart, run.deps)).toEqual(
			ARRIVED,
		);
		expect(run.elapsed()).toBe(40_000);
	});

	test('a panel that never stops, as after a refused build, is reported', async () => {
		const run = scripted({ instanceAt: () => 'old' });
		const outcome = await restartAndWait(CURRENT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'failed')).toContain('did not restart');
		expect(messageOf(outcome, 'failed')).toContain('logs/start-web.log');
	});

	test('a panel that stops and never comes back is reported', async () => {
		const run = scripted({ instanceAt: (ms) => (ms < 40_000 ? 'old' : null) });
		const outcome = await restartAndWait(CURRENT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'failed')).toContain('no new panel answered');
	});
});

describe('restartAndWait on a new address', () => {
	test('an answer there is opaque, so it is offered as unverified, never arrived', async () => {
		// Another listener on that port would answer the same way as the new panel.
		const run = scripted({
			instanceAt: (ms) => (ms < 60_000 ? 'old' : null),
			targetAt: (ms) => ms >= 62_000,
		});
		const outcome = await restartAndWait(NEW_PORT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'unverified')).toContain('cannot confirm it is the new panel');
		expect(run.elapsed()).toBe(62_000);
		expect(run.asked.at(-1)).toBe('http://127.0.0.1:4555/api/v1/health');
	});

	test('a restart that uses start:web’s whole budget is still waited for', async () => {
		// Gone at 10.5 s, then two 30 s waits for the old process and 30 s for the new backend.
		const run = scripted({
			instanceAt: (ms) => (ms < 10_000 ? 'old' : null),
			targetAt: (ms) => ms >= 10_500 + 95_000,
		});
		const outcome = await restartAndWait(NEW_PORT, CURRENT, run.requestRestart, run.deps);
		expect(outcome.kind).toBe('unverified');
		expect(run.elapsed()).toBe(105_500);
	});

	test('a new address that never answers is reported, not navigated to', async () => {
		const run = scripted({
			instanceAt: (ms) => (ms < 10_000 ? 'old' : null),
			targetAt: () => false,
		});
		const outcome = await restartAndWait(NEW_PORT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'failed')).toContain('nothing answered at 127.0.0.1:4555');
		expect(run.elapsed()).toBe(110_500);
	});

	test('one unanswered request from a busy panel is not taken for it stopping', async () => {
		const run = scripted({
			instanceAt: (ms) => (ms === 5_000 ? null : 'old'),
			targetAt: () => true,
		});
		const outcome = await restartAndWait(NEW_PORT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'failed')).toContain('did not restart');
		expect(run.asked).toEqual([]);
	});

	test('a refused build is reported without asking the new address', async () => {
		const run = scripted({ instanceAt: () => 'old', targetAt: () => true });
		const outcome = await restartAndWait(NEW_PORT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'failed')).toContain('did not restart');
		expect(run.asked).toEqual([]);
	});
});

describe('restartAndWait before the restart', () => {
	test('a panel that does not answer is not asked to restart', async () => {
		const run = scripted({ instanceAt: () => null });
		const outcome = await restartAndWait(CURRENT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'failed')).toContain('did not answer');
		expect(run.restarts()).toBe(0);
	});

	test('a panel that refuses this page token is not asked to restart', async () => {
		const run = scripted({ instanceAt: () => '401' });
		const outcome = await restartAndWait(CURRENT, CURRENT, run.requestRestart, run.deps);
		expect(messageOf(outcome, 'failed')).toContain('sign in again');
		expect(run.restarts()).toBe(0);
	});
});

describe('restartAndWait across origins', () => {
	test('the new address is probed without a token, the own origin with it', async () => {
		// The target is another origin: it is asked through `answers` (no-cors, no token, no
		// preflight), never through `instance`, which reads this page's own origin.
		const run = scripted({
			instanceAt: (ms) => (ms < 1_000 ? 'old' : null),
			targetAt: (ms) => ms >= 2_000,
		});
		await restartAndWait(NEW_PORT, CURRENT, run.requestRestart, run.deps);
		expect(new Set(run.asked)).toEqual(new Set(['http://127.0.0.1:4555/api/v1/health']));
	});
});

describe('the browser health requests', () => {
	test('a listener that never responds counts as no answer within the request bound', async () => {
		const hung = Bun.serve({
			fetch: () => new Promise<Response>(() => undefined),
			hostname: '127.0.0.1',
			port: 0,
		});
		try {
			const startedAt = Date.now();
			const answered = await browserRestartWaitDeps.answers(
				`http://127.0.0.1:${hung.port}/api/v1/health`,
			);
			expect(answered).toBe(false);
			expect(Date.now() - startedAt).toBeLessThan(6_000);
		} finally {
			await hung.stop(true);
		}
	}, 10_000);
});
